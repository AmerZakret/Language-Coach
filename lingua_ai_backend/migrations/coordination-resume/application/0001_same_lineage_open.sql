-- M4-C inactive successor. No conversion, timeline issuance or binding rewrite.
CREATE TABLE lc_meta.resume_migrations (
 migration_id text PRIMARY KEY,file_sha256 lc_app.sha256 NOT NULL,manifest_sha256 lc_app.sha256 NOT NULL,
 predecessor_sha256 lc_app.sha256 NOT NULL,applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),actor text NOT NULL
);
CREATE TABLE lc_app.resume_adoptions (
 intent_id uuid PRIMARY KEY,request jsonb NOT NULL,request_sha256 lc_app.sha256 NOT NULL,
 source_close_intent_id uuid NOT NULL,inventory_sha256 lc_app.sha256 NOT NULL,
 schema_sha256 lc_app.sha256 NOT NULL,actor text NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_resume_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON lc_meta.resume_migrations
 FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE TRIGGER immutable_resume_adoptions BEFORE UPDATE OR DELETE OR TRUNCATE ON lc_app.resume_adoptions
 FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE FUNCTION lc_meta.m4c_validate_open(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text; base jsonb;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>18 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId','inventorySha256','applicationSchemaSha256','authoritySchemaSha256','profile'] LOOP
  IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 base:=(r-'sourceCloseIntentId'-'sourceCloseAppEventId'-'inventorySha256'-'applicationSchemaSha256'-'authoritySchemaSha256'-'profile')||'{"kind":"CLOSE"}'::jsonb;
 PERFORM lc_meta.m4b_validate_plan(base);
 IF r->'kind' IS DISTINCT FROM '"OPEN"'::jsonb OR r->>'profile'<>'same-lineage-no-effects-v1' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId'] LOOP
  IF (r->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['inventorySha256','applicationSchemaSha256','authoritySchemaSha256'] LOOP
  IF (r->>k)!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
END $$;
CREATE FUNCTION lc_meta.m4c_inventory() RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE name text; n bigint; bytes bigint; total bigint:=0; total_bytes bigint:=0; rows jsonb; payload jsonb:='{}';
BEGIN
 IF EXISTS(SELECT 1 FROM lc_app.community_posts WHERE image_url IS NOT NULL) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='EFFECTS_RECONCILIATION_REQUIRED'; END IF;
 FOREACH name IN ARRAY ARRAY['users','lessons','progresses','progress_resets','flashcards','flashcard_operations',
   'community_posts','community_likes','mutation_receipts','chat_messages','chat_barriers','progress_audit_repairs'] LOOP
  -- Fixed internal identifiers only, never caller-selected table/query text.
  EXECUTE format('SELECT count(*),coalesce(sum(octet_length(to_jsonb(t)::text)),0) FROM lc_app.%I t',name) INTO n,bytes;
  total:=total+n;total_bytes:=total_bytes+bytes;
  IF total>10000 OR total_bytes>4194304 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_REQUIRED'; END IF;
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C"),''[]''::jsonb) FROM lc_app.%I t',name) INTO rows;
  payload:=payload||jsonb_build_object(name,rows);
 END LOOP;
 RETURN encode(sha256(convert_to(payload::text,'UTF8')),'hex');
END $$;
CREATE FUNCTION lc_app.m4c_closed_inventory(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE evidence jsonb; digest text;
BEGIN
 evidence:=lc_app.m4b_observe_close(r);digest:=lc_meta.m4c_inventory();
 RETURN evidence||jsonb_build_object('inventorySha256',digest,'applicationSchemaSha256',
  (SELECT manifest_sha256 FROM lc_meta.resume_migrations));
END $$;
CREATE FUNCTION lc_meta.m4c_open_evidence(r jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',r->>'intentId','appEventId',r->>'appEventId',
 'requestSha256',encode(sha256(convert_to(r::text,'UTF8')),'hex'),'controlVersion',((r->>'expectedControlVersion')::bigint+1)::text,
 'dataTimelineId',r->>'dataTimelineId','authorityRevision',((r->>'expectedRevision')::bigint+1)::text,
 'authorityGeneration',r->>'generation','storageIdentity',r->>'appStorageIdentity','databaseInstanceId',r->>'appDatabaseInstanceId',
 'writeState','OPEN','inventorySha256',r->>'inventorySha256','applicationSchemaSha256',r->>'applicationSchemaSha256')
$$;
CREATE FUNCTION lc_app.m4c_apply_open(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE; e lc_app.application_timeline_events%ROWTYPE; request_value jsonb;
BEGIN
 PERFORM lc_meta.m4c_validate_open(r);
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE;
 IF NOT FOUND OR NOT lc_meta.m4b_control_valid(c) OR NOT lc_meta.m4b_plan_binding(r)
  OR c.data_timeline_id::text<>r->>'dataTimelineId' OR c.authority_revision_floor>(r->>'expectedRevision')::bigint+1
  OR (SELECT manifest_sha256 FROM lc_meta.resume_migrations) IS DISTINCT FROM r->>'applicationSchemaSha256' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 request_value:=jsonb_build_object('eventId',r->>'appEventId','action','open','targetTimelineId',r->>'dataTimelineId','coordination',r);
 SELECT * INTO e FROM lc_app.application_timeline_events WHERE event_id=(r->>'appEventId')::uuid;
 IF FOUND THEN
  IF e.request=request_value AND c.last_event_id=e.event_id AND c.last_intent_id=(r->>'intentId')::uuid
    AND c.write_state='OPEN' AND c.control_version=(r->>'expectedControlVersion')::bigint+1
    AND c.authority_revision_floor=(r->>'expectedRevision')::bigint+1 AND EXISTS(
      SELECT 1 FROM lc_app.resume_adoptions a WHERE a.intent_id=(r->>'intentId')::uuid AND a.request=r) THEN
    RETURN lc_meta.m4c_open_evidence(r); END IF;
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 IF c.write_state<>'CLOSED' OR c.control_version<>(r->>'expectedControlVersion')::bigint
  OR c.last_intent_id::text<>r->>'sourceCloseIntentId' OR c.last_event_id::text<>r->>'sourceCloseAppEventId'
  OR lc_meta.m4c_inventory()<>r->>'inventorySha256' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 INSERT INTO lc_app.resume_adoptions(intent_id,request,request_sha256,source_close_intent_id,inventory_sha256,schema_sha256,actor)
  VALUES((r->>'intentId')::uuid,r,encode(sha256(convert_to(r::text,'UTF8')),'hex'),(r->>'sourceCloseIntentId')::uuid,
   r->>'inventorySha256',r->>'applicationSchemaSha256',session_user);
 INSERT INTO lc_app.application_timeline_events(event_id,request,action,target_timeline_id,previous_timeline_id,result_version,result_state,recorded_at,intent_id,authority_revision)
  VALUES((r->>'appEventId')::uuid,request_value,'open',c.data_timeline_id,c.data_timeline_id,c.control_version+1,'OPEN',clock_timestamp(),
   (r->>'intentId')::uuid,(r->>'expectedRevision')::bigint+1);
 UPDATE lc_app.application_timeline_control SET write_state='OPEN',control_version=control_version+1,
  last_event_id=(r->>'appEventId')::uuid,last_intent_id=(r->>'intentId')::uuid,
  authority_revision_floor=(r->>'expectedRevision')::bigint+1,updated_at=clock_timestamp() WHERE singleton='global';
 RETURN lc_meta.m4c_open_evidence(r);
END $$;
CREATE FUNCTION lc_app.m4c_observe_open(r jsonb, verify_inventory boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE;
BEGIN
 PERFORM lc_meta.m4c_validate_open(r);
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global';
 IF NOT FOUND OR NOT lc_meta.m4b_control_valid(c) OR NOT lc_meta.m4b_plan_binding(r)
  OR c.write_state<>'OPEN' OR c.last_event_id::text<>r->>'appEventId' OR c.last_intent_id::text<>r->>'intentId'
  OR c.control_version<>(r->>'expectedControlVersion')::bigint+1 OR c.authority_revision_floor<>(r->>'expectedRevision')::bigint+1
  OR (SELECT manifest_sha256 FROM lc_meta.resume_migrations) IS DISTINCT FROM r->>'applicationSchemaSha256'
  OR NOT EXISTS(SELECT 1 FROM lc_app.application_timeline_events e WHERE e.event_id=c.last_event_id AND
    e.request=jsonb_build_object('eventId',r->>'appEventId','action','open','targetTimelineId',r->>'dataTimelineId','coordination',r))
  OR NOT EXISTS(SELECT 1 FROM lc_app.resume_adoptions a WHERE a.intent_id=(r->>'intentId')::uuid AND a.request=r) THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 IF verify_inventory IS NULL OR (verify_inventory AND lc_meta.m4c_inventory()<>r->>'inventorySha256') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 RETURN lc_meta.m4c_open_evidence(r);
END $$;
REVOKE ALL ON FUNCTION lc_meta.m4c_validate_open(jsonb),lc_meta.m4c_inventory(),lc_meta.m4c_open_evidence(jsonb),
 lc_app.m4c_closed_inventory(jsonb),lc_app.m4c_apply_open(jsonb),lc_app.m4c_observe_open(jsonb,boolean) FROM PUBLIC;
GRANT SELECT ON lc_meta.resume_migrations TO lc_app_runtime,lc_app_probe,lc_app_operator;
GRANT SELECT ON lc_app.resume_adoptions TO lc_app_operator;
GRANT EXECUTE ON FUNCTION lc_app.m4c_closed_inventory(jsonb),lc_app.m4c_apply_open(jsonb),lc_app.m4c_observe_open(jsonb,boolean) TO lc_app_operator;
CREATE FUNCTION lc_app.m4c_touch_fence(m jsonb, authority_environment text, authority_storage text, adoption jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE;
BEGIN
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE;
 IF NOT FOUND OR adoption IS NULL OR jsonb_typeof(adoption)<>'object' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(adoption))<>4 OR
  NOT EXISTS(SELECT 1 FROM lc_app.resume_adoptions a WHERE a.intent_id=c.last_intent_id
    AND a.request_sha256=adoption->>'requestSha256' AND a.request_sha256=encode(sha256(convert_to(a.request::text,'UTF8')),'hex')
    AND a.intent_id::text=adoption->>'intentId' AND a.request->>'appEventId'=adoption->>'appEventId'
    AND a.request->>'appEventId'=c.last_event_id::text AND (a.request->>'expectedControlVersion')::bigint+1=c.control_version
    AND c.control_version::text=adoption->>'controlVersion' AND a.inventory_sha256=a.request->>'inventorySha256'
    AND a.schema_sha256=a.request->>'applicationSchemaSha256' AND a.source_close_intent_id::text=a.request->>'sourceCloseIntentId') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INCONSISTENT_EVIDENCE'; END IF;
 PERFORM lc_app.m4b_touch_fence(m,authority_environment,authority_storage);
END $$;
REVOKE ALL ON FUNCTION lc_app.m4c_touch_fence(jsonb,text,text,jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION lc_app.m4b_touch_fence(jsonb,text,text) FROM lc_app_runtime;
GRANT EXECUTE ON FUNCTION lc_app.m4c_touch_fence(jsonb,text,text,jsonb) TO lc_app_runtime;
