-- Inactive M4-B extension. Explicit synthetic migration only; no active upgrade.
ALTER TABLE timeline_authority.state ADD COLUMN application_storage_identity text,
  ADD COLUMN application_database_instance_id uuid;
GRANT USAGE,CREATE ON SCHEMA timeline_authority TO timeline_coordination_owner;
GRANT SELECT ON timeline_authority.state,timeline_authority.current_state,timeline_authority.issued,
  timeline_authority.audit,timeline_authority.file_effects TO timeline_coordination_owner;
GRANT UPDATE(mode,revision,updated_at,last_event) ON timeline_authority.state TO timeline_coordination_owner;
GRANT INSERT ON timeline_authority.audit TO timeline_coordination_owner;
GRANT REFERENCES(timeline_id) ON timeline_authority.issued TO timeline_coordination_owner;
-- Every legacy operator mutation entry point is removed from this opt-in role.
-- The original active source and deployments are unchanged. Owner effect finish
-- keeps its existing grant and takes no H0 lock, allowing pending CLOSE to drain.
REVOKE EXECUTE ON FUNCTION timeline_authority.transition(jsonb),
  timeline_authority.bind_objects(text,text,text,text),timeline_authority.object_adopt(uuid,bigint,text),
  timeline_authority.object_reconcile_complete(uuid,bigint,integer,text,text) FROM timeline_operator;
SET ROLE timeline_coordination_owner;
CREATE TABLE timeline_authority.coordination_schema_migrations (
  migration_id text PRIMARY KEY, file_sha256 text NOT NULL CHECK(file_sha256~'^[0-9a-f]{64}$'),
  manifest_sha256 text NOT NULL CHECK(manifest_sha256~'^[0-9a-f]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(), actor text NOT NULL
);
CREATE TABLE timeline_authority.coordination_intents (
  intent_id uuid PRIMARY KEY, request jsonb NOT NULL CHECK(jsonb_typeof(request)='object'),
  request_sha256 text NOT NULL CHECK(request_sha256~'^[0-9a-f]{64}$'),
  environment text NOT NULL, coordinator_id uuid NOT NULL, actor text NOT NULL,
  timeline_id uuid NOT NULL REFERENCES timeline_authority.issued(timeline_id) ON DELETE RESTRICT,
  generation bigint NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740990),
  begin_revision bigint NOT NULL CHECK(begin_revision BETWEEN 1 AND 9007199254740989),
  phase text NOT NULL CHECK(phase IN ('PREPARED','APP_COMMITTED','VERIFIED','COMPLETE')),
  next_step integer NOT NULL CHECK(next_step BETWEEN 2 AND 5),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
  UNIQUE(environment,begin_revision), CHECK((phase='COMPLETE')=(completed_at IS NOT NULL)),
  CHECK(next_step=CASE phase WHEN 'PREPARED' THEN 2 WHEN 'APP_COMMITTED' THEN 3 WHEN 'VERIFIED' THEN 4 ELSE 5 END)
);
CREATE UNIQUE INDEX coordination_one_pending_uq ON timeline_authority.coordination_intents(environment) WHERE completed_at IS NULL;
CREATE TABLE timeline_authority.coordination_steps (
  intent_id uuid NOT NULL REFERENCES timeline_authority.coordination_intents(intent_id) ON DELETE RESTRICT,
  step_no integer NOT NULL CHECK(step_no BETWEEN 1 AND 4), event_id uuid NOT NULL UNIQUE,
  phase text NOT NULL CHECK(phase IN ('PREPARED','APP_COMMITTED','VERIFIED','COMPLETE')),
  authority_revision bigint NOT NULL CHECK(authority_revision BETWEEN 1 AND 9007199254740990),
  evidence jsonb NOT NULL, evidence_sha256 text NOT NULL CHECK(evidence_sha256~'^[0-9a-f]{64}$'),
  actor text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(intent_id,step_no)
);
CREATE FUNCTION timeline_authority.m4b_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='IMMUTABLE_COORDINATION_EVIDENCE'; END $$;
CREATE TRIGGER immutable_coordination_steps BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.coordination_steps
  FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE TRIGGER immutable_coordination_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.coordination_schema_migrations
  FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE TRIGGER retain_coordination_intents BEFORE DELETE OR TRUNCATE ON timeline_authority.coordination_intents
  FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE FUNCTION timeline_authority.m4b_intent_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF (to_jsonb(NEW)-'phase'-'next_step'-'completed_at') IS DISTINCT FROM (to_jsonb(OLD)-'phase'-'next_step'-'completed_at')
    OR NEW.next_step<>OLD.next_step+1 OR OLD.phase='COMPLETE' THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER monotonic_coordination_intent BEFORE UPDATE ON timeline_authority.coordination_intents
  FOR EACH ROW EXECUTE FUNCTION timeline_authority.m4b_intent_transition();
