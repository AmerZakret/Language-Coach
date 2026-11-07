-- M4-C inactive successor. Authority opens last; no allocation/import bypass.
GRANT CREATE ON SCHEMA timeline_authority TO timeline_coordination_owner;
GRANT SELECT ON timeline_authority.objects,timeline_authority.object_binding,timeline_authority.object_events,
 timeline_authority.object_reconciliations TO timeline_coordination_owner;
-- No media/effect admission in the deliberately narrow no-effects test profile.
REVOKE EXECUTE ON FUNCTION timeline_authority.begin_file_effect(text,text,uuid,bigint,uuid,text),
 timeline_authority.object_begin(jsonb,uuid),timeline_authority.object_record(uuid,uuid,text,text,uuid,text),
 timeline_authority.object_claim_delete(uuid,uuid) FROM timeline_reader;
SET ROLE timeline_coordination_owner;
CREATE TABLE timeline_authority.resume_schema_migrations (
 migration_id text PRIMARY KEY,file_sha256 text NOT NULL CHECK(file_sha256~'^[0-9a-f]{64}$'),
 manifest_sha256 text NOT NULL CHECK(manifest_sha256~'^[0-9a-f]{64}$'),predecessor_sha256 text NOT NULL CHECK(predecessor_sha256~'^[0-9a-f]{64}$'),
 applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),actor text NOT NULL
);
CREATE TABLE timeline_authority.resume_adoptions (
 intent_id uuid PRIMARY KEY REFERENCES timeline_authority.coordination_intents(intent_id) ON DELETE RESTRICT,
 source_close_intent_id uuid NOT NULL REFERENCES timeline_authority.coordination_intents(intent_id) ON DELETE RESTRICT,
 request jsonb NOT NULL,request_sha256 text NOT NULL CHECK(request_sha256~'^[0-9a-f]{64}$'),
 inventory_sha256 text NOT NULL CHECK(inventory_sha256~'^[0-9a-f]{64}$'),
 app_schema_sha256 text NOT NULL CHECK(app_schema_sha256~'^[0-9a-f]{64}$'),actor text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_resume_history BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.resume_schema_migrations
 FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE TRIGGER immutable_resume_adoptions BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.resume_adoptions
 FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.m4b_immutable();
CREATE FUNCTION timeline_authority.m4c_validate_open(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text; base jsonb;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>18 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId','inventorySha256','applicationSchemaSha256','authoritySchemaSha256','profile'] LOOP
  IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 base:=(r-'sourceCloseIntentId'-'sourceCloseAppEventId'-'inventorySha256'-'applicationSchemaSha256'-'authoritySchemaSha256'-'profile')||'{"kind":"CLOSE"}'::jsonb;
 PERFORM timeline_authority.m4b_validate_plan(base);
 IF r->'kind' IS DISTINCT FROM '"OPEN"'::jsonb OR r->>'profile'<>'same-lineage-no-effects-v1' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId'] LOOP
  IF (r->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['inventorySha256','applicationSchemaSha256','authoritySchemaSha256'] LOOP
  IF (r->>k)!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
END $$;
CREATE FUNCTION timeline_authority.m4c_effects_plan() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('objects',(SELECT count(*) FROM timeline_authority.objects),
  'bindings',(SELECT count(*) FROM timeline_authority.object_binding),'objectEvents',(SELECT count(*) FROM timeline_authority.object_events),
  'reconciliations',(SELECT count(*) FROM timeline_authority.object_reconciliations),
  'activeEffects',(SELECT count(*) FROM timeline_authority.file_effects WHERE status='ACTIVE'),
  'mediaEffectHistory',(SELECT count(*) FROM timeline_authority.file_effects WHERE kind<>'readiness-probe'),
  'storageVerified',false,'deletionAuthorized',false)
$$;
CREATE FUNCTION timeline_authority.m4c_no_external_effects() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM timeline_authority.objects) AND NOT EXISTS(SELECT 1 FROM timeline_authority.object_binding)
  AND NOT EXISTS(SELECT 1 FROM timeline_authority.object_events) AND NOT EXISTS(SELECT 1 FROM timeline_authority.object_reconciliations)
  AND NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects WHERE status='ACTIVE' OR kind<>'readiness-probe')
$$;
CREATE FUNCTION timeline_authority.m4c_open_evidence(r jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',r->>'intentId','appEventId',r->>'appEventId',
 'requestSha256',encode(sha256(convert_to(r::text,'UTF8')),'hex'),'controlVersion',((r->>'expectedControlVersion')::bigint+1)::text,
 'dataTimelineId',r->>'dataTimelineId','authorityRevision',((r->>'expectedRevision')::bigint+1)::text,
 'authorityGeneration',r->>'generation','storageIdentity',r->>'appStorageIdentity','databaseInstanceId',r->>'appDatabaseInstanceId',
 'writeState','OPEN','inventorySha256',r->>'inventorySha256','applicationSchemaSha256',r->>'applicationSchemaSha256')
$$;
CREATE FUNCTION timeline_authority.begin_resume(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; i timeline_authority.coordination_intents%ROWTYPE;
 source timeline_authority.coordination_intents%ROWTYPE; event uuid; result jsonb;
BEGIN
 PERFORM timeline_authority.m4c_validate_open(r);
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 IF s.environment<>r->>'environment' OR s.storage_identity<>r->>'authorityStorageIdentity'
  OR s.application_storage_identity<>r->>'appStorageIdentity' OR s.application_database_instance_id::text<>r->>'appDatabaseInstanceId'
  OR s.timeline_id::text<>r->>'dataTimelineId' OR s.generation<>(r->>'generation')::bigint
  OR (SELECT manifest_sha256 FROM timeline_authority.resume_schema_migrations) IS DISTINCT FROM r->>'authoritySchemaSha256' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF FOUND THEN
  IF i.request<>r OR i.actor<>session_user OR s.revision<>i.begin_revision+(CASE WHEN i.phase='COMPLETE' THEN 1 ELSE 0 END)
    OR s.mode<>(CASE WHEN i.phase='COMPLETE' THEN 'OPEN' ELSE 'CLOSED' END)
    OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,CASE WHEN i.phase='COMPLETE' THEN 4 ELSE 1 END) THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
  RETURN timeline_authority.m4b_intent_result(i); END IF;
 IF s.mode<>'CLOSED' OR s.revision<>(r->>'expectedRevision')::bigint OR s.pending_intent_count<>0 THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 IF NOT timeline_authority.m4c_no_external_effects() THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='EFFECTS_RECONCILIATION_REQUIRED'; END IF;
 SELECT * INTO source FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'sourceCloseIntentId')::uuid;
 IF NOT FOUND OR source.phase<>'COMPLETE' OR source.request->>'kind'<>'CLOSE' OR source.timeline_id<>s.timeline_id OR source.generation<>s.generation
  OR source.begin_revision+1<>s.revision OR s.last_event<>timeline_authority.m4b_sub_event(source.intent_id,4)
  OR source.request->>'appEventId'<>r->>'sourceCloseAppEventId'
  OR (source.request->>'expectedControlVersion')::bigint+1<>(r->>'expectedControlVersion')::bigint THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='ADOPTION_REQUIRED'; END IF;
 event:=timeline_authority.m4b_sub_event((r->>'intentId')::uuid,1);
 UPDATE timeline_authority.state SET revision=revision+1,updated_at=clock_timestamp(),last_event=event WHERE singleton;
 SELECT to_jsonb(v) INTO result FROM timeline_authority.state v WHERE singleton;
 INSERT INTO timeline_authority.audit(event_id,environment,revision,actor,request,result) VALUES(event,s.environment,s.revision+1,session_user,r,result);
 INSERT INTO timeline_authority.coordination_intents(intent_id,request,request_sha256,environment,coordinator_id,actor,timeline_id,generation,begin_revision,phase,next_step)
  VALUES((r->>'intentId')::uuid,r,encode(sha256(convert_to(r::text,'UTF8')),'hex'),s.environment,(r->>'coordinatorId')::uuid,session_user,s.timeline_id,s.generation,s.revision+1,'PREPARED',2) RETURNING * INTO i;
 INSERT INTO timeline_authority.resume_adoptions(intent_id,source_close_intent_id,request,request_sha256,inventory_sha256,app_schema_sha256,actor)
  VALUES(i.intent_id,source.intent_id,r,i.request_sha256,r->>'inventorySha256',r->>'applicationSchemaSha256',session_user);
 INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor)
  VALUES(i.intent_id,1,event,'PREPARED',i.begin_revision,r,i.request_sha256,session_user);
 RETURN timeline_authority.m4b_intent_result(i);
