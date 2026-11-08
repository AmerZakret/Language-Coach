GRANT CREATE ON SCHEMA timeline_authority TO timeline_coordination_owner;
SET ROLE timeline_coordination_owner;
CREATE FUNCTION timeline_authority.m4e_validate_seal(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text; b jsonb;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>21 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 b:=r;
 FOREACH k IN ARRAY ARRAY['sourceTimelineId','sourceGeneration','sourceLastEventId','sourceLastIntentId','sourceState','sourceAuthorityFloor','sourceSchemaSha256','checkpointId','inventorySha256'] LOOP
  IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  b:=b-k;
 END LOOP;
 PERFORM timeline_authority.m4b_validate_plan(b||'{"kind":"CLOSE"}'::jsonb);
 IF r->'kind' IS DISTINCT FROM '"SEAL"'::jsonb OR r->>'sourceState' NOT IN('OPEN','CLOSED') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceTimelineId','sourceLastEventId','sourceLastIntentId','checkpointId'] LOOP
  IF (r->>k)!~'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['sourceGeneration','sourceAuthorityFloor'] LOOP
  IF (r->>k)!~'^(0|[1-9][0-9]{0,15})$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  IF (r->>k)::bigint>9007199254740990 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 IF (r->>'sourceGeneration')::bigint=0 OR (r->>'sourceGeneration')::bigint>=(r->>'generation')::bigint OR r->>'sourceTimelineId'=r->>'dataTimelineId'
  OR (r->>'sourceAuthorityFloor')::bigint>(r->>'expectedRevision')::bigint OR (r->>'sourceState'='CLOSED' AND r->>'appEventId'<>r->>'sourceLastEventId')
  OR (r->>'sourceSchemaSha256')!~'^[a-f0-9]{64}$' OR (r->>'inventorySha256')!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
END $$;
REVOKE ALL ON FUNCTION timeline_authority.m4e_validate_seal(jsonb) FROM PUBLIC;
CREATE TABLE timeline_authority.generation_migrations(migration_id text PRIMARY KEY,file_sha256 text NOT NULL,manifest_sha256 text NOT NULL,predecessor_sha256 text NOT NULL,actor text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TRIGGER immutable_generation_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.generation_migrations FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE FUNCTION timeline_authority.m4e_seal_evidence(r jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',r->>'intentId','requestSha256',encode(sha256(convert_to(r::text,'UTF8')),'hex'),'appEventId',r->>'appEventId',
 'controlVersion',((r->>'expectedControlVersion')::bigint+CASE WHEN r->>'sourceState'='OPEN' THEN 1 ELSE 0 END)::text,
 'sourceTimelineId',r->>'sourceTimelineId','sourceGeneration',r->>'sourceGeneration','targetTimelineId',r->>'dataTimelineId','targetGeneration',r->>'generation',
 'authorityRevision',((r->>'expectedRevision')::bigint+1)::text,'appAuthorityFloor',CASE WHEN r->>'sourceState'='OPEN' THEN ((r->>'expectedRevision')::bigint+1)::text ELSE r->>'sourceAuthorityFloor' END,
 'storageIdentity',r->>'appStorageIdentity','databaseInstanceId',r->>'appDatabaseInstanceId','writeState','CLOSED','inventorySha256',r->>'inventorySha256')
$$;
CREATE FUNCTION timeline_authority.m4e_seal(r jsonb,operation text,expected_step integer,supplied_evidence jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; i timeline_authority.coordination_intents%ROWTYPE; event uuid; result jsonb; target text;
BEGIN
 PERFORM timeline_authority.m4e_validate_seal(r);
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 IF s.mode<>'MAINTENANCE' OR s.timeline_id::text<>r->>'dataTimelineId' OR s.generation::text<>r->>'generation'
  OR s.environment<>r->>'environment' OR s.storage_identity<>r->>'authorityStorageIdentity' OR s.application_storage_identity<>r->>'appStorageIdentity'
  OR s.application_database_instance_id::text<>r->>'appDatabaseInstanceId' OR NOT timeline_authority.m4c_no_external_effects()
  OR NOT EXISTS(SELECT 1 FROM timeline_authority.issued x WHERE x.timeline_id::text=r->>'sourceTimelineId' AND x.generation::text=r->>'sourceGeneration') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF FOUND AND (i.request<>r OR i.actor<>session_user OR s.revision<>i.begin_revision+(CASE WHEN i.phase='COMPLETE' THEN 1 ELSE 0 END)
  OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,CASE WHEN i.phase='COMPLETE' THEN 4 ELSE 1 END)) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 IF operation='begin' THEN
  IF i.intent_id IS NOT NULL THEN RETURN timeline_authority.m4b_intent_result(i); END IF;
  IF s.pending_intent_count<>0 OR s.revision::text<>r->>'expectedRevision' OR s.last_event::text<>r->>'checkpointId' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
  event:=timeline_authority.m4b_sub_event((r->>'intentId')::uuid,1);
  UPDATE timeline_authority.state SET revision=revision+1,updated_at=clock_timestamp(),last_event=event WHERE singleton;
  SELECT to_jsonb(v) INTO result FROM timeline_authority.state v WHERE singleton;
  INSERT INTO timeline_authority.audit(event_id,environment,revision,actor,request,result) VALUES(event,s.environment,s.revision+1,session_user,r,result);
  INSERT INTO timeline_authority.coordination_intents(intent_id,request,request_sha256,environment,coordinator_id,actor,timeline_id,generation,begin_revision,phase,next_step)
   VALUES((r->>'intentId')::uuid,r,encode(sha256(convert_to(r::text,'UTF8')),'hex'),s.environment,(r->>'coordinatorId')::uuid,session_user,s.timeline_id,s.generation,s.revision+1,'PREPARED',2) RETURNING * INTO i;
  INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor) VALUES(i.intent_id,1,event,'PREPARED',i.begin_revision,r,i.request_sha256,session_user);
 ELSIF operation='record' THEN
  IF i.intent_id IS NULL OR expected_step IS NULL OR expected_step NOT IN(2,3) OR supplied_evidence IS DISTINCT FROM timeline_authority.m4e_seal_evidence(r) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
  target:=CASE expected_step WHEN 2 THEN 'APP_COMMITTED' ELSE 'VERIFIED' END;
  IF i.phase=target AND i.next_step=expected_step+1 AND EXISTS(SELECT 1 FROM timeline_authority.coordination_steps p WHERE p.intent_id=i.intent_id AND p.step_no=expected_step AND p.evidence=supplied_evidence) THEN RETURN timeline_authority.m4b_intent_result(i); END IF;
  IF i.next_step<>expected_step THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
  INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor) VALUES(i.intent_id,expected_step,timeline_authority.m4b_sub_event(i.intent_id,expected_step),target,i.begin_revision,supplied_evidence,encode(sha256(convert_to(supplied_evidence::text,'UTF8')),'hex'),session_user);
  UPDATE timeline_authority.coordination_intents SET phase=target,next_step=next_step+1 WHERE intent_id=i.intent_id RETURNING * INTO i;
 ELSIF operation='complete' THEN
  IF i.intent_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_REQUIRED'; END IF;
  IF i.phase='COMPLETE' THEN RETURN timeline_authority.m4b_intent_result(i); END IF;
  IF i.phase<>'VERIFIED' OR i.next_step<>4 OR s.pending_intent_count<>1 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_REQUIRED'; END IF;
  event:=timeline_authority.m4b_sub_event(i.intent_id,4);
  INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor) VALUES(i.intent_id,4,event,'COMPLETE',i.begin_revision+1,timeline_authority.m4e_seal_evidence(r),encode(sha256(convert_to(timeline_authority.m4e_seal_evidence(r)::text,'UTF8')),'hex'),session_user);
  UPDATE timeline_authority.coordination_intents SET phase='COMPLETE',next_step=5,completed_at=clock_timestamp() WHERE intent_id=i.intent_id RETURNING * INTO i;
  UPDATE timeline_authority.state SET revision=revision+1,updated_at=clock_timestamp(),last_event=event WHERE singleton;
  SELECT to_jsonb(v) INTO result FROM timeline_authority.state v WHERE singleton;
  INSERT INTO timeline_authority.audit(event_id,environment,revision,actor,request,result) VALUES(event,s.environment,s.revision+1,session_user,r,result);
 ELSE RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 RETURN timeline_authority.m4b_intent_result(i);
