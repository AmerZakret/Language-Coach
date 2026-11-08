#!/bin/bash
set -euo pipefail
mode=$1; run_id=$2
[[ "$run_id" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$ ]]
[[ -f /backup/M4E_IDENTITY.json && "$(cat /backup/M4E_IDENTITY.json)" == *"\"runId\":\"$run_id\""* ]]
[[ -z "$(find /restore -mindepth 1 -maxdepth 1 -print -quit)" ]]
pg_verifybackup /backup/snapshot
if [[ "$mode" == interrupted ]]; then
 cp -a /backup/snapshot/PG_VERSION /backup/snapshot/backup_manifest /restore/
 sync
 printf 'M4E_PARTIAL_COPY_READY\n'
 # Host kills only this newly labeled helper after the durable partial-copy barrier.
 while true; do sleep 1; done
fi
[[ "$mode" == complete || "$mode" == corrupt-manifest ]]
cp -a /backup/snapshot/. /restore/
if [[ "$mode" == corrupt-manifest ]]; then
 printf 'synthetic-invalid-manifest\n' > /restore/backup_manifest
 sync
 exit 0
fi
pg_verifybackup /restore
printf 'M4E_COPY_VERIFIED\n'
