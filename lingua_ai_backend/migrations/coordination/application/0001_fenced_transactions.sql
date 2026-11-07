-- Inactive M4-B extension. Original six migration bytes/seals remain unchanged.
CREATE TABLE lc_meta.coordination_migrations (
  migration_id text PRIMARY KEY,file_sha256 lc_app.sha256 NOT NULL,manifest_sha256 lc_app.sha256 NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),actor text NOT NULL
);
CREATE TABLE lc_app.coordination_binding (
  singleton boolean PRIMARY KEY CHECK(singleton),authority_environment text NOT NULL,
  authority_storage_identity text NOT NULL,data_timeline_id lc_app.timeline_uuid NOT NULL,
  authority_generation lc_app.control_counter NOT NULL CHECK(authority_generation>0)
);
CREATE TRIGGER immutable_coordination_migrations BEFORE UPDATE OR DELETE OR TRUNCATE ON lc_meta.coordination_migrations
 FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE TRIGGER immutable_coordination_binding BEFORE UPDATE OR DELETE OR TRUNCATE ON lc_app.coordination_binding
 FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE FUNCTION lc_meta.m4b_validate_plan(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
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
   OR (r->>'authorityStorageIdentity')!~'^[a-z][a-z0-9._-]{0,95}$' OR (r->>'appStorageIdentity')!~'^[a-z][a-z0-9._-]{0,95}$'
   OR (r->>'expectedRevision')::bigint>9007199254740988 OR (r->>'expectedControlVersion')::bigint>=9007199254740990 THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
END $$;
CREATE FUNCTION lc_meta.m4b_expected_evidence(r jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('intentId',r->>'intentId','appEventId',r->>'appEventId',
   'requestSha256',encode(sha256(convert_to(r::text,'UTF8')),'hex'),'controlVersion',((r->>'expectedControlVersion')::bigint+1)::text,
   'dataTimelineId',r->>'dataTimelineId','authorityRevision',((r->>'expectedRevision')::bigint+1)::text,
   'authorityGeneration',r->>'generation','storageIdentity',r->>'appStorageIdentity',
   'databaseInstanceId',r->>'appDatabaseInstanceId','writeState','CLOSED')
$$;
CREATE FUNCTION lc_meta.m4b_control_valid(c lc_app.application_timeline_control) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT c.singleton='global' AND c.last_intent_id IS NOT NULL AND EXISTS(
   SELECT 1 FROM lc_app.application_timeline_events e WHERE e.event_id=c.last_event_id
   AND e.target_timeline_id=c.data_timeline_id AND e.result_state=c.write_state AND e.result_version=c.control_version
   AND e.intent_id=c.last_intent_id AND e.authority_revision=c.authority_revision_floor)
$$;
CREATE FUNCTION lc_meta.m4b_plan_binding(r jsonb) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM lc_app.coordination_binding b JOIN lc_meta.database_identity d ON d.singleton
   WHERE b.singleton AND b.authority_environment=r->>'environment' AND b.authority_storage_identity=r->>'authorityStorageIdentity'
   AND b.data_timeline_id::text=r->>'dataTimelineId' AND b.authority_generation=(r->>'generation')::bigint
   AND d.storage_identity=r->>'appStorageIdentity' AND d.database_instance_id::text=r->>'appDatabaseInstanceId')
$$;
CREATE FUNCTION lc_app.m4b_touch_fence(m jsonb, authority_environment text, authority_storage_identity text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE; k text; result bigint;
BEGIN
 IF m IS NULL OR jsonb_typeof(m)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_FENCE_METADATA'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(m))<>6 OR EXISTS(SELECT 1 FROM jsonb_object_keys(m) AS p(key) WHERE p.key NOT IN
   ('dataTimelineId','authorityGeneration','authorityRevision','controlVersion','storageIdentity','databaseInstanceId')) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_FENCE_METADATA'; END IF;
 FOR k IN SELECT jsonb_object_keys(m) LOOP
   IF jsonb_typeof(m->k)<>'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_FENCE_METADATA'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['authorityGeneration','authorityRevision','controlVersion'] LOOP
   IF (m->>k)!~'^(0|[1-9][0-9]{0,15})$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_FENCE_METADATA'; END IF;
   IF (m->>k)::bigint>9007199254740990 OR (k<>'controlVersion' AND (m->>k)::bigint=0) THEN
     RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_FENCE_METADATA'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['dataTimelineId','databaseInstanceId'] LOOP
   IF (m->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
     RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_FENCE_METADATA'; END IF;
 END LOOP;
 IF (m->>'storageIdentity')!~'^[a-z][a-z0-9._-]{0,95}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_FENCE_METADATA'; END IF;
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE;
 IF NOT FOUND OR NOT lc_meta.m4b_control_valid(c) OR c.write_state<>'OPEN' OR c.data_timeline_id::text<>m->>'dataTimelineId'
   OR c.control_version<>(m->>'controlVersion')::bigint OR c.authority_revision_floor>(m->>'authorityRevision')::bigint
   OR NOT EXISTS(SELECT 1 FROM lc_app.coordination_binding b JOIN lc_meta.database_identity d ON d.singleton WHERE b.singleton
     AND b.data_timeline_id=c.data_timeline_id AND b.authority_generation=(m->>'authorityGeneration')::bigint
     AND b.authority_environment=m4b_touch_fence.authority_environment AND b.authority_storage_identity=m4b_touch_fence.authority_storage_identity
     AND d.storage_identity=m->>'storageIdentity' AND d.database_instance_id::text=m->>'databaseInstanceId') THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='STALE_OR_CLOSED_FENCE'; END IF;
 UPDATE lc_app.application_timeline_control SET fence_version=fence_version+1 WHERE singleton='global'
   AND fence_version<9007199254740990 RETURNING fence_version INTO result;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='FENCE_EXHAUSTED'; END IF;
 RETURN result;
END $$;
CREATE FUNCTION lc_app.m4b_apply_close(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE; e lc_app.application_timeline_events%ROWTYPE; request_value jsonb;
BEGIN
 PERFORM lc_meta.m4b_validate_plan(r);
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE;
 IF NOT FOUND OR NOT lc_meta.m4b_plan_binding(r) OR NOT lc_meta.m4b_control_valid(c)
   OR c.data_timeline_id::text<>r->>'dataTimelineId' OR c.authority_revision_floor>(r->>'expectedRevision')::bigint+1 THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 request_value:=jsonb_build_object('eventId',r->>'appEventId','action','close','targetTimelineId',r->>'dataTimelineId','coordination',r);
 SELECT * INTO e FROM lc_app.application_timeline_events WHERE event_id=(r->>'appEventId')::uuid;
 IF FOUND THEN
   IF e.request=request_value AND c.last_event_id=e.event_id AND c.last_intent_id=(r->>'intentId')::uuid
     AND c.write_state='CLOSED' AND c.control_version=(r->>'expectedControlVersion')::bigint+1
     AND c.authority_revision_floor=(r->>'expectedRevision')::bigint+1 THEN
     RETURN lc_meta.m4b_expected_evidence(r); END IF;
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 IF c.write_state<>'OPEN' OR c.control_version<>(r->>'expectedControlVersion')::bigint THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='COORDINATION_CONFLICT'; END IF;
 INSERT INTO lc_app.application_timeline_events(event_id,request,action,target_timeline_id,previous_timeline_id,result_version,result_state,recorded_at,intent_id,authority_revision)
   VALUES((r->>'appEventId')::uuid,request_value,'close',c.data_timeline_id,c.data_timeline_id,c.control_version+1,'CLOSED',clock_timestamp(),
     (r->>'intentId')::uuid,(r->>'expectedRevision')::bigint+1);
 UPDATE lc_app.application_timeline_control SET write_state='CLOSED',control_version=control_version+1,
   last_event_id=(r->>'appEventId')::uuid,last_intent_id=(r->>'intentId')::uuid,
   authority_revision_floor=(r->>'expectedRevision')::bigint+1,updated_at=clock_timestamp() WHERE singleton='global';
 RETURN lc_meta.m4b_expected_evidence(r);
END $$;
CREATE FUNCTION lc_app.m4b_observe_close(r jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE;
BEGIN
 PERFORM lc_meta.m4b_validate_plan(r);
 SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global';
 IF NOT FOUND OR NOT lc_meta.m4b_plan_binding(r) OR NOT lc_meta.m4b_control_valid(c) OR c.write_state<>'CLOSED'
   OR c.data_timeline_id::text<>r->>'dataTimelineId' OR c.last_event_id::text<>r->>'appEventId' OR c.last_intent_id::text<>r->>'intentId'
   OR c.control_version<>(r->>'expectedControlVersion')::bigint+1 OR c.authority_revision_floor<>(r->>'expectedRevision')::bigint+1
   OR NOT EXISTS(SELECT 1 FROM lc_app.application_timeline_events e WHERE e.event_id=c.last_event_id AND
     e.request=jsonb_build_object('eventId',r->>'appEventId','action','close','targetTimelineId',r->>'dataTimelineId','coordination',r)) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_REQUIRED'; END IF;
 RETURN lc_meta.m4b_expected_evidence(r);
END $$;
REVOKE ALL ON FUNCTION lc_meta.m4b_validate_plan(jsonb),lc_meta.m4b_expected_evidence(jsonb),
 lc_meta.m4b_control_valid(lc_app.application_timeline_control),lc_meta.m4b_plan_binding(jsonb),
 lc_app.m4b_touch_fence(jsonb,text,text),lc_app.m4b_apply_close(jsonb),lc_app.m4b_observe_close(jsonb) FROM PUBLIC;
GRANT SELECT ON lc_meta.coordination_migrations TO lc_app_runtime,lc_app_probe,lc_app_operator;
GRANT SELECT ON lc_app.coordination_binding TO lc_app_runtime,lc_app_probe,lc_app_operator;
GRANT EXECUTE ON FUNCTION lc_app.m4b_touch_fence(jsonb,text,text) TO lc_app_runtime;
GRANT EXECUTE ON FUNCTION lc_app.m4b_apply_close(jsonb),lc_app.m4b_observe_close(jsonb) TO lc_app_operator;