END $$;
REVOKE ALL ON FUNCTION timeline_authority.m4e_seal_evidence(jsonb),timeline_authority.m4e_seal(jsonb,text,integer,jsonb) FROM PUBLIC;
GRANT SELECT ON timeline_authority.generation_migrations TO timeline_reader,timeline_operator;

CREATE OR REPLACE FUNCTION timeline_authority.m4d_start(r jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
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
  OR i.request->>'kind' NOT IN('CLOSE','OPEN','SEAL') OR s.revision<>i.begin_revision+(CASE WHEN i.phase='COMPLETE' THEN 1 ELSE 0 END)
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
CREATE OR REPLACE FUNCTION timeline_authority.m4d_progress(r jsonb,operation text,step integer,evidence jsonb,delivery jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF r->'kind'='"CLOSE"'::jsonb THEN PERFORM timeline_authority.m4b_validate_plan(r);
 ELSIF r->'kind'='"OPEN"'::jsonb THEN PERFORM timeline_authority.m4c_validate_open(r);
 ELSIF r->'kind'='"SEAL"'::jsonb THEN PERFORM timeline_authority.m4e_validate_seal(r);
 ELSE RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF operation IS NULL OR operation NOT IN('begin','record','complete') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_RECOVERY_DELIVERY'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 IF delivery IS NULL THEN
  IF EXISTS(SELECT 1 FROM timeline_authority.recovery_deliveries WHERE intent_id=(r->>'intentId')::uuid) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='STALE_RECOVERY_WORKER'; END IF;
 ELSE PERFORM timeline_authority.m4d_check_delivery(delivery,r); END IF;
 IF r->>'kind'='SEAL' THEN RETURN timeline_authority.m4e_seal(r,operation,step,evidence); END IF;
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
CREATE OR REPLACE FUNCTION timeline_authority.m4d_finish(t jsonb,outcome_value text,reason_value text) RETURNS void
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
   OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,4) OR s.mode<>(CASE WHEN i.request->>'kind'='OPEN' THEN 'OPEN' WHEN i.request->>'kind'='SEAL' THEN 'MAINTENANCE' ELSE 'CLOSED' END) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 END IF;
 SELECT * INTO o FROM timeline_authority.recovery_outcomes WHERE delivery_id=(t->>'deliveryId')::uuid;
 IF FOUND THEN
  IF o.outcome<>outcome_value OR o.reason<>reason_value OR o.actor<>session_user THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 ELSE INSERT INTO timeline_authority.recovery_outcomes VALUES((t->>'deliveryId')::uuid,outcome_value,reason_value,session_user,clock_timestamp()); END IF;
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA timeline_authority FROM timeline_coordination_owner;
