#!/bin/bash
set -euo pipefail
[[ "$POSTGRES_DB" == 'lc_witness_m4e' && "$POSTGRES_USER" == 'lc_m4e_witness_bootstrap' ]]
[[ "$M3A_AUDIT_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ && "$M3A_PROBE_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ && "$M3A_REFERENCE_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
printf -v POSTGRES_PASSWORD '%s' "$M3A_AUDIT_PASSWORD"
printf -v M4E_READER_PASSWORD '%s' "$M3A_PROBE_PASSWORD"
printf -v M4E_OPERATOR_PASSWORD '%s' "$M3A_REFERENCE_PASSWORD"
export POSTGRES_PASSWORD M4E_READER_PASSWORD M4E_OPERATOR_PASSWORD
exec /usr/local/bin/docker-entrypoint.sh "$@"