END $$;
CREATE FUNCTION timeline_authority.record_resume_step(r jsonb, expected_step integer, supplied_evidence jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; i timeline_authority.coordination_intents%ROWTYPE; target text;
BEGIN
 PERFORM timeline_authority.m4c_validate_open(r);
 IF expected_step IS NULL OR expected_step NOT IN(2,3) OR supplied_evidence IS DISTINCT FROM timeline_authority.m4c_open_evidence(r) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF NOT FOUND OR i.request<>r OR i.actor<>session_user OR s.mode<>'CLOSED' OR s.revision<>i.begin_revision
  OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,1) OR s.generation<>i.generation OR s.timeline_id<>i.timeline_id
  OR NOT EXISTS(SELECT 1 FROM timeline_authority.resume_adoptions a WHERE a.intent_id=i.intent_id AND a.request=r) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 target:=CASE expected_step WHEN 2 THEN 'APP_COMMITTED' ELSE 'VERIFIED' END;
 IF i.phase=target AND i.next_step=expected_step+1 AND EXISTS(SELECT 1 FROM timeline_authority.coordination_steps p
   WHERE p.intent_id=i.intent_id AND p.step_no=expected_step AND p.evidence=supplied_evidence) THEN RETURN timeline_authority.m4b_intent_result(i); END IF;
 IF i.next_step<>expected_step THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor)
  VALUES(i.intent_id,expected_step,timeline_authority.m4b_sub_event(i.intent_id,expected_step),target,i.begin_revision,supplied_evidence,
   encode(sha256(convert_to(supplied_evidence::text,'UTF8')),'hex'),session_user);
 UPDATE timeline_authority.coordination_intents SET phase=target,next_step=next_step+1 WHERE intent_id=i.intent_id RETURNING * INTO i;
 RETURN timeline_authority.m4b_intent_result(i);