CREATE FUNCTION timeline_authority.m4b_validate_plan(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text;
BEGIN
  IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(r))<>12 OR EXISTS(SELECT 1 FROM jsonb_object_keys(r) AS p(key) WHERE p.key NOT IN
    ('intentId','coordinatorId','kind','environment','authorityStorageIdentity','appStorageIdentity','appDatabaseInstanceId',
     'dataTimelineId','generation','expectedRevision','expectedControlVersion','appEventId')) THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  FOR k IN SELECT jsonb_object_keys(r) LOOP
    IF jsonb_typeof(r->k)<>'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['intentId','coordinatorId','appDatabaseInstanceId','dataTimelineId','appEventId'] LOOP
    IF (r->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['generation','expectedRevision','expectedControlVersion'] LOOP
    IF (r->>k)!~'^(0|[1-9][0-9]{0,15})$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
    IF (r->>k)::bigint>9007199254740990 OR (k<>'expectedControlVersion' AND (r->>k)::bigint=0) THEN
      RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  END LOOP;
  IF r->>'kind'<>'CLOSE' OR (r->>'environment')!~'^[a-z][a-z0-9._-]{0,63}$'
    OR (r->>'authorityStorageIdentity')!~'^[a-z][a-z0-9._-]{0,95}$'
    OR (r->>'appStorageIdentity')!~'^[a-z][a-z0-9._-]{0,95}$'
    OR (r->>'expectedRevision')::bigint>9007199254740988 OR (r->>'expectedControlVersion')::bigint>=9007199254740990 THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
END $$;
CREATE FUNCTION timeline_authority.m4b_sub_event(id uuid,n integer) RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT (substr(h,1,8)||'-'||substr(h,9,4)||'-4'||substr(h,14,3)||'-8'||substr(h,18,3)||'-'||substr(h,21,12))::uuid
  FROM (SELECT encode(sha256(convert_to(id::text||':'||n::text,'UTF8')),'hex') h) v
$$;
CREATE FUNCTION timeline_authority.m4b_expected_evidence(r jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',r->>'intentId','appEventId',r->>'appEventId',
   'requestSha256',encode(sha256(convert_to(r::text,'UTF8')),'hex'),'controlVersion',((r->>'expectedControlVersion')::bigint+1)::text,
   'dataTimelineId',r->>'dataTimelineId','authorityRevision',((r->>'expectedRevision')::bigint+1)::text,
   'authorityGeneration',r->>'generation','storageIdentity',r->>'appStorageIdentity',
   'databaseInstanceId',r->>'appDatabaseInstanceId','writeState','CLOSED')
$$;
CREATE VIEW timeline_authority.coordination_state AS
SELECT c.*, s.application_storage_identity,s.application_database_instance_id,2 AS coordination_protocol,
  (SELECT count(*) FROM timeline_authority.coordination_intents i WHERE i.completed_at IS NULL) AS pending_intent_count,
  EXISTS(SELECT 1 FROM timeline_authority.audit a WHERE a.event_id=c.last_event AND
    a.result->>'application_storage_identity'=s.application_storage_identity AND
    a.result->>'application_database_instance_id'=s.application_database_instance_id::text) AS binding_audit_valid
FROM timeline_authority.current_state c JOIN timeline_authority.state s USING(singleton);
CREATE FUNCTION timeline_authority.m4b_intent_result(i timeline_authority.coordination_intents) RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',i.intent_id,'request',i.request,'requestSha256',i.request_sha256,
   'beginRevision',i.begin_revision::text,'phase',i.phase,'nextStep',i.next_step,'actor',i.actor)
