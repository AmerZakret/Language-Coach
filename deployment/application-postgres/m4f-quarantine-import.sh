#!/bin/bash
# Only copied into a freshly label-verified M4-F restored application container.
# No externally supplied dump, connection URI, credentials or existing target.
set -euo pipefail
run_id=$1; source=$2
[[ "$run_id" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$ ]]
[[ "$source" =~ ^lc_app_test_[a-f0-9]{32}$ ]]
# Atomic retained run ownership: duplicate/conflicting processes cannot begin a
# second restore for this identity. A crashed owner requires evidence inspection.
mkdir "/tmp/language-coach-m4f-$run_id"
[[ ! -e /tmp/m4f-import-result.json ]]
export PGUSER=lc_app_bootstrap PGHOST=/var/run/postgresql PGCONNECT_TIMEOUT=2
work=$(mktemp -d /tmp/m4f-import-XXXXXXXX)
umask 077
psql -XqAt -v ON_ERROR_STOP=1 -d "$source" -c "SELECT 1 / CASE WHEN write_state='CLOSED' THEN 1 ELSE 0 END FROM lc_app.application_timeline_control" > "$work/source-closed.txt"
[[ "$(cat "$work/source-closed.txt")" == 1 ]]
pg_dump --no-password --format=plain --schema=lc_app --schema=lc_meta --serializable-deferrable --no-publications --no-subscriptions --file="$work/candidate.sql" "$source"
dump_hash=$(sha256sum "$work/candidate.sql" | cut -d' ' -f1)
printf '%s  %s\n' "$dump_hash" "$work/candidate.sql" > "$work/producer.sha256"
check_hash() { sha256sum --check --status "$work/producer.sha256"; }
restore_verified() {
 local artifact=$1 db=$2
 [[ -f "$work/producer.sha256" && "$db" =~ ^lc_import_test_[a-f0-9]{32}$ ]] || return 1
 [[ "$(sha256sum "$artifact" | cut -d' ' -f1)" == "$dump_hash" ]] || return 1
 psql -Xq --single-transaction -v ON_ERROR_STOP=1 -d "$db" -f "$artifact"
}
new_target() {
 local db="${1:-lc_import_test_$(cat /proc/sys/kernel/random/uuid | tr -d '-')}"
 [[ "$db" =~ ^lc_import_test_[a-f0-9]{32}$ ]] || return 1
 # CREATE DATABASE itself refuses an existing name. No DROP/replace/cleanup.
 createdb --no-password --owner=lc_app_bootstrap --template=template0 "$db" || return 1
 psql -Xq -v ON_ERROR_STOP=1 -d postgres -c "REVOKE ALL ON DATABASE $db FROM PUBLIC,lc_app_runtime,lc_app_operator,lc_app_reference,lc_app_probe,lc_app_audit,lc_app_migrator; ALTER DATABASE $db CONNECTION LIMIT 0; COMMENT ON DATABASE $db IS 'language-coach-m4f-quarantine:$run_id';" || return 1
 # Schema-filtered pg_dump omits GLOBAL default privileges. Provision this exact
 # reviewed default explicitly; the full catalog seal still has to match.
 psql -Xq -v ON_ERROR_STOP=1 -d "$db" -c 'ALTER DEFAULT PRIVILEGES FOR ROLE lc_app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC' || return 1
 printf '%s\n' "$db"
}
target=$(new_target)
if new_target "$target" > "$work/existing-target.log" 2>&1; then exit 1; fi
grep -q 'already exists' "$work/existing-target.log"
interrupted=$(new_target)
corrupt=$(new_target)
check_hash
# Real process kill while native schema/data restore is uncommitted. An unrelated
# session holds the last advisory barrier; no timing guess locates the failure.
psql -Xq -v ON_ERROR_STOP=1 -d "$interrupted" -c "SELECT pg_advisory_lock(110015,1); SELECT pg_sleep(90)" > "$work/holder.log" 2>&1 &
holder=$!
restore_pid=''
trap 'if [[ -n "$restore_pid" ]]; then kill -KILL "$restore_pid" 2>/dev/null || true; fi; if [[ -n "$holder" ]]; then kill -KILL "$holder" 2>/dev/null || true; fi' EXIT
for ((i=0;i<400;i++)); do
 [[ "$(psql -XqAt -d "$interrupted" -c "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=110015 AND objid=1 AND granted")" == 1 ]] && break
 sleep .025
