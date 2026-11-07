#!/bin/bash
set -euo pipefail
# A NEW M4-B disposable cluster only. Never mounts an existing authority volume.
[[ "$POSTGRES_DB" == 'lc_authority_m4b' ]]
[[ "$POSTGRES_USER" == 'lc_m4b_authority_bootstrap' ]]
[[ "$M4B_READER_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
[[ "$M4B_OPERATOR_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
[[ "$M4B_READER_PASSWORD" != "$M4B_OPERATOR_PASSWORD" ]]
psql -q -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE timeline_reader LOGIN CONNECTION LIMIT 8 PASSWORD '$M4B_READER_PASSWORD';
CREATE ROLE timeline_operator LOGIN CONNECTION LIMIT 2 PASSWORD '$M4B_OPERATOR_PASSWORD';
CREATE ROLE timeline_coordination_owner NOLOGIN;
REVOKE ALL ON DATABASE lc_authority_m4b FROM PUBLIC;
GRANT CONNECT ON DATABASE lc_authority_m4b TO timeline_reader,timeline_operator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE timeline_coordination_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
\i /authority/authority-schema.sql
SQL
