-- Container entrypoint initialization for a dedicated, new PostgreSQL 17
-- cluster. Use a loopback-only listener and SCRAM for local and host auth.
-- After provisioning, reuse the identity in npm run postgres:initialize:local
-- with NODE_ENV=development, APPLICATION_PG_MODE=local-fresh and the loopback
-- migrator URL supplied as APPLICATION_DATABASE_URL to the operator process.
\set ON_ERROR_STOP on
\getenv db POSTGRES_DB
\getenv bootstrap POSTGRES_USER
\getenv bootstrap_secret POSTGRES_PASSWORD
\getenv migrator LC_LOCAL_PG_MIGRATOR_PASSWORD
\getenv runtime LC_LOCAL_PG_RUNTIME_PASSWORD
\getenv environment APPLICATION_PG_ENVIRONMENT
\getenv storage APPLICATION_PG_STORAGE_IDENTITY
\getenv instance APPLICATION_PG_INSTANCE_ID

BEGIN;
SET LOCAL search_path TO pg_catalog;
SET LOCAL lock_timeout TO '2s';
SET LOCAL statement_timeout TO '5s';
SET LOCAL log_statement TO 'none';
SET LOCAL log_min_error_statement TO 'panic';
SET LOCAL log_min_duration_statement TO -1;
SET LOCAL log_min_duration_sample TO -1;
SELECT pg_advisory_xact_lock(110014, 1);

SELECT current_database() = :'db'
  AND current_user = :'bootstrap'
  AND current_setting('server_version_num')::integer BETWEEN 170000 AND 179999
  AND NOT pg_is_in_recovery()
  AND NOT EXISTS (SELECT 1 FROM pg_database
    WHERE datname NOT IN ('postgres', 'template0', 'template1', current_database()))
  AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> current_user)
  AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_'
    AND nspname NOT IN ('public', 'information_schema'))
  AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace)
  AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace)
  AND NOT EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = 'public'::regnamespace)
  AND NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql')
  AND NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid())
  AND shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database') IS NULL
  AND :'db' ~ '^lc_app_local_[a-z0-9_]{1,42}$'
  AND :'environment' ~ '^local-[a-z0-9-]{1,48}$'
  AND :'storage' ~ '^local-[a-z0-9-]{1,64}$'
  AND :'instance' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  AND :'bootstrap_secret' ~ '^[A-Za-z0-9_-]{32,128}$'
  AND :'migrator' ~ '^[A-Za-z0-9_-]{32,128}$'
  AND :'runtime' ~ '^[A-Za-z0-9_-]{32,128}$'
  AND :'migrator' NOT IN (:'runtime', :'bootstrap_secret')
  AND :'runtime' <> :'bootstrap_secret'
  AS approved
\gset
\if :approved
\else
\echo Fresh PostgreSQL role provisioning requires a newly initialized dedicated cluster and distinct local secrets.
SELECT 1 / 0;
\endif

SET LOCAL password_encryption TO 'scram-sha-256';
CREATE ROLE lc_app_owner NOLOGIN;
SELECT format('CREATE ROLE lc_app_migrator LOGIN NOINHERIT CONNECTION LIMIT 2 PASSWORD %L', :'migrator')
\gexec
GRANT lc_app_owner TO lc_app_migrator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
SELECT format('CREATE ROLE lc_app_runtime LOGIN CONNECTION LIMIT 12 PASSWORD %L', :'runtime')
\gexec
-- The sealed schema names these grantees. Fresh installation has no credentials for them.
CREATE ROLE lc_app_reference NOLOGIN CONNECTION LIMIT 2;
CREATE ROLE lc_app_probe NOLOGIN CONNECTION LIMIT 1;
CREATE ROLE lc_app_operator NOLOGIN CONNECTION LIMIT 2;
CREATE ROLE lc_app_audit NOLOGIN CONNECTION LIMIT 2;

ALTER DATABASE :"db" OWNER TO lc_app_owner;
ALTER DEFAULT PRIVILEGES FOR ROLE lc_app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
REVOKE ALL ON DATABASE :"db", postgres, template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO lc_app_migrator, lc_app_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

SELECT format('COMMENT ON DATABASE %I IS %L', current_database(), json_build_object(
  'purpose', 'language-coach-local-fresh-v1', 'database', current_database(),
  'environment', :'environment', 'storageIdentity', :'storage',
  'databaseInstanceId', :'instance')::text)
\gexec
COMMIT;
