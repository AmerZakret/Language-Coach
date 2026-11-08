CREATE SCHEMA timeline_authority AUTHORIZATION timeline_coordination_owner;
SET ROLE timeline_coordination_owner;
CREATE TABLE timeline_authority.generation_migrations (
 migration_id text PRIMARY KEY,file_sha256 text NOT NULL,manifest_sha256 text NOT NULL,predecessor_sha256 text NOT NULL,actor text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE timeline_authority.checkpoints (
 checkpoint_id uuid PRIMARY KEY,authority_database text NOT NULL,ordinal bigint NOT NULL CHECK(ordinal>0),
 observation jsonb NOT NULL,previous_sha256 text NOT NULL CHECK(previous_sha256~'^[a-f0-9]{64}$'),
 sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),actor text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(authority_database,ordinal)
);
CREATE FUNCTION timeline_authority.immutable_checkpoint() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='IMMUTABLE_CHECKPOINT'; END $$;
CREATE TRIGGER immutable_checkpoint BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.checkpoints FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.immutable_checkpoint();
CREATE TRIGGER immutable_checkpoint_history BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.generation_migrations FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.immutable_checkpoint();
CREATE FUNCTION timeline_authority.append_checkpoint(r jsonb,allow_next_generation boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE k text; previous timeline_authority.checkpoints%ROWTYPE; old timeline_authority.checkpoints%ROWTYPE; n bigint; h text;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' OR allow_next_generation IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>12 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
 FOREACH k IN ARRAY ARRAY['checkpointId','authorityDatabase','environment','authorityStorageIdentity','appStorageIdentity','appDatabaseInstanceId','timelineId','generation','revision','issuedCount','auditCount','mode'] LOOP
  IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['checkpointId','appDatabaseInstanceId','timelineId'] LOOP
  IF (r->>k)!~'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['generation','revision','issuedCount','auditCount'] LOOP
  IF (r->>k)!~'^[1-9][0-9]{0,15}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
  IF (r->>k)::bigint>9007199254740990 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
 END LOOP;
 IF (r->>'authorityDatabase')!~'^lc_authority_test_[a-f0-9]{32}$' OR r->>'environment'<>'synthetic-m4b' OR r->>'authorityStorageIdentity'<>'synthetic-m4b-authority'
  OR (r->>'appStorageIdentity')!~'^synthetic-[a-z0-9-]{1,64}$' OR r->>'generation'<>r->>'issuedCount' OR r->>'revision'<>r->>'auditCount'
  OR (r->>'revision')::bigint<(r->>'generation')::bigint OR r->>'mode' NOT IN('OPEN','CLOSED','MAINTENANCE') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
 PERFORM pg_advisory_xact_lock(110015,1);
 SELECT * INTO old FROM timeline_authority.checkpoints WHERE checkpoint_id=(r->>'checkpointId')::uuid;
 IF FOUND THEN
  IF old.observation<>r OR old.actor<>session_user THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
  RETURN to_jsonb(old); END IF;
 SELECT * INTO previous FROM timeline_authority.checkpoints WHERE authority_database=r->>'authorityDatabase' ORDER BY ordinal DESC LIMIT 1;
 IF FOUND THEN
  IF (r->>'revision')::bigint<=(previous.observation->>'revision')::bigint
   OR r->>'appStorageIdentity'<>previous.observation->>'appStorageIdentity' OR r->>'appDatabaseInstanceId'<>previous.observation->>'appDatabaseInstanceId'
   OR NOT (((r->>'generation')::bigint=(previous.observation->>'generation')::bigint AND r->>'timelineId'=previous.observation->>'timelineId')
    OR (allow_next_generation AND (r->>'generation')::bigint=(previous.observation->>'generation')::bigint+1 AND r->>'timelineId'<>previous.observation->>'timelineId')) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_CONFLICT'; END IF;
  n:=previous.ordinal+1;h:=previous.sha256;
 ELSE
  IF r->>'generation'<>'1' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_REQUIRED'; END IF;
  n:=1;h:=repeat('0',64);
 END IF;
 IF n>10000 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='HIGH_WATER_REQUIRED'; END IF;
 INSERT INTO timeline_authority.checkpoints(checkpoint_id,authority_database,ordinal,observation,previous_sha256,sha256,actor)
 VALUES((r->>'checkpointId')::uuid,r->>'authorityDatabase',n,r,h,encode(sha256(convert_to(h||r::text,'UTF8')),'hex'),session_user) RETURNING * INTO old;
 RETURN to_jsonb(old);
END $$;
REVOKE ALL ON timeline_authority.checkpoints,timeline_authority.generation_migrations FROM PUBLIC;
REVOKE ALL ON FUNCTION timeline_authority.immutable_checkpoint(),timeline_authority.append_checkpoint(jsonb,boolean) FROM PUBLIC;
GRANT USAGE ON SCHEMA timeline_authority TO timeline_reader,timeline_operator;
GRANT SELECT ON timeline_authority.checkpoints,timeline_authority.generation_migrations TO timeline_reader,timeline_operator;
GRANT EXECUTE ON FUNCTION timeline_authority.append_checkpoint(jsonb,boolean) TO timeline_operator;
RESET ROLE;
