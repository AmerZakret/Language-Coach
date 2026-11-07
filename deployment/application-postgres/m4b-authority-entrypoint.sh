#!/bin/bash
set -euo pipefail
# Runtime forwarding of existing public synthetic fixture inputs only. This
# script never reads a developer dotenv or writes any credential/config file.
[[ "$POSTGRES_DB" == 'lc_authority_m4b' ]]
[[ "$POSTGRES_USER" == 'lc_m4b_authority_bootstrap' ]]
[[ "$M3A_AUDIT_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
[[ "$M3A_PROBE_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
[[ "$M3A_REFERENCE_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
printf -v POSTGRES_PASSWORD '%s' "$M3A_AUDIT_PASSWORD"
printf -v M4B_READER_PASSWORD '%s' "$M3A_PROBE_PASSWORD"
printf -v M4B_OPERATOR_PASSWORD '%s' "$M3A_REFERENCE_PASSWORD"
export POSTGRES_PASSWORD M4B_READER_PASSWORD M4B_OPERATOR_PASSWORD
exec /usr/local/bin/docker-entrypoint.sh "$@"
