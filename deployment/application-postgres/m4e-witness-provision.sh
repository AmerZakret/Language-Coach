#!/bin/bash
set -euo pipefail
[[ "$POSTGRES_DB" == 'lc_witness_m4e' && "$POSTGRES_USER" == 'lc_m4e_witness_bootstrap' ]]
[[ "$M4E_READER_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ && "$M4E_OPERATOR_PASSWORD" =~ ^synthetic-m3a-[a-z-]+$ ]]
psql -q -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE timeline_reader LOGIN CONNECTION LIMIT 8 PASSWORD '$M4E_READER_PASSWORD';
CREATE ROLE timeline_operator LOGIN CONNECTION LIMIT 2 PASSWORD '$M4E_OPERATOR_PASSWORD';
CREATE ROLE timeline_coordination_owner NOLOGIN;
REVOKE ALL ON DATABASE lc_witness_m4e FROM PUBLIC;
GRANT CONNECT ON DATABASE lc_witness_m4e TO timeline_reader,timeline_operator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE timeline_coordination_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
SQL
