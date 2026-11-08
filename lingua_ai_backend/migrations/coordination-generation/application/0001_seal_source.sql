CREATE FUNCTION lc_meta.m4e_validate_seal(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text; b jsonb;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>21 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 b:=r;
 FOREACH k IN ARRAY ARRAY['sourceTimelineId','sourceGeneration','sourceLastEventId','sourceLastIntentId','sourceState','sourceAuthorityFloor','sourceSchemaSha256','checkpointId','inventorySha256'] LOOP
  IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
  b:=b-k;
 END LOOP;
 PERFORM lc_meta.m4b_validate_plan(b||'{"kind":"CLOSE"}'::jsonb);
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
REVOKE ALL ON FUNCTION lc_meta.m4e_validate_seal(jsonb) FROM PUBLIC;
CREATE TABLE lc_meta.generation_migrations(migration_id text PRIMARY KEY,file_sha256 lc_app.sha256 NOT NULL,manifest_sha256 lc_app.sha256 NOT NULL,predecessor_sha256 lc_app.sha256 NOT NULL,actor text NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE lc_app.source_seals(intent_id uuid PRIMARY KEY,request jsonb NOT NULL,request_sha256 lc_app.sha256 NOT NULL,app_event_id lc_app.timeline_uuid NOT NULL REFERENCES lc_app.application_timeline_events(event_id),actor text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TRIGGER immutable_generation_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON lc_meta.generation_migrations FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE TRIGGER immutable_source_seals BEFORE UPDATE OR DELETE OR TRUNCATE ON lc_app.source_seals FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
-- SEAL reuses the existing 'close' event action and explicitly retains source A.
CREATE FUNCTION lc_app.m4e_source() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE; b lc_app.coordination_binding%ROWTYPE; i lc_meta.database_identity%ROWTYPE;
BEGIN
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global';
 SELECT * INTO b FROM lc_app.coordination_binding WHERE singleton;
 SELECT * INTO i FROM lc_meta.database_identity WHERE singleton;
 IF c.singleton IS NULL OR b.singleton IS NULL OR i.singleton IS NULL OR NOT lc_meta.m4b_control_valid(c) OR b.data_timeline_id<>c.data_timeline_id THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 RETURN jsonb_build_object('sourceTimelineId',c.data_timeline_id,'sourceGeneration',b.authority_generation::text,'sourceLastEventId',c.last_event_id,'sourceLastIntentId',c.last_intent_id,
  'sourceState',c.write_state,'sourceAuthorityFloor',c.authority_revision_floor::text,'expectedControlVersion',c.control_version::text,
  'appStorageIdentity',i.storage_identity,'appDatabaseInstanceId',i.database_instance_id,'inventorySha256',lc_meta.m4c_inventory(),'sourceSchemaSha256',(SELECT manifest_sha256 FROM lc_meta.generation_migrations));
END $$;
CREATE FUNCTION lc_meta.m4e_seal_evidence(r jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',r->>'intentId','requestSha256',encode(sha256(convert_to(r::text,'UTF8')),'hex'),'appEventId',r->>'appEventId',
 'controlVersion',((r->>'expectedControlVersion')::bigint+CASE WHEN r->>'sourceState'='OPEN' THEN 1 ELSE 0 END)::text,
 'sourceTimelineId',r->>'sourceTimelineId','sourceGeneration',r->>'sourceGeneration','targetTimelineId',r->>'dataTimelineId','targetGeneration',r->>'generation',
 'authorityRevision',((r->>'expectedRevision')::bigint+1)::text,'appAuthorityFloor',CASE WHEN r->>'sourceState'='OPEN' THEN ((r->>'expectedRevision')::bigint+1)::text ELSE r->>'sourceAuthorityFloor' END,
 'storageIdentity',r->>'appStorageIdentity','databaseInstanceId',r->>'appDatabaseInstanceId','writeState','CLOSED','inventorySha256',r->>'inventorySha256')
$$;
CREATE FUNCTION lc_app.m4e_apply_seal(r jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE; expected jsonb; existing lc_app.source_seals%ROWTYPE;
BEGIN
 PERFORM lc_meta.m4e_validate_seal(r);
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE;
 IF NOT FOUND OR NOT lc_meta.m4b_control_valid(c) OR NOT lc_meta.m4b_plan_binding(r||jsonb_build_object('dataTimelineId',r->>'sourceTimelineId','generation',r->>'sourceGeneration'))
  OR (SELECT manifest_sha256 FROM lc_meta.generation_migrations) IS DISTINCT FROM r->>'sourceSchemaSha256' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 expected:=lc_meta.m4e_seal_evidence(r);
 SELECT * INTO existing FROM lc_app.source_seals WHERE intent_id=(r->>'intentId')::uuid;
 IF FOUND THEN
  IF existing.request=r AND c.write_state='CLOSED' AND c.data_timeline_id::text=r->>'sourceTimelineId' AND c.last_event_id::text=r->>'appEventId'
   AND c.control_version::text=expected->>'controlVersion' AND c.authority_revision_floor::text=expected->>'appAuthorityFloor' THEN RETURN expected; END IF;
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 IF c.data_timeline_id::text<>r->>'sourceTimelineId' OR c.write_state<>r->>'sourceState' OR c.control_version<>(r->>'expectedControlVersion')::bigint
  OR c.last_event_id::text<>r->>'sourceLastEventId' OR c.last_intent_id::text<>r->>'sourceLastIntentId' OR c.authority_revision_floor<>(r->>'sourceAuthorityFloor')::bigint
  OR lc_meta.m4c_inventory()<>r->>'inventorySha256' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 IF c.write_state='OPEN' THEN
  INSERT INTO lc_app.application_timeline_events(event_id,request,action,target_timeline_id,previous_timeline_id,result_version,result_state,recorded_at,intent_id,authority_revision)
   VALUES((r->>'appEventId')::uuid,jsonb_build_object('eventId',r->>'appEventId','action','close','targetTimelineId',r->>'sourceTimelineId','seal',r),'close',c.data_timeline_id,c.data_timeline_id,c.control_version+1,'CLOSED',clock_timestamp(),(r->>'intentId')::uuid,(r->>'expectedRevision')::bigint+1);
  UPDATE lc_app.application_timeline_control SET write_state='CLOSED',control_version=control_version+1,last_event_id=(r->>'appEventId')::uuid,last_intent_id=(r->>'intentId')::uuid,authority_revision_floor=(r->>'expectedRevision')::bigint+1,updated_at=clock_timestamp() WHERE singleton='global';
 END IF;
 INSERT INTO lc_app.source_seals(intent_id,request,request_sha256,app_event_id,actor) VALUES((r->>'intentId')::uuid,r,encode(sha256(convert_to(r::text,'UTF8')),'hex'),(r->>'appEventId')::uuid,session_user);
 RETURN expected;
END $$;
CREATE FUNCTION lc_app.m4e_observe_seal(r jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE; e jsonb;
BEGIN
 PERFORM lc_meta.m4e_validate_seal(r);e:=lc_meta.m4e_seal_evidence(r);
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global';
 IF NOT FOUND OR NOT lc_meta.m4b_control_valid(c) OR NOT lc_meta.m4b_plan_binding(r||jsonb_build_object('dataTimelineId',r->>'sourceTimelineId','generation',r->>'sourceGeneration'))
  OR c.write_state<>'CLOSED' OR c.data_timeline_id::text<>r->>'sourceTimelineId' OR c.last_event_id::text<>r->>'appEventId'
  OR c.control_version::text<>e->>'controlVersion' OR c.authority_revision_floor::text<>e->>'appAuthorityFloor'
  OR NOT EXISTS(SELECT 1 FROM lc_app.source_seals s WHERE s.intent_id=(r->>'intentId')::uuid AND s.request=r AND s.request_sha256=encode(sha256(convert_to(r::text,'UTF8')),'hex'))
  OR (SELECT manifest_sha256 FROM lc_meta.generation_migrations) IS DISTINCT FROM r->>'sourceSchemaSha256' OR lc_meta.m4c_inventory()<>r->>'inventorySha256' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 RETURN e;
END $$;
REVOKE ALL ON FUNCTION lc_app.m4e_source(),lc_meta.m4e_seal_evidence(jsonb),lc_app.m4e_apply_seal(jsonb),lc_app.m4e_observe_seal(jsonb) FROM PUBLIC;
GRANT SELECT ON lc_meta.generation_migrations TO lc_app_operator,lc_app_runtime,lc_app_probe;
GRANT SELECT ON lc_app.source_seals TO lc_app_operator;
GRANT EXECUTE ON FUNCTION lc_app.m4e_source(),lc_app.m4e_apply_seal(jsonb),lc_app.m4e_observe_seal(jsonb) TO lc_app_operator;
