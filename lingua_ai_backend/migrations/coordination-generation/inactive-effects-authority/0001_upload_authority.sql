-- Explicit WP2 inactive upload authority; no delete/unlink or adoption grant.
-- Reopen retains only settled, observed effects and their immutable objects.
-- The live OPEN gate admits only current, append-only retaining upload evidence.
CREATE TABLE timeline_authority.wp2_effect_migrations (
 singleton boolean PRIMARY KEY CHECK(singleton),sql_sha256 text NOT NULL,manifest_sha256 text NOT NULL,predecessor_sha256 text NOT NULL
);
CREATE TRIGGER immutable_wp2_history BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.wp2_effect_migrations
 FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.immutable();
GRANT SELECT ON timeline_authority.wp2_effect_migrations TO timeline_reader,timeline_operator;
REVOKE ALL ON timeline_authority.wp2_effect_migrations FROM PUBLIC;

-- Preserve the original owner-connection admission, including H0 serialization.
ALTER FUNCTION timeline_authority.begin_file_effect(text,text,uuid,bigint,uuid,text) RENAME TO wp2_predecessor_begin_file_effect;
REVOKE ALL ON FUNCTION timeline_authority.wp2_predecessor_begin_file_effect(text,text,uuid,bigint,uuid,text) FROM PUBLIC,timeline_reader,timeline_operator;
CREATE FUNCTION timeline_authority.begin_file_effect(env text,storage text,timeline uuid,expected_generation bigint,id uuid,effect_kind text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF session_user<>'timeline_reader' OR effect_kind IS DISTINCT FROM 'upload-store' THEN RAISE EXCEPTION 'WP2_UPLOAD_ONLY' USING ERRCODE='42501'; END IF;
 PERFORM timeline_authority.wp2_predecessor_begin_file_effect(env,storage,timeline,expected_generation,id,effect_kind);
END $$;
REVOKE ALL ON FUNCTION timeline_authority.begin_file_effect(text,text,uuid,bigint,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.begin_file_effect(text,text,uuid,bigint,uuid,text),
 timeline_authority.object_begin(jsonb,uuid),timeline_authority.object_record(uuid,uuid,text,text,uuid,text) TO timeline_reader;
-- The generic object transition is narrowed to retaining states, too.
ALTER FUNCTION timeline_authority.object_record(uuid,uuid,text,text,uuid,text) RENAME TO wp2_predecessor_object_record;
REVOKE ALL ON FUNCTION timeline_authority.wp2_predecessor_object_record(uuid,uuid,text,text,uuid,text) FROM PUBLIC,timeline_reader,timeline_operator;
-- Preserve the renamed function parameter qualifier explicitly.
CREATE OR REPLACE FUNCTION timeline_authority.wp2_predecessor_object_record(id uuid, permit uuid, action text, version text DEFAULT NULL, operation uuid DEFAULT NULL, owner text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o timeline_authority.objects%ROWTYPE; s timeline_authority.state%ROWTYPE; next_status text;
BEGIN
  SELECT * INTO STRICT o FROM timeline_authority.objects WHERE objects.id=wp2_predecessor_object_record.id FOR UPDATE;
  SELECT * INTO STRICT s FROM timeline_authority.state;
  IF NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects e JOIN pg_stat_activity p ON p.pid=e.owner_pid AND p.backend_start=e.owner_start
      WHERE e.effect_id=permit AND e.status='ACTIVE' AND e.owner_pid=pg_backend_pid() AND e.timeline_id=o.verified_timeline AND e.generation=o.verified_generation) OR
     s.timeline_id<>o.verified_timeline OR s.generation<>o.verified_generation THEN RAISE EXCEPTION 'STALE_OBJECT_EFFECT'; END IF;
  IF action='STORED' AND o.status='PENDING' AND length(version) BETWEEN 1 AND 256 AND version ~ '^[A-Za-z0-9._~-]+$' AND version<>'null' THEN
    UPDATE timeline_authority.objects SET version_id=version WHERE objects.id=o.id; next_status:='STORED';
  ELSIF action='LINKED' AND o.status='STORED' THEN next_status:='LINKED';
  ELSIF action='DELETE_PENDING' AND s.mode='OPEN' AND owner=o.owner_hash AND operation IS NOT NULL AND o.status IN ('LINKED','STORED') THEN
    UPDATE timeline_authority.objects SET delete_operation=operation WHERE objects.id=o.id; next_status:='DELETE_PENDING';
  ELSIF action='DELETE_PENDING' AND s.mode='OPEN' AND owner=o.owner_hash AND operation IS NOT NULL AND o.status='DELETE_PENDING' AND
    NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects WHERE effect_id=o.delete_effect AND status='ACTIVE') THEN
    -- A failed Mongo transaction can leave a live reference and an earlier intent.
    -- A new owner-authorized transaction may reauthorize it, never an active dispatch.
    UPDATE timeline_authority.objects SET delete_operation=operation,delete_effect=NULL WHERE objects.id=o.id; next_status:='DELETE_PENDING';
  ELSIF action='DELETE_PENDING' AND o.status IN ('DELETE_PENDING','DELETED') AND operation=o.delete_operation AND owner=o.owner_hash THEN RETURN;
  ELSIF action='DELETED' AND o.status='DELETE_PENDING' AND o.delete_effect=permit THEN next_status:='DELETED';
  ELSIF action='DELETED' AND o.status='DELETED' AND o.delete_effect=permit THEN RETURN;
  ELSIF action='LINKED' AND o.status IN ('LINKED','DELETE_PENDING') THEN RETURN;
  ELSE RAISE EXCEPTION 'ILLEGAL_OBJECT_TRANSITION'; END IF;
  UPDATE timeline_authority.objects SET status=next_status WHERE objects.id=o.id;
  INSERT INTO timeline_authority.object_events(object_id,event,timeline_id,generation,actor,reference)
    VALUES(o.id,CASE WHEN action='DELETE_DISPATCHED' THEN action ELSE next_status END,s.timeline_id,s.generation,session_user,operation::text);
END $$;
CREATE FUNCTION timeline_authority.object_record(id uuid,permit uuid,action text,version text DEFAULT NULL,operation uuid DEFAULT NULL,owner text DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF session_user<>'timeline_reader' OR action NOT IN ('STORED','LINKED') OR operation IS NOT NULL OR owner IS NOT NULL THEN RAISE EXCEPTION 'WP2_RETAIN_ONLY' USING ERRCODE='42501'; END IF;
 PERFORM timeline_authority.wp2_predecessor_object_record(id,permit,action,version,operation,owner);
END $$;
REVOKE ALL ON FUNCTION timeline_authority.object_record(uuid,uuid,text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.object_record(uuid,uuid,text,text,uuid,text) TO timeline_reader;
-- No operator obtains an isolation, reconciliation or media adoption shortcut.

GRANT CREATE ON SCHEMA timeline_authority TO timeline_coordination_owner;
SET ROLE timeline_coordination_owner;
CREATE OR REPLACE FUNCTION timeline_authority.m4c_validate_open(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text; base jsonb;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>18 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId','inventorySha256','applicationSchemaSha256','authoritySchemaSha256','profile'] LOOP
  IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 base:=(r-'sourceCloseIntentId'-'sourceCloseAppEventId'-'inventorySha256'-'applicationSchemaSha256'-'authoritySchemaSha256'-'profile')||'{"kind":"CLOSE"}'::jsonb;
 PERFORM timeline_authority.m4b_validate_plan(base);
 IF r->'kind' IS DISTINCT FROM '"OPEN"'::jsonb OR r->>'profile'<>'same-lineage-wp2-uploads-v1' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId'] LOOP
  IF (r->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['inventorySha256','applicationSchemaSha256','authoritySchemaSha256'] LOOP
  IF (r->>k)!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION timeline_authority.m4c_no_external_effects() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM timeline_authority.objects)
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.object_events) AND NOT EXISTS(SELECT 1 FROM timeline_authority.object_reconciliations)
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects WHERE status='ACTIVE' OR kind<>'readiness-probe')
 AND (SELECT count(*) FROM timeline_authority.object_binding)=1
 AND EXISTS(SELECT 1 FROM timeline_authority.object_binding b JOIN timeline_authority.state s ON s.environment=b.environment)
$$;
RESET ROLE;

ALTER TABLE timeline_authority.file_effects DROP CONSTRAINT file_effects_kind_check;
ALTER TABLE timeline_authority.file_effects ADD CONSTRAINT file_effects_kind_check CHECK(kind IN ('upload-store','upload-remove','readiness-probe','model-inference'));
CREATE TABLE timeline_authority.wp2_inference_intents (
 effect_id uuid PRIMARY KEY REFERENCES timeline_authority.file_effects(effect_id),
 operation_id uuid NOT NULL UNIQUE,
 owner_hash text NOT NULL CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
 request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 model text NOT NULL CHECK(model IN ('gemini-3.1-flash-lite','faster-whisper-base@0c3dc4cad26687518c6d67003935c3839375afaf49351bb941d99d9de8236cc3'))
);
CREATE TRIGGER wp2_inference_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.wp2_inference_intents
 FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.immutable();
REVOKE ALL ON timeline_authority.wp2_inference_intents FROM PUBLIC;
GRANT SELECT ON timeline_authority.wp2_inference_intents TO timeline_reader,timeline_operator;
CREATE FUNCTION timeline_authority.begin_inference_effect(env text,storage text,timeline uuid,expected_generation bigint,id uuid,operation uuid,owner_hash text,request_hash text,model_id text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF session_user<>'timeline_reader' OR operation IS NULL OR operation::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  OR owner_hash IS NULL OR request_hash IS NULL OR model_id NOT IN ('gemini-3.1-flash-lite','faster-whisper-base@0c3dc4cad26687518c6d67003935c3839375afaf49351bb941d99d9de8236cc3') OR model_id IS NULL THEN RAISE EXCEPTION 'INFERENCE_ADMISSION_DENIED' USING ERRCODE='42501'; END IF;
 PERFORM timeline_authority.wp2_predecessor_begin_file_effect(env,storage,timeline,expected_generation,id,'model-inference');
 IF EXISTS(SELECT 1 FROM timeline_authority.wp2_upload_intents WHERE operation_id=operation) THEN RAISE EXCEPTION 'AMBIGUOUS_EFFECT_IDENTITY' USING ERRCODE='23514'; END IF;
 INSERT INTO timeline_authority.wp2_inference_intents VALUES(id,operation,owner_hash,request_hash,model_id);
END $$;
REVOKE ALL ON FUNCTION timeline_authority.begin_inference_effect(text,text,uuid,bigint,uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.begin_inference_effect(text,text,uuid,bigint,uuid,uuid,text,text,text) TO timeline_reader;
-- A model permit can never authorize an object upload.
ALTER FUNCTION timeline_authority.object_begin(jsonb,uuid) RENAME TO wp2_predecessor_object_begin;
REVOKE ALL ON FUNCTION timeline_authority.wp2_predecessor_object_begin(jsonb,uuid) FROM PUBLIC,timeline_reader,timeline_operator;
CREATE FUNCTION timeline_authority.object_begin(r jsonb,permit uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF session_user<>'timeline_reader' OR NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects WHERE effect_id=permit AND kind='upload-store' AND status='ACTIVE' AND owner_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'UPLOAD_PERMIT_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM timeline_authority.wp2_predecessor_object_begin(r,permit);
END $$;
REVOKE ALL ON FUNCTION timeline_authority.object_begin(jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.object_begin(jsonb,uuid) TO timeline_reader;

CREATE FUNCTION timeline_authority.wp2_live_uploads_valid() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT (SELECT count(*) FROM timeline_authority.object_binding)=1
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.object_reconciliations)
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects e CROSS JOIN timeline_authority.state s
  WHERE e.kind NOT IN ('upload-store','model-inference') OR (e.kind='model-inference' AND NOT EXISTS(SELECT 1 FROM timeline_authority.wp2_inference_intents m WHERE m.effect_id=e.effect_id)) OR e.environment<>s.environment OR e.storage_identity<>s.storage_identity OR e.timeline_id<>s.timeline_id OR e.generation<>s.generation
   OR e.status NOT IN ('ACTIVE','SETTLED'))
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.objects o CROSS JOIN timeline_authority.state s
  WHERE o.status NOT IN ('PENDING','STORED','LINKED') OR o.timeline_id<>s.timeline_id OR o.generation<>s.generation OR o.verified_timeline<>s.timeline_id OR o.verified_generation<>s.generation
   OR o.delete_effect IS NOT NULL OR o.delete_operation IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM timeline_authority.object_binding b WHERE b.environment=o.environment AND b.namespace=o.namespace AND b.bucket=o.bucket AND b.storage_identity=o.storage_identity)
   OR NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects e WHERE e.effect_id=o.create_effect AND e.kind='upload-store' AND e.timeline_id=o.timeline_id AND e.generation=o.generation)
   OR (o.status IN ('STORED','LINKED') AND (o.version_id IS NULL OR o.version_id='null')))
$$;
REVOKE ALL ON FUNCTION timeline_authority.wp2_live_uploads_valid() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.wp2_live_uploads_valid() TO timeline_coordination_owner;
SET ROLE timeline_coordination_owner;
CREATE OR REPLACE FUNCTION timeline_authority.m4c_open_gate_valid() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN s.mode<>'OPEN' THEN true ELSE timeline_authority.wp2_live_uploads_valid() AND EXISTS(
 SELECT 1 FROM timeline_authority.coordination_intents i JOIN timeline_authority.resume_adoptions a ON a.intent_id=i.intent_id
 WHERE i.phase='COMPLETE' AND i.request->>'kind'='OPEN' AND i.request->>'profile'='same-lineage-wp2-uploads-v1'
 AND i.timeline_id=s.timeline_id AND i.generation=s.generation AND s.last_event=timeline_authority.m4b_sub_event(i.intent_id,4)
 AND s.revision=i.begin_revision+1 AND a.request=i.request AND a.request_sha256=i.request_sha256) END
 FROM timeline_authority.state s WHERE singleton
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA timeline_authority FROM timeline_coordination_owner;

-- Typed receipts and recovery; never a generic isolation/adoption bypass.
CREATE TABLE timeline_authority.wp2_upload_intents (
 effect_id uuid PRIMARY KEY REFERENCES timeline_authority.file_effects(effect_id),
 operation_id uuid NOT NULL UNIQUE, owner_hash text NOT NULL CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
 request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'), record jsonb NOT NULL CHECK(jsonb_typeof(record)='object')
);
CREATE TABLE timeline_authority.wp2_effect_results (
 effect_id uuid PRIMARY KEY REFERENCES timeline_authority.file_effects(effect_id),
 result jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE timeline_authority.wp2_effect_recoveries (
 recovery_id uuid PRIMARY KEY, effect_id uuid NOT NULL REFERENCES timeline_authority.file_effects(effect_id),
 previous_pid integer NOT NULL, previous_start timestamptz NOT NULL,
 owner_pid integer NOT NULL, owner_start timestamptz NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER wp2_upload_intents_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.wp2_upload_intents FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.immutable();
CREATE TRIGGER wp2_results_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.wp2_effect_results FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.immutable();
CREATE TRIGGER wp2_recoveries_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON timeline_authority.wp2_effect_recoveries FOR EACH STATEMENT EXECUTE FUNCTION timeline_authority.immutable();
REVOKE ALL ON timeline_authority.wp2_upload_intents,timeline_authority.wp2_effect_results,timeline_authority.wp2_effect_recoveries FROM PUBLIC;
GRANT SELECT ON timeline_authority.wp2_upload_intents,timeline_authority.wp2_effect_results,timeline_authority.wp2_effect_recoveries TO timeline_reader,timeline_operator;

CREATE FUNCTION timeline_authority.wp2_begin_upload(env text,storage text,timeline uuid,gen bigint,effect uuid,operation uuid,owner text,request_hash text,r jsonb)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF session_user<>'timeline_reader' OR operation IS NULL OR owner IS DISTINCT FROM r->>'ownerHash' THEN RAISE EXCEPTION 'UPLOAD_IDENTITY_DENIED' USING ERRCODE='42501'; END IF;
 PERFORM timeline_authority.wp2_predecessor_begin_file_effect(env,storage,timeline,gen,effect,'upload-store');
 IF EXISTS(SELECT 1 FROM timeline_authority.wp2_inference_intents WHERE operation_id=operation) THEN RAISE EXCEPTION 'AMBIGUOUS_EFFECT_IDENTITY' USING ERRCODE='23514'; END IF;
 PERFORM timeline_authority.object_begin(r,effect);
 INSERT INTO timeline_authority.wp2_upload_intents VALUES(effect,operation,owner,request_hash,r);
END $$;
REVOKE ALL ON FUNCTION timeline_authority.wp2_begin_upload(text,text,uuid,bigint,uuid,uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.wp2_begin_upload(text,text,uuid,bigint,uuid,uuid,text,text,jsonb) TO timeline_reader;
REVOKE EXECUTE ON FUNCTION timeline_authority.begin_file_effect(text,text,uuid,bigint,uuid,text) FROM timeline_reader;

CREATE FUNCTION timeline_authority.wp2_record_result(id uuid,payload jsonb) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF session_user<>'timeline_reader' OR payload IS NULL OR octet_length(payload::text)>8388608
 OR NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects e JOIN pg_stat_activity p ON p.pid=e.owner_pid AND p.backend_start=e.owner_start
  WHERE e.effect_id=id AND e.owner_pid=pg_backend_pid() AND e.status='ACTIVE' AND p.datname=current_database()) THEN RAISE EXCEPTION 'EFFECT_RESULT_OWNER_DENIED' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM timeline_authority.wp2_effect_results WHERE effect_id=id AND result<>payload) THEN RAISE EXCEPTION 'EFFECT_RESULT_CONFLICT' USING ERRCODE='23514'; END IF;
 INSERT INTO timeline_authority.wp2_effect_results(effect_id,result) VALUES(id,payload) ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION timeline_authority.wp2_record_result(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.wp2_record_result(uuid,jsonb) TO timeline_reader;

CREATE FUNCTION timeline_authority.wp2_take_effect(operation uuid,owner text,request_hash text,model_id text,recovery uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE e timeline_authority.file_effects%ROWTYPE; i record; s timeline_authority.current_state%ROWTYPE; started timestamptz; payload jsonb;
BEGIN
 IF session_user<>'timeline_reader' OR recovery IS NULL THEN RAISE EXCEPTION 'EFFECT_RECOVERY_DENIED' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(110013,1);
 SELECT * INTO STRICT s FROM timeline_authority.current_state;
 IF NOT s.is_primary OR NOT s.ledger_valid OR NOT s.audit_valid OR s.mode<>'OPEN' OR s.issued_count<>s.generation OR s.audit_count<>s.revision
 OR EXISTS(SELECT 1 FROM timeline_authority.coordination_intents WHERE phase<>'COMPLETE') THEN RAISE EXCEPTION 'EFFECT_RECOVERY_CLOSED' USING ERRCODE='23514'; END IF;
 IF (SELECT count(*) FROM (SELECT operation_id FROM timeline_authority.wp2_inference_intents WHERE operation_id=operation UNION ALL SELECT operation_id FROM timeline_authority.wp2_upload_intents WHERE operation_id=operation) x)>1 THEN RAISE EXCEPTION 'AMBIGUOUS_EFFECT_IDENTITY' USING ERRCODE='23514'; END IF;
 SELECT * INTO i FROM (
  SELECT effect_id,owner_hash,wp2_inference_intents.request_hash,model FROM timeline_authority.wp2_inference_intents WHERE operation_id=operation
  UNION ALL SELECT effect_id,owner_hash,wp2_upload_intents.request_hash,'upload-store' model FROM timeline_authority.wp2_upload_intents WHERE operation_id=operation) x;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF i.owner_hash<>owner OR i.request_hash<>request_hash OR i.model<>model_id THEN RAISE EXCEPTION 'EFFECT_RECOVERY_IDENTITY_DENIED' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT e FROM timeline_authority.file_effects WHERE effect_id=i.effect_id FOR UPDATE;
 IF e.timeline_id<>s.timeline_id OR e.generation<>s.generation OR e.storage_identity<>s.storage_identity OR e.environment<>s.environment THEN RAISE EXCEPTION 'STALE_EFFECT_RECOVERY' USING ERRCODE='23514'; END IF;
 SELECT result INTO payload FROM timeline_authority.wp2_effect_results WHERE effect_id=e.effect_id;
 IF e.status='SETTLED' AND payload IS NOT NULL THEN RETURN jsonb_build_object('effectId',e.effect_id,'result',payload,'settled',true); END IF;
 IF e.status<>'ACTIVE' OR EXISTS(SELECT 1 FROM pg_stat_activity p WHERE p.pid=e.owner_pid AND p.backend_start=e.owner_start AND p.datname=current_database()) THEN RAISE EXCEPTION 'EFFECT_RECOVERY_OWNER_ACTIVE' USING ERRCODE='55P03'; END IF;
 -- Remote Gemini has no idempotent job receipt: never regenerate an unknown result.
 IF payload IS NULL AND model_id NOT IN ('upload-store','faster-whisper-base@0c3dc4cad26687518c6d67003935c3839375afaf49351bb941d99d9de8236cc3') THEN RAISE EXCEPTION 'EFFECT_OUTCOME_UNKNOWN' USING ERRCODE='23514'; END IF;
 SELECT backend_start INTO STRICT started FROM pg_stat_activity WHERE pid=pg_backend_pid();
 INSERT INTO timeline_authority.wp2_effect_recoveries VALUES(recovery,e.effect_id,e.owner_pid,e.owner_start,pg_backend_pid(),started,clock_timestamp());
 UPDATE timeline_authority.file_effects SET owner_pid=pg_backend_pid(),owner_start=started WHERE effect_id=e.effect_id;
 RETURN jsonb_build_object('effectId',e.effect_id,'result',payload,'settled',false);
END $$;
REVOKE ALL ON FUNCTION timeline_authority.wp2_take_effect(uuid,text,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION timeline_authority.wp2_take_effect(uuid,text,text,text,uuid) TO timeline_reader;

GRANT SELECT ON timeline_authority.wp2_effect_results TO timeline_coordination_owner;
GRANT CREATE ON SCHEMA timeline_authority TO timeline_coordination_owner;
SET ROLE timeline_coordination_owner;
CREATE OR REPLACE FUNCTION timeline_authority.m4c_no_external_effects() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT timeline_authority.wp2_live_uploads_valid()
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects WHERE status<>'SETTLED')
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.objects WHERE status NOT IN ('STORED','LINKED'))
 AND NOT EXISTS(SELECT 1 FROM timeline_authority.file_effects e WHERE NOT EXISTS(SELECT 1 FROM timeline_authority.wp2_effect_results r WHERE r.effect_id=e.effect_id))
$$;
RESET ROLE;
GRANT SELECT ON timeline_authority.wp2_effect_results TO timeline_coordination_owner;
REVOKE CREATE ON SCHEMA timeline_authority FROM timeline_coordination_owner;