$$;
CREATE FUNCTION timeline_authority.m4b_checked_state() RETURNS timeline_authority.coordination_state
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE;
BEGIN
 SELECT * INTO s FROM timeline_authority.coordination_state;
 IF NOT FOUND OR NOT s.is_primary OR NOT s.ledger_valid OR NOT s.audit_valid OR NOT s.binding_audit_valid
   OR s.issued_count<>s.generation OR s.audit_count<>s.revision OR s.application_storage_identity IS NULL
   OR s.application_database_instance_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='AUTHORITY_STATE_INVALID'; END IF;
 RETURN s;
END $$;
CREATE FUNCTION timeline_authority.begin_coordination(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; i timeline_authority.coordination_intents%ROWTYPE;
  result jsonb; event uuid;
BEGIN
 PERFORM timeline_authority.m4b_validate_plan(r);
 PERFORM pg_advisory_xact_lock(110013,1);
 PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 IF s.environment<>r->>'environment' OR s.storage_identity<>r->>'authorityStorageIdentity'
   OR s.application_storage_identity<>r->>'appStorageIdentity' OR s.application_database_instance_id::text<>r->>'appDatabaseInstanceId'
   OR s.timeline_id::text<>r->>'dataTimelineId' OR s.generation<>(r->>'generation')::bigint THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF FOUND THEN
   IF i.request<>r OR i.actor<>session_user OR s.mode<>'CLOSED' OR
     s.revision<>i.begin_revision+(CASE WHEN i.phase='COMPLETE' THEN 1 ELSE 0 END) OR
     s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,CASE WHEN i.phase='COMPLETE' THEN 4 ELSE 1 END) THEN
     RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
   RETURN timeline_authority.m4b_intent_result(i);
 END IF;
 IF s.mode<>'OPEN' OR s.revision<>(r->>'expectedRevision')::bigint OR s.pending_intent_count<>0 THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 event:=timeline_authority.m4b_sub_event((r->>'intentId')::uuid,1);
 UPDATE timeline_authority.state SET mode='CLOSED',revision=revision+1,updated_at=clock_timestamp(),last_event=event WHERE singleton;
 SELECT to_jsonb(v) INTO result FROM timeline_authority.state v WHERE singleton;
 INSERT INTO timeline_authority.audit(event_id,environment,revision,actor,request,result)
   VALUES(event,s.environment,s.revision+1,session_user,r,result);
 INSERT INTO timeline_authority.coordination_intents(intent_id,request,request_sha256,environment,coordinator_id,actor,timeline_id,generation,begin_revision,phase,next_step)
   VALUES((r->>'intentId')::uuid,r,encode(sha256(convert_to(r::text,'UTF8')),'hex'),s.environment,(r->>'coordinatorId')::uuid,session_user,s.timeline_id,s.generation,s.revision+1,'PREPARED',2) RETURNING * INTO i;
 INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor)
   VALUES(i.intent_id,1,event,'PREPARED',i.begin_revision,r,i.request_sha256,session_user);
 RETURN timeline_authority.m4b_intent_result(i);
END $$;
CREATE FUNCTION timeline_authority.record_coordination_step(r jsonb, expected_step integer, supplied_evidence jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; i timeline_authority.coordination_intents%ROWTYPE; target text;
BEGIN
 PERFORM timeline_authority.m4b_validate_plan(r);
 IF expected_step IS NULL OR expected_step NOT IN (2,3) OR supplied_evidence IS DISTINCT FROM timeline_authority.m4b_expected_evidence(r) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);
 PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF NOT FOUND OR i.request<>r OR i.actor<>session_user OR s.mode<>'CLOSED' OR s.revision<>i.begin_revision
   OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,1) OR s.timeline_id<>i.timeline_id OR s.generation<>i.generation THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 target:=CASE expected_step WHEN 2 THEN 'APP_COMMITTED' ELSE 'VERIFIED' END;
 IF i.phase=target AND i.next_step=expected_step+1 AND EXISTS(SELECT 1 FROM timeline_authority.coordination_steps p
   WHERE p.intent_id=i.intent_id AND p.step_no=expected_step AND p.evidence=supplied_evidence) THEN
   RETURN timeline_authority.m4b_intent_result(i); END IF;
 IF i.next_step<>expected_step THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor)
   VALUES(i.intent_id,expected_step,timeline_authority.m4b_sub_event(i.intent_id,expected_step),target,i.begin_revision,supplied_evidence,
    encode(sha256(convert_to(supplied_evidence::text,'UTF8')),'hex'),session_user);
 UPDATE timeline_authority.coordination_intents SET phase=target,next_step=next_step+1 WHERE intent_id=i.intent_id RETURNING * INTO i;
 RETURN timeline_authority.m4b_intent_result(i);