END $$;
CREATE FUNCTION timeline_authority.complete_resume(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s timeline_authority.coordination_state%ROWTYPE; i timeline_authority.coordination_intents%ROWTYPE; event uuid; result jsonb;
BEGIN
 PERFORM timeline_authority.m4c_validate_open(r);
 PERFORM pg_advisory_xact_lock(110013,1);PERFORM 1 FROM timeline_authority.state WHERE singleton FOR UPDATE;
 s:=timeline_authority.m4b_checked_state();
 SELECT * INTO i FROM timeline_authority.coordination_intents WHERE intent_id=(r->>'intentId')::uuid FOR UPDATE;
 IF NOT FOUND OR i.request<>r OR i.actor<>session_user OR s.timeline_id<>i.timeline_id OR s.generation<>i.generation
  OR s.application_storage_identity<>r->>'appStorageIdentity' OR s.application_database_instance_id::text<>r->>'appDatabaseInstanceId'
  OR NOT EXISTS(SELECT 1 FROM timeline_authority.resume_adoptions a WHERE a.intent_id=i.intent_id AND a.request=r) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 event:=timeline_authority.m4b_sub_event(i.intent_id,4);
 IF i.phase='COMPLETE' AND s.mode='OPEN' AND s.last_event=event AND s.revision=i.begin_revision+1 THEN RETURN timeline_authority.m4b_intent_result(i); END IF;
 IF i.phase<>'VERIFIED' OR i.next_step<>4 OR s.mode<>'CLOSED' OR s.revision<>i.begin_revision
  OR s.last_event<>timeline_authority.m4b_sub_event(i.intent_id,1) OR s.pending_intent_count<>1 THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_REQUIRED'; END IF;
 IF NOT timeline_authority.m4c_no_external_effects() THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='EFFECTS_RECONCILIATION_REQUIRED'; END IF;
 INSERT INTO timeline_authority.coordination_steps(intent_id,step_no,event_id,phase,authority_revision,evidence,evidence_sha256,actor)
  VALUES(i.intent_id,4,event,'COMPLETE',i.begin_revision+1,timeline_authority.m4c_open_evidence(r),
   encode(sha256(convert_to(timeline_authority.m4c_open_evidence(r)::text,'UTF8')),'hex'),session_user);
 UPDATE timeline_authority.coordination_intents SET phase='COMPLETE',next_step=5,completed_at=clock_timestamp() WHERE intent_id=i.intent_id RETURNING * INTO i;
 UPDATE timeline_authority.state SET mode='OPEN',revision=revision+1,updated_at=clock_timestamp(),last_event=event WHERE singleton;
 SELECT to_jsonb(v) INTO result FROM timeline_authority.state v WHERE singleton;
 INSERT INTO timeline_authority.audit(event_id,environment,revision,actor,request,result) VALUES(event,s.environment,s.revision+1,session_user,r,result);
 RETURN timeline_authority.m4b_intent_result(i);
END $$;
CREATE FUNCTION timeline_authority.m4c_open_gate_valid() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN s.mode<>'OPEN' THEN true ELSE timeline_authority.m4c_no_external_effects() AND EXISTS(
  SELECT 1 FROM timeline_authority.coordination_intents i JOIN timeline_authority.resume_adoptions a ON a.intent_id=i.intent_id
  WHERE i.phase='COMPLETE' AND i.request->>'kind'='OPEN' AND i.timeline_id=s.timeline_id AND i.generation=s.generation
    AND s.last_event=timeline_authority.m4b_sub_event(i.intent_id,4) AND s.revision=i.begin_revision+1
    AND a.request=i.request AND a.request_sha256=i.request_sha256) END
 FROM timeline_authority.state s WHERE singleton
$$;
REVOKE ALL ON timeline_authority.resume_schema_migrations,timeline_authority.resume_adoptions FROM PUBLIC;
REVOKE ALL ON FUNCTION timeline_authority.m4c_validate_open(jsonb),timeline_authority.m4c_effects_plan(),
 timeline_authority.m4c_no_external_effects(),timeline_authority.m4c_open_evidence(jsonb),timeline_authority.begin_resume(jsonb),
 timeline_authority.record_resume_step(jsonb,integer,jsonb),timeline_authority.complete_resume(jsonb),timeline_authority.m4c_open_gate_valid() FROM PUBLIC;
GRANT SELECT ON timeline_authority.resume_schema_migrations TO timeline_reader,timeline_operator;
GRANT SELECT ON timeline_authority.resume_adoptions TO timeline_operator;
GRANT EXECUTE ON FUNCTION timeline_authority.m4c_effects_plan(),timeline_authority.m4c_open_gate_valid() TO timeline_reader,timeline_operator;
GRANT EXECUTE ON FUNCTION timeline_authority.begin_resume(jsonb),timeline_authority.record_resume_step(jsonb,integer,jsonb),timeline_authority.complete_resume(jsonb) TO timeline_operator;
CREATE FUNCTION timeline_authority.m4c_admission() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',i.intent_id,'appEventId',i.request->>'appEventId','requestSha256',i.request_sha256,
  'controlVersion',((i.request->>'expectedControlVersion')::bigint+1)::text)
 FROM timeline_authority.state s JOIN timeline_authority.coordination_intents i ON s.last_event=timeline_authority.m4b_sub_event(i.intent_id,4)
 WHERE s.singleton AND s.mode='OPEN' AND timeline_authority.m4c_open_gate_valid() AND i.phase='COMPLETE' AND i.request->>'kind'='OPEN'
$$;
REVOKE ALL ON FUNCTION timeline_authority.m4c_admission() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.m4c_admission() TO timeline_reader,timeline_operator;
RESET ROLE;
REVOKE CREATE ON SCHEMA timeline_authority FROM timeline_coordination_owner;
