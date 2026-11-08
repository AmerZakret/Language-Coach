#!/bin/bash
set -euo pipefail
store=$1; run_id=$2; database=$3
[[ "$run_id" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$ ]]
[[ -z "$(find /backup -mindepth 1 -maxdepth 1 -print -quit)" ]]
if [[ "$store" == application ]]; then
 [[ "$database" =~ ^lc_app_test_[a-f0-9]{32}$ && "$M3A_ADMIN_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
 host=app-postgres; user=lc_app_bootstrap
 printf -v PGPASSWORD '%s' "$M3A_ADMIN_PASSWORD"
else
 [[ "$store" == authority && "$database" =~ ^lc_authority_test_[a-f0-9]{32}$ && "$M3A_AUDIT_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
 host=authority-postgres; user=lc_m4b_authority_bootstrap
 printf -v PGPASSWORD '%s' "$M3A_AUDIT_PASSWORD"
fi
export PGPASSWORD
system_id=$(psql -XqAt --no-password -h "$host" -U "$user" -d "$database" -c 'SELECT system_identifier::text FROM pg_control_system()')
[[ "$system_id" =~ ^[0-9]+$ ]]
install -d -m 700 -o postgres -g postgres /backup/snapshot
gosu postgres pg_basebackup --no-password -h "$host" -U "$user" -D /backup/snapshot --wal-method=stream --checkpoint=fast --manifest-checksums=SHA256
pg_verifybackup /backup/snapshot
printf '{"runId":"%s","store":"%s","database":"%s","systemIdentifier":"%s"}\n' "$run_id" "$store" "$database" "$system_id" > /backup/M4E_IDENTITY.json
sha256sum /backup/snapshot/backup_manifest
printf 'M4E_BACKUP_VERIFIED %s %s\n' "$store" "$system_id"