END $$;
CREATE FUNCTION timeline_authority.complete_coordination(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; i timeline_authority.coordination_intents%ROWTYPE; event uuid; result jsonb;
BEGIN
 PERFORM timeline_authority.m4b_validate_plan(r);
 PERFORM pg_advisory_xact_lock(110013,1);
 PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF NOT FOUND OR i.request<>r OR i.actor<>session_user OR s.mode<>'CLOSED' OR s.timeline_id<>i.timeline_id OR s.generation<>i.generation
   OR s.application_storage_identity<>r->>'appStorageIdentity' OR s.application_database_instance_id::text<>r->>'appDatabaseInstanceId' THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 event:=timeline_authority.m4b_sub_event(i.intent_id,4);
 IF i.phase='COMPLETE' AND s.last_event=event AND s.revision=i.begin_revision+1 THEN RETURN timeline_authority.m4b_intent_result(i); END IF;
 IF i.phase<>'VERIFIED' OR i.next_step<>4 OR s.revision<>i.begin_revision OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,1)
   OR s.pending_effect_count<>0 OR s.pending_intent_count<>1 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_REQUIRED'; END IF;
 INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor)
   VALUES(i.intent_id,4,event,'COMPLETE',i.begin_revision+1,timeline_authority.m4b_expected_evidence(r),
     encode(sha256(convert_to(timeline_authority.m4b_expected_evidence(r)::text,'UTF8')),'hex'),session_user);
 UPDATE timeline_authority.coordination_intents SET phase='COMPLETE',next_step=5,completed_at=clock_timestamp()
   WHERE intent_id=i.intent_id RETURNING * INTO i;
 UPDATE timeline_authority.state SET revision=revision+1,updated_at=clock_timestamp(),last_event=event WHERE singleton;
 SELECT to_jsonb(v) INTO result FROM timeline_authority.state v WHERE singleton;
 INSERT INTO timeline_authority.audit(event_id,environment,revision,actor,request,result)
   VALUES(event,s.environment,s.revision+1,session_user,r,result);
 RETURN timeline_authority.m4b_intent_result(i);
END $$;
REVOKE ALL ON timeline_authority.coordination_schema_migrations,timeline_authority.coordination_intents,
  timeline_authority.coordination_steps,timeline_authority.coordination_state FROM PUBLIC;
REVOKE ALL ON FUNCTION timeline_authority.m4b_immutable(),timeline_authority.m4b_intent_transition(),
  timeline_authority.m4b_validate_plan(jsonb),timeline_authority.m4b_sub_event(uuid,integer),timeline_authority.m4b_expected_evidence(jsonb),
  timeline_authority.m4b_intent_result(timeline_authority.coordination_intents),timeline_authority.m4b_checked_state(),
  timeline_authority.begin_coordination(jsonb),timeline_authority.record_coordination_step(jsonb,integer,jsonb),
  timeline_authority.complete_coordination(jsonb) FROM PUBLIC;
GRANT SELECT ON timeline_authority.coordination_state,timeline_authority.coordination_schema_migrations TO timeline_reader,timeline_operator;
GRANT SELECT ON timeline_authority.coordination_intents,timeline_authority.coordination_steps TO timeline_operator;
GRANT EXECUTE ON FUNCTION timeline_authority.begin_coordination(jsonb),timeline_authority.record_coordination_step(jsonb,integer,jsonb),
  timeline_authority.complete_coordination(jsonb) TO timeline_operator;
RESET ROLE;
REVOKE CREATE ON SCHEMA timeline_authority FROM timeline_coordination_owner;