done
[[ "$i" -lt 400 ]]
psql -Xq --single-transaction -v ON_ERROR_STOP=1 -d "$interrupted" -f "$work/candidate.sql" -c "SELECT pg_advisory_xact_lock(110015,1) /*m4f_interrupted_import*/" > "$work/interrupted.log" 2>&1 &
restore_pid=$!
for ((i=0;i<800;i++)); do
 backend=$(psql -XqAt -d "$interrupted" -c "SELECT pid FROM pg_stat_activity WHERE datname='$interrupted' AND wait_event='advisory' AND query LIKE '%/*m4f_interrupted_import*/%'")
 [[ "$backend" =~ ^[0-9]+$ ]] && break
 kill -0 "$restore_pid"
 sleep .025
done
[[ "$i" -lt 800 ]]
kill -KILL "$restore_pid"; wait "$restore_pid" 2>/dev/null || true; restore_pid=''
# SIGKILL of a client is NOT cancellation of an executing PostgreSQL query.
# Resolve this exact blocked backend before observing rollback/retrying. Never
# terminate another database's sessions or interpret disconnection as abortion.
psql -XqAt -v ON_ERROR_STOP=1 -d "$interrupted" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$backend AND datname='$interrupted' AND wait_event='advisory' AND query LIKE '%/*m4f_interrupted_import*/%'" > "$work/backend-resolution.log"
psql -XqAt -v ON_ERROR_STOP=1 -d "$interrupted" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$interrupted' AND pid<>pg_backend_pid() AND query='SELECT pg_advisory_lock(110015,1); SELECT pg_sleep(90)'" >> "$work/backend-resolution.log"
kill -KILL "$holder" 2>/dev/null || true; wait "$holder" 2>/dev/null || true; holder=''
for ((i=0;i<400;i++)); do
 [[ "$(psql -XqAt -d "$interrupted" -c "SELECT count(*) FROM pg_stat_activity WHERE datname='$interrupted' AND pid<>pg_backend_pid()")" == 0 ]] && break
 sleep .025
done
[[ "$i" -lt 400 ]]
[[ "$(psql -XqAt -d "$interrupted" -c "SELECT count(*) FROM pg_namespace WHERE nspname IN('lc_app','lc_meta')")" == 0 ]]
# Retry only after observing complete rollback and checking the retained artifact.
check_hash
restore_verified "$work/candidate.sql" "$interrupted" > "$work/restart.log" 2>&1
check_hash
restore_verified "$work/candidate.sql" "$target" > "$work/import.log" 2>&1
# Blind duplicate import must fail atomically; verification, not re-execution,
# is the replay protocol once all tables already exist.
if restore_verified "$work/candidate.sql" "$target" > "$work/duplicate.log" 2>&1; then exit 1; fi
grep -q 'already exists' "$work/duplicate.log"
# Corrupt bytes are detected against the producer's separate retained digest.
cp "$work/candidate.sql" "$work/corrupt.sql"
printf '\n-- synthetic corruption\n' >> "$work/corrupt.sql"
[[ "$(sha256sum "$work/corrupt.sql" | cut -d' ' -f1)" != "$dump_hash" ]]
if restore_verified "$work/corrupt.sql" "$corrupt"; then exit 1; fi
# Missing producer manifest must also fail before native SQL.
mv "$work/producer.sha256" "$work/retained-producer.sha256"
if restore_verified "$work/candidate.sql" "$corrupt"; then exit 1; fi
mv "$work/retained-producer.sha256" "$work/producer.sha256"
[[ "$(psql -XqAt -d "$corrupt" -c "SELECT count(*) FROM pg_namespace WHERE nspname IN('lc_app','lc_meta')")" == 0 ]]
printf '{"runId":"%s","source":"%s","target":"%s","restartedTarget":"%s","rejectedTarget":"%s","dumpSha256":"%s","artifactPath":"%s/candidate.sql","producerManifestPath":"%s/producer.sha256","interruptedTransactionRolledBack":true,"blindDuplicateRejected":true,"corruptArtifactRejected":true,"installAuthorized":false,"importBindingAuthorized":false}\n' "$run_id" "$source" "$target" "$interrupted" "$corrupt" "$dump_hash" "$work" "$work" > "$work/result.json"
mv "$work/result.json" /tmp/m4f-import-result.json
printf 'M4F_QUARANTINE_IMPORT_REHEARSAL %s\n' "$run_id"
