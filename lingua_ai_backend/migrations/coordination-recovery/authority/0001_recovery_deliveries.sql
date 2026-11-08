-- Inactive successor: delivery fences for exact same-authorized intent only.
GRANT CREATE ON SCHEMA timeline_authority TO timeline_coordination_owner;
SET ROLE timeline_coordination_owner;
CREATE TABLE timeline_authority.recovery_schema_migrations (
 migration_id text PRIMARY KEY,file_sha256 text NOT NULL CHECK(file_sha256~'^[a-f0-9]{64}$'),
 manifest_sha256 text NOT NULL CHECK(manifest_sha256~'^[a-f0-9]{64}$'),predecessor_sha256 text NOT NULL CHECK(predecessor_sha256~'^[a-f0-9]{64}$'),
 applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),actor text NOT NULL
);
CREATE TABLE timeline_authority.recovery_deliveries (
 intent_id uuid NOT NULL REFERENCES timeline_authority.coordination_intents(intent_id),epoch integer NOT NULL CHECK(epoch BETWEEN 1 AND 8),
 delivery_id uuid UNIQUE NOT NULL,worker_id uuid NOT NULL,token jsonb NOT NULL,request_sha256 text NOT NULL,
 generation bigint NOT NULL,started_phase text NOT NULL,actor text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(intent_id,epoch)
);
CREATE TABLE timeline_authority.recovery_outcomes (
 delivery_id uuid PRIMARY KEY REFERENCES timeline_authority.recovery_deliveries(delivery_id),outcome text NOT NULL,
 reason text NOT NULL,actor text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE timeline_authority.import_assessments (
 assessment_id uuid PRIMARY KEY,request jsonb NOT NULL,evidence jsonb NOT NULL,evidence_sha256 text NOT NULL CHECK(evidence_sha256~'^[a-f0-9]{64}$'),
 actor text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_recovery_history BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.recovery_schema_migrations FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE TRIGGER immutable_recovery_deliveries BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.recovery_deliveries FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE TRIGGER immutable_recovery_outcomes BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.recovery_outcomes FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE TRIGGER immutable_import_assessments BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.import_assessments FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE FUNCTION timeline_authority.m4d_uuid(v text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(v~'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$',false)
$$;
CREATE FUNCTION timeline_authority.m4d_start(r jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE i timeline_authority.coordination_intents%ROWTYPE; s timeline_authority.coordination_state%ROWTYPE;
 d timeline_authority.recovery_deliveries%ROWTYPE; epoch_value integer; result jsonb;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_RECOVERY_DELIVERY'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>3 OR EXISTS(SELECT 1 FROM jsonb_each(r) p WHERE jsonb_typeof(p.value)<>'string')
  OR NOT timeline_authority.m4d_uuid(r->>'intentId') OR NOT timeline_authority.m4d_uuid(r->>'deliveryId') OR NOT timeline_authority.m4d_uuid(r->>'workerId') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_RECOVERY_DELIVERY'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF NOT FOUND OR i.actor<>session_user OR i.generation<>s.generation OR i.timeline_id<>s.timeline_id
  OR i.request->>'kind' NOT IN('CLOSE','OPEN') OR s.revision<>i.begin_revision+(CASE WHEN i.phase='COMPLETE' THEN 1 ELSE 0 END)
  OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,CASE WHEN i.phase='COMPLETE' THEN 4 ELSE 1 END) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 SELECT * INTO d FROM timeline_authority.recovery_deliveries WHERE delivery_id=(r->>'deliveryId')::uuid;
 IF FOUND THEN
  IF d.intent_id<>i.intent_id OR d.worker_id::text<>r->>'workerId' OR d.actor<>session_user THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
  RETURN d.token;
 END IF;
 SELECT coalesce(max(epoch),0)+1 INTO epoch_value FROM timeline_authority.recovery_deliveries WHERE intent_id=i.intent_id;
 IF epoch_value>8 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_EXHAUSTED'; END IF;
 result:=r||jsonb_build_object('epoch',epoch_value::text,'requestSha256',i.request_sha256);
 INSERT INTO timeline_authority.recovery_deliveries(intent_id,epoch,delivery_id,worker_id,token,request_sha256,generation,started_phase,actor)
  VALUES(i.intent_id,epoch_value,(r->>'deliveryId')::uuid,(r->>'workerId')::uuid,result,i.request_sha256,i.generation,i.phase,session_user);
 RETURN result;
END $$;
CREATE FUNCTION timeline_authority.m4d_check_delivery(t jsonb,r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF t IS NULL OR jsonb_typeof(t)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='STALE_RECOVERY_WORKER'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(t))<>5 OR NOT EXISTS(
  SELECT 1 FROM timeline_authority.recovery_deliveries d JOIN timeline_authority.coordination_intents i ON i.intent_id=d.intent_id
  WHERE d.token=t AND i.request=r AND d.actor=session_user AND i.actor=session_user AND d.request_sha256=i.request_sha256
   AND d.epoch=(SELECT max(x.epoch) FROM timeline_authority.recovery_deliveries x WHERE x.intent_id=i.intent_id)) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='STALE_RECOVERY_WORKER'; END IF;
END $$;
CREATE FUNCTION timeline_authority.m4d_progress(r jsonb,operation text,step integer,evidence jsonb,delivery jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF r->'kind'='"CLOSE"'::jsonb THEN PERFORM timeline_authority.m4b_validate_plan(r);
 ELSIF r->'kind'='"OPEN"'::jsonb THEN PERFORM timeline_authority.m4c_validate_open(r);
 ELSE RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF operation IS NULL OR operation NOT IN('begin','record','complete') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_RECOVERY_DELIVERY'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 IF delivery IS NULL THEN
  IF EXISTS(SELECT 1 FROM timeline_authority.recovery_deliveries WHERE intent_id=(r->>'intentId')::uuid) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='STALE_RECOVERY_WORKER'; END IF;
 ELSE PERFORM timeline_authority.m4d_check_delivery(delivery,r); END IF;
 IF r->>'kind'='CLOSE' THEN
  IF operation='begin' THEN RETURN timeline_authority.begin_coordination(r);
  ELSIF operation='record' THEN RETURN timeline_authority.record_coordination_step(r,step,evidence);
  ELSE RETURN timeline_authority.complete_coordination(r); END IF;
 ELSE
  IF operation='begin' THEN RETURN timeline_authority.begin_resume(r);
  ELSIF operation='record' THEN RETURN timeline_authority.record_resume_step(r,step,evidence);
  ELSE RETURN timeline_authority.complete_resume(r); END IF;
 END IF;
END $$;
CREATE FUNCTION timeline_authority.m4d_finish(t jsonb,outcome_value text,reason_value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE i timeline_authority.coordination_intents%ROWTYPE; s timeline_authority.coordination_state%ROWTYPE; o timeline_authority.recovery_outcomes%ROWTYPE;
BEGIN
 IF outcome_value IS NULL OR outcome_value NOT IN('VERIFIED_COMMITTED','PENDING_RECOVERY','INCONSISTENT_MANUAL_INTERVENTION')
  OR reason_value IS NULL OR reason_value NOT IN('MATCHING_DURABLE_EVIDENCE','DATABASE_UNAVAILABLE','EVIDENCE_CONFLICT','RETRY_REQUIRED','UNKNOWN_COMMIT') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_RECOVERY_DELIVERY'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id::text=t->>'intentId';
 PERFORM timeline_authority.m4d_check_delivery(t,i.request);
 IF outcome_value='VERIFIED_COMMITTED' THEN
  s:=timeline_authority.m4b_checked_state();
  IF i.phase<>'COMPLETE' OR s.generation<>i.generation OR s.timeline_id<>i.timeline_id OR s.revision<>i.begin_revision+1
   OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,4) OR s.mode<>(CASE WHEN i.request->>'kind'='OPEN' THEN 'OPEN' ELSE 'CLOSED' END) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 END IF;
 SELECT * INTO o FROM timeline_authority.recovery_outcomes WHERE delivery_id=(t->>'deliveryId')::uuid;
 IF FOUND THEN
  IF o.outcome<>outcome_value OR o.reason<>reason_value OR o.actor<>session_user THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 ELSE INSERT INTO timeline_authority.recovery_outcomes VALUES((t->>'deliveryId')::uuid,outcome_value,reason_value,session_user,clock_timestamp()); END IF;
END $$;
CREATE FUNCTION timeline_authority.m4d_assess_import(r jsonb,e jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; old timeline_authority.import_assessments%ROWTYPE; k text;
BEGIN
 IF r IS NULL OR e IS NULL OR jsonb_typeof(r)<>'object' OR jsonb_typeof(e)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_IMPORT_ASSESSMENT'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>2 OR r->'kind' IS DISTINCT FROM '"ASSESS_IMPORT"'::jsonb OR NOT timeline_authority.m4d_uuid(r->>'assessmentId')
  OR (SELECT count(*) FROM jsonb_object_keys(e))<>12 OR EXISTS(SELECT 1 FROM jsonb_each(e) p WHERE p.key<>'adoptionAuthorized' AND jsonb_typeof(p.value)<>'string')
  OR e->'status' IS DISTINCT FROM '"BLOCKED_VALIDATION_ONLY"'::jsonb OR e->'adoptionAuthorized' IS DISTINCT FROM 'false'::jsonb
  OR coalesce(e->>'inventorySha256','')!~'^[a-f0-9]{64}$' OR coalesce(e->>'schemaSha256','')!~'^[a-f0-9]{64}$' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_IMPORT_ASSESSMENT'; END IF;
 FOREACH k IN ARRAY ARRAY['status','authorityGeneration','authorityRevision','authorityTimelineId','appStorageIdentity','appDatabaseInstanceId','appGeneration','appTimelineId','controlVersion','inventorySha256','schemaSha256'] LOOP
  IF jsonb_typeof(e->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_IMPORT_ASSESSMENT'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['authorityTimelineId','appDatabaseInstanceId','appTimelineId'] LOOP
  IF NOT timeline_authority.m4d_uuid(e->>k) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_IMPORT_ASSESSMENT'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['authorityGeneration','authorityRevision','appGeneration','controlVersion'] LOOP
  IF (e->>k)!~'^(0|[1-9][0-9]{0,15})$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_IMPORT_ASSESSMENT'; END IF;
  IF (e->>k)::bigint>9007199254740990 OR (k<>'controlVersion' AND (e->>k)::bigint=0) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_IMPORT_ASSESSMENT'; END IF;
 END LOOP;
 IF (e->>'appStorageIdentity')!~'^[a-z][a-z0-9._-]{0,95}$' OR NOT EXISTS(SELECT 1 FROM timeline_authority.issued i WHERE i.timeline_id::text=e->>'appTimelineId' AND i.generation::text=e->>'appGeneration') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_IMPORT_ASSESSMENT'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 IF s.mode<>'CLOSED' OR s.pending_intent_count<>0 OR s.pending_effect_count<>0 OR s.generation::text IS DISTINCT FROM e->>'authorityGeneration'
  OR s.revision::text IS DISTINCT FROM e->>'authorityRevision' OR s.timeline_id::text IS DISTINCT FROM e->>'authorityTimelineId'
  OR s.application_storage_identity IS DISTINCT FROM e->>'appStorageIdentity' OR s.application_database_instance_id::text IS DISTINCT FROM e->>'appDatabaseInstanceId' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 SELECT * INTO old FROM timeline_authority.import_assessments WHERE assessment_id=(r->>'assessmentId')::uuid;
 IF FOUND THEN
  IF old.request<>r OR old.evidence<>e OR old.actor<>session_user THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 ELSE INSERT INTO timeline_authority.import_assessments(assessment_id,request,evidence,evidence_sha256,actor)
  VALUES((r->>'assessmentId')::uuid,r,e,encode(sha256(convert_to(e::text,'UTF8')),'hex'),session_user); END IF;
END $$;
REVOKE ALL ON timeline_authority.recovery_schema_migrations,timeline_authority.recovery_deliveries,timeline_authority.recovery_outcomes,timeline_authority.import_assessments FROM PUBLIC;
REVOKE ALL ON FUNCTION timeline_authority.m4d_uuid(text),timeline_authority.m4d_start(jsonb),timeline_authority.m4d_check_delivery(jsonb,jsonb),
 timeline_authority.m4d_progress(jsonb,text,integer,jsonb,jsonb),timeline_authority.m4d_finish(jsonb,text,text),timeline_authority.m4d_assess_import(jsonb,jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION timeline_authority.begin_coordination(jsonb),timeline_authority.record_coordination_step(jsonb,integer,jsonb),timeline_authority.complete_coordination(jsonb),
 timeline_authority.begin_resume(jsonb),timeline_authority.record_resume_step(jsonb,integer,jsonb),timeline_authority.complete_resume(jsonb) FROM timeline_operator;
GRANT SELECT ON timeline_authority.recovery_schema_migrations TO timeline_operator,timeline_reader;
GRANT SELECT ON timeline_authority.recovery_deliveries,timeline_authority.recovery_outcomes,timeline_authority.import_assessments TO timeline_operator;
GRANT EXECUTE ON FUNCTION timeline_authority.m4d_start(jsonb),timeline_authority.m4d_progress(jsonb,text,integer,jsonb,jsonb),timeline_authority.m4d_finish(jsonb,text,text),timeline_authority.m4d_assess_import(jsonb,jsonb) TO timeline_operator;
RESET ROLE;
REVOKE CREATE ON SCHEMA timeline_authority FROM timeline_coordination_owner;
