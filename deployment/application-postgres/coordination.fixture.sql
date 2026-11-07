-- M4-A EXPERIMENTAL FIXTURE ONLY. NOT in the migration manifest, bootstrap or
-- deployment artifacts. Install only in a generated disposable test database.
-- This changes the catalog seal: the existing FoundationTx manager MUST refuse
-- this catalog. No authority capability or production WriteTx is issued here.
SET ROLE lc_app_owner;

CREATE FUNCTION lc_app.m4a_validate_metadata(m jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text;
BEGIN
  IF m IS NULL OR jsonb_typeof(m)<>'object' THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='INVALID_FENCE_METADATA';
  END IF;
  IF (SELECT array_agg(key ORDER BY key COLLATE "C") FROM jsonb_object_keys(m) key) IS DISTINCT FROM
    ARRAY['authorityGeneration','authorityRevision','controlVersion','dataTimelineId','databaseInstanceId','storageIdentity']::text[] THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='INVALID_FENCE_METADATA';
  END IF;
  FOREACH k IN ARRAY ARRAY['authorityGeneration','authorityRevision','controlVersion'] LOOP
    IF jsonb_typeof(m->k)<>'string' OR (m->>k)!~'^(0|[1-9][0-9]{0,15})$' THEN
      RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='INVALID_FENCE_METADATA';
    END IF;
    IF (m->>k)::bigint>9007199254740990 OR (k<>'controlVersion' AND (m->>k)::bigint=0) THEN
      RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='INVALID_FENCE_METADATA';
    END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['dataTimelineId','databaseInstanceId'] LOOP
    IF jsonb_typeof(m->k)<>'string' OR (m->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='INVALID_FENCE_METADATA';
    END IF;
  END LOOP;
  IF jsonb_typeof(m->'storageIdentity')<>'string' OR (m->>'storageIdentity')!~'^[a-z][a-z0-9._-]{0,95}$' THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='INVALID_FENCE_METADATA';
  END IF;
END $$;
REVOKE ALL ON FUNCTION lc_app.m4a_validate_metadata(jsonb) FROM PUBLIC;

CREATE FUNCTION lc_app.m4a_touch_fence(m jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE; n bigint;
BEGIN
  PERFORM lc_app.m4a_validate_metadata(m);
  -- A0 is always first. READ COMMITTED rechecks the row after a lock wait.
  SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE;
  IF NOT FOUND OR c.write_state<>'OPEN' OR c.data_timeline_id::text<>m->>'dataTimelineId'
    OR c.control_version<>(m->>'controlVersion')::bigint
    OR c.authority_revision_floor>(m->>'authorityRevision')::bigint
    OR c.last_intent_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM lc_app.application_timeline_events e WHERE e.event_id=c.last_event_id
      AND e.target_timeline_id=c.data_timeline_id AND e.result_state=c.write_state
      AND e.result_version=c.control_version AND e.intent_id=c.last_intent_id
      AND e.authority_revision=c.authority_revision_floor)
    OR NOT EXISTS (SELECT 1 FROM lc_meta.database_identity WHERE singleton
      AND storage_identity=m->>'storageIdentity' AND database_instance_id::text=m->>'databaseInstanceId') THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='STALE_OR_CLOSED_FENCE';
  END IF;
  -- Generation and revision here are UNTRUSTED observations. This function
  -- checks app-local state only; fresh independent authority checks are absent.
  UPDATE lc_app.application_timeline_control SET fence_version=fence_version+1
    WHERE singleton='global' AND fence_version<9007199254740990 RETURNING fence_version INTO n;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='FENCE_EXHAUSTED';
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION lc_app.m4a_touch_fence(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lc_app.m4a_touch_fence(jsonb) TO lc_app_runtime;

-- CLOSE only. No INITIALIZE/OPEN/INSTALL/IMPORT or authority transition exists.
-- event+control commit together; a failed event insert aborts the whole step.
CREATE FUNCTION lc_app.m4a_close(m jsonb, event uuid, intent uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c lc_app.application_timeline_control%ROWTYPE;
  e lc_app.application_timeline_events%ROWTYPE; request_value jsonb;
BEGIN
  PERFORM lc_app.m4a_validate_metadata(m);
  IF event IS NULL OR intent IS NULL OR event::text!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    OR intent::text!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='INVALID_CONTROL_METADATA';
  END IF;
  SELECT * INTO c FROM lc_app.application_timeline_control WHERE singleton='global' FOR UPDATE;
  IF NOT FOUND OR c.data_timeline_id::text<>m->>'dataTimelineId'
    OR c.authority_revision_floor>(m->>'authorityRevision')::bigint
    OR c.last_intent_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM lc_app.application_timeline_events previous WHERE previous.event_id=c.last_event_id
      AND previous.target_timeline_id=c.data_timeline_id AND previous.result_state=c.write_state
      AND previous.result_version=c.control_version AND previous.intent_id=c.last_intent_id
      AND previous.authority_revision=c.authority_revision_floor)
    OR NOT EXISTS (SELECT 1 FROM lc_meta.database_identity WHERE singleton
      AND storage_identity=m->>'storageIdentity' AND database_instance_id::text=m->>'databaseInstanceId') THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='STALE_CONTROL';
  END IF;
  request_value=jsonb_build_object('eventId',event,'action','close','targetTimelineId',m->>'dataTimelineId','metadata',m,'intentId',intent);
  SELECT * INTO e FROM lc_app.application_timeline_events WHERE event_id=event;
  IF FOUND THEN
    IF e.request=request_value AND e.intent_id=intent AND e.authority_revision=(m->>'authorityRevision')::bigint
      AND c.last_event_id=event AND c.last_intent_id=intent AND c.write_state='CLOSED'
      AND e.result_version=c.control_version AND e.result_state=c.write_state THEN
      RETURN c.control_version;
    END IF;
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='CONTROL_REPLAY_CONFLICT';
  END IF;
  IF c.write_state<>'OPEN' OR c.control_version<>(m->>'controlVersion')::bigint OR c.control_version>=9007199254740990 THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='STALE_CONTROL';
  END IF;
  INSERT INTO lc_app.application_timeline_events(event_id,request,action,target_timeline_id,previous_timeline_id,
    result_version,result_state,recorded_at,intent_id,authority_revision)
    VALUES(event,request_value,'close',c.data_timeline_id,c.data_timeline_id,c.control_version+1,'CLOSED',clock_timestamp(),intent,(m->>'authorityRevision')::bigint);
  UPDATE lc_app.application_timeline_control SET write_state='CLOSED',control_version=control_version+1,
    updated_at=clock_timestamp(),last_event_id=event,last_intent_id=intent,
    authority_revision_floor=(m->>'authorityRevision')::bigint WHERE singleton='global';
  RETURN c.control_version+1;
END $$;
REVOKE ALL ON FUNCTION lc_app.m4a_close(jsonb,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lc_app.m4a_close(jsonb,uuid,uuid) TO lc_app_operator;
RESET ROLE;
