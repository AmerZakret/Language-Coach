-- Explicit inactive successor. No physical-delete, unlink, INSTALL or import actuator.
CREATE TABLE lc_meta.inactive_effect_migrations (
 singleton boolean PRIMARY KEY CHECK(singleton), sql_sha256 lc_app.sha256 NOT NULL,
 manifest_sha256 lc_app.sha256 NOT NULL, predecessor_sha256 lc_app.sha256 NOT NULL
);
CREATE TRIGGER immutable_effect_migrations BEFORE UPDATE OR DELETE OR TRUNCATE
 ON lc_meta.inactive_effect_migrations FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();

CREATE TABLE lc_app.wp2_storage_binding (
 singleton boolean PRIMARY KEY CHECK(singleton), namespace text NOT NULL,
 environment text NOT NULL, bucket text NOT NULL, storage_identity text NOT NULL
);
CREATE TRIGGER immutable_wp2_storage BEFORE UPDATE OR DELETE OR TRUNCATE
 ON lc_app.wp2_storage_binding FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE TABLE lc_app.wp2_objects (
 id uuid PRIMARY KEY, tenant text NOT NULL, owner_id lc_app.object_id NOT NULL REFERENCES lc_app.users(id),
 public_url text NOT NULL UNIQUE, object_key text NOT NULL UNIQUE, version text NOT NULL CHECK(length(version) BETWEEN 1 AND 256 AND version<>'null'),
 sha256 lc_app.sha256 NOT NULL, bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 5242880),
 content_type text NOT NULL CHECK(content_type IN ('image/png','image/jpeg','image/webp')),
 timeline_id lc_app.timeline_uuid NOT NULL, generation bigint NOT NULL CHECK(generation>0),
 stored_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_wp2_objects BEFORE UPDATE OR DELETE OR TRUNCATE
 ON lc_app.wp2_objects FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE TABLE lc_app.wp2_effect_operations (
 id uuid PRIMARY KEY, tenant text NOT NULL, owner_id lc_app.object_id NOT NULL REFERENCES lc_app.users(id),
 kind text NOT NULL CHECK(kind IN ('upload','flashcard','chat','writing','pronunciation')),
 operation_id lc_app.operation_id NOT NULL, request_sha256 lc_app.sha256 NOT NULL,
 plan jsonb NOT NULL CHECK(jsonb_typeof(plan)='object'),
 timeline_id lc_app.timeline_uuid NOT NULL, generation bigint NOT NULL CHECK(generation>0),
 state text NOT NULL CHECK(state IN ('PREPARED','DISPATCHED','RESULT','COMPLETE','UNKNOWN')),
 dispatch_token uuid, result jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant,owner_id,kind,operation_id),
 CHECK((state='PREPARED' AND dispatch_token IS NULL AND result IS NULL)
   OR (state IN ('DISPATCHED','UNKNOWN') AND dispatch_token IS NOT NULL AND result IS NULL)
   OR (state IN ('RESULT','COMPLETE') AND dispatch_token IS NOT NULL AND result IS NOT NULL))
);
CREATE TABLE lc_app.wp2_effect_events (
 effect_id uuid NOT NULL REFERENCES lc_app.wp2_effect_operations(id), state text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(effect_id,state)
);
CREATE TRIGGER immutable_wp2_effect_events BEFORE UPDATE OR DELETE OR TRUNCATE
 ON lc_app.wp2_effect_events FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE TABLE lc_app.wp2_reference_sources (source_table text PRIMARY KEY);
CREATE TRIGGER immutable_wp2_sources BEFORE UPDATE OR DELETE OR TRUNCATE
 ON lc_app.wp2_reference_sources FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
CREATE TABLE lc_app.wp2_references (
 source_table text NOT NULL REFERENCES lc_app.wp2_reference_sources(source_table),
 source_key lc_app.sha256 NOT NULL, object_id uuid NOT NULL REFERENCES lc_app.wp2_objects(id),
 PRIMARY KEY(source_table,source_key,object_id)
);
CREATE TABLE lc_app.wp2_exclusions (
 object_id uuid PRIMARY KEY REFERENCES lc_app.wp2_objects(id), owner_id lc_app.object_id NOT NULL,
 operation_id lc_app.operation_id NOT NULL, request_sha256 lc_app.sha256 NOT NULL,
 gate_revision bigint NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_wp2_exclusions BEFORE UPDATE OR DELETE OR TRUNCATE
 ON lc_app.wp2_exclusions FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();

CREATE FUNCTION lc_app.wp2_reference_text(value text) RETURNS text
 LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE m text[]; byte integer; result text:=value;
BEGIN
 -- Normalize ASCII URI escapes conservatively, including escaped UUID digits.
 -- This is retention matching, not a license to serve noncanonical URLs.
 FOR m IN SELECT regexp_matches(value,'%([0-7][0-9a-fA-F])','g') LOOP
  byte:=get_byte(decode(m[1],'hex'),0);
  IF byte=0 THEN RAISE EXCEPTION 'Ambiguous reference encoding' USING ERRCODE='23514'; END IF;
  result:=replace(result,'%'||m[1],chr(byte));
 END LOOP;
 RETURN result;
END $$;

-- Recovery rotates the application dispatch token before resumed I/O. A stale
-- worker can neither publish a result nor complete a domain mutation afterward.
CREATE TABLE lc_app.wp2_recovery_events (
 recovery_id uuid PRIMARY KEY, effect_id uuid NOT NULL REFERENCES lc_app.wp2_effect_operations(id),
 previous_token uuid NOT NULL, next_token uuid NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_wp2_recovery_events BEFORE UPDATE OR DELETE OR TRUNCATE ON lc_app.wp2_recovery_events FOR EACH STATEMENT EXECUTE FUNCTION lc_meta.reject_history_mutation();
GRANT SELECT ON lc_app.wp2_recovery_events TO lc_app_runtime,lc_app_reference,lc_app_operator;
CREATE FUNCTION lc_app.wp2_recover_claim(i uuid,owner lc_app.object_id,previous uuid,next_token uuid,recovery uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r lc_app.wp2_effect_operations%ROWTYPE;
BEGIN
 IF session_user<>'lc_app_runtime' OR current_setting('transaction_isolation')<>'read committed' OR previous IS NULL OR next_token IS NULL OR previous=next_token THEN RAISE EXCEPTION 'RECOVERY_CLAIM_DENIED' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT r FROM lc_app.wp2_effect_operations WHERE id=i AND owner_id=owner FOR UPDATE;
 IF r.state IN ('RESULT','COMPLETE') THEN RETURN to_jsonb(r); END IF;
 IF r.state NOT IN ('DISPATCHED','UNKNOWN') OR r.dispatch_token<>previous OR NOT EXISTS(
 SELECT 1 FROM lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding b WHERE c.singleton='global' AND b.singleton AND c.write_state='OPEN' AND c.data_timeline_id=r.timeline_id AND b.authority_generation=r.generation) THEN RAISE EXCEPTION 'STALE_RECOVERY_CLAIM' USING ERRCODE='23514'; END IF;
 INSERT INTO lc_app.wp2_recovery_events(recovery_id,effect_id,previous_token,next_token) VALUES(recovery,i,previous,next_token);
 UPDATE lc_app.wp2_effect_operations SET dispatch_token=next_token,state='DISPATCHED' WHERE id=i RETURNING * INTO r;
 RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION lc_app.wp2_recover_claim(uuid,lc_app.object_id,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lc_app.wp2_recover_claim(uuid,lc_app.object_id,uuid,uuid,uuid) TO lc_app_runtime;
CREATE FUNCTION lc_app.wp2_urls(document jsonb) RETURNS SETOF text
 LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT DISTINCT lower(m[1]) FROM regexp_matches(lc_app.wp2_reference_text(document::text),
 '(/uploads/community/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp))','gi') m
$$;
CREATE FUNCTION lc_app.wp2_source_key(relation oid, document jsonb) RETURNS text
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_object_agg(a.attname,document->a.attname)::text,'UTF8')),'hex')
 FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) AS k(attnum)
 JOIN pg_attribute a ON a.attrelid=relation AND a.attnum=k.attnum
 WHERE i.indrelid=relation AND i.indisprimary
$$;
CREATE FUNCTION lc_app.wp2_reference_before() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE u text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM lc_app.wp2_reference_sources WHERE source_table=TG_TABLE_NAME) THEN
  RAISE EXCEPTION 'Unregistered reference writer' USING ERRCODE='23514'; END IF;
 -- A write, not just a lock: stale RR/SERIALIZABLE snapshots must abort.
 UPDATE lc_app.media_reference_gate SET revision=revision+1 WHERE singleton;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reference gate missing' USING ERRCODE='23514'; END IF;
 IF TG_OP<>'DELETE' THEN
  FOR u IN SELECT lc_app.wp2_urls(to_jsonb(NEW)) LOOP
   IF NOT EXISTS(SELECT 1 FROM lc_app.wp2_objects WHERE public_url=u)
      OR EXISTS(SELECT 1 FROM lc_app.wp2_objects o JOIN lc_app.wp2_exclusions x ON x.object_id=o.id WHERE o.public_url=u)
   THEN RAISE EXCEPTION 'Unknown or excluded media reference' USING ERRCODE='23514'; END IF;
  END LOOP;
  RETURN NEW;
 END IF;
 RETURN OLD;
END $$;
CREATE FUNCTION lc_app.wp2_reference_after() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE k text;
BEGIN
 IF TG_OP<>'INSERT' THEN
  k:=lc_app.wp2_source_key(TG_RELID,to_jsonb(OLD));
  IF k IS NULL THEN RAISE EXCEPTION 'Missing reference primary key' USING ERRCODE='23514'; END IF;
  DELETE FROM lc_app.wp2_references WHERE source_table=TG_TABLE_NAME AND source_key=k;
 END IF;
 IF TG_OP<>'DELETE' THEN
  k:=lc_app.wp2_source_key(TG_RELID,to_jsonb(NEW));
  IF k IS NULL THEN RAISE EXCEPTION 'Missing reference primary key' USING ERRCODE='23514'; END IF;
  INSERT INTO lc_app.wp2_references(source_table,source_key,object_id)
   SELECT TG_TABLE_NAME,k,o.id FROM lc_app.wp2_urls(to_jsonb(NEW)) u
   JOIN lc_app.wp2_objects o ON o.public_url=u ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION lc_app.wp2_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
 BEGIN RAISE EXCEPTION 'Reference inventory truncation denied' USING ERRCODE='42501'; END $$;

-- Every application projection is enrolled, including all JSON/text payloads,
-- frozen receipts, COPY/MERGE/replica writers. A sealed catalog rejects new tables.
DO $$ DECLARE t record; has_media boolean; BEGIN
 FOR t IN SELECT c.oid,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='lc_app' AND c.relkind='r' AND c.relname NOT IN
  ('wp2_storage_binding','wp2_objects','wp2_reference_sources','wp2_references','wp2_exclusions',
   'media_reference_gate','media_reference_exclusions') LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_index WHERE indrelid=t.oid AND indisprimary) THEN
   RAISE EXCEPTION 'Unkeyed reference source'; END IF;
  INSERT INTO lc_app.wp2_reference_sources VALUES(t.relname);
  -- Existing targets are not silently adopted with unbound media references.
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM lc_app.%I x WHERE EXISTS(SELECT 1 FROM lc_app.wp2_urls(to_jsonb(x))))',t.relname) INTO has_media;
  IF has_media THEN RAISE EXCEPTION 'Existing media requires separately authorized adoption'; END IF;
  EXECUTE format('CREATE TRIGGER wp2_reference_before BEFORE INSERT OR UPDATE OR DELETE ON lc_app.%I FOR EACH ROW EXECUTE FUNCTION lc_app.wp2_reference_before()',t.relname);
  EXECUTE format('ALTER TABLE lc_app.%I ENABLE ALWAYS TRIGGER wp2_reference_before',t.relname);
  EXECUTE format('CREATE TRIGGER wp2_reference_after AFTER INSERT OR UPDATE OR DELETE ON lc_app.%I FOR EACH ROW EXECUTE FUNCTION lc_app.wp2_reference_after()',t.relname);
  EXECUTE format('ALTER TABLE lc_app.%I ENABLE ALWAYS TRIGGER wp2_reference_after',t.relname);
  EXECUTE format('CREATE TRIGGER wp2_no_truncate BEFORE TRUNCATE ON lc_app.%I FOR EACH STATEMENT EXECUTE FUNCTION lc_app.wp2_no_truncate()',t.relname);
  EXECUTE format('ALTER TABLE lc_app.%I ENABLE ALWAYS TRIGGER wp2_no_truncate',t.relname);
 END LOOP;
END $$;

CREATE FUNCTION lc_app.wp2_object_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE b lc_app.wp2_storage_binding%ROWTYPE; d lc_meta.database_identity%ROWTYPE;
BEGIN
 SELECT * INTO STRICT b FROM lc_app.wp2_storage_binding;
 SELECT * INTO STRICT d FROM lc_meta.database_identity;
 IF NEW.tenant<>d.storage_identity OR NEW.public_url NOT IN
  ('/uploads/community/'||NEW.id||'.png','/uploads/community/'||NEW.id||'.jpg','/uploads/community/'||NEW.id||'.webp')
  OR NEW.object_key<>b.namespace||'/'||b.environment||'/'||NEW.timeline_id||'/'||NEW.generation||'/'||split_part(NEW.public_url,'/uploads/community/',2)
  OR NOT EXISTS(SELECT 1 FROM lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding a
   WHERE c.singleton='global' AND a.singleton AND c.write_state='OPEN' AND c.data_timeline_id=NEW.timeline_id AND a.authority_generation=NEW.generation)
 THEN RAISE EXCEPTION 'Media store identity denied' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER wp2_object_guard BEFORE INSERT ON lc_app.wp2_objects FOR EACH ROW EXECUTE FUNCTION lc_app.wp2_object_guard();
ALTER TABLE lc_app.wp2_objects ENABLE ALWAYS TRIGGER wp2_object_guard;

CREATE FUNCTION lc_app.wp2_effect_prepare(i uuid, owner lc_app.object_id, kind text, op lc_app.operation_id, request_hash lc_app.sha256, plan jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r lc_app.wp2_effect_operations%ROWTYPE; bound_tenant text; timeline uuid; gen bigint;
BEGIN
 IF session_user<>'lc_app_runtime' OR current_setting('transaction_isolation')<>'read committed'
  OR NOT EXISTS(SELECT 1 FROM lc_app.users WHERE id=owner) THEN RAISE EXCEPTION 'Effect owner denied' USING ERRCODE='42501'; END IF;
 SELECT d.storage_identity,c.data_timeline_id,b.authority_generation INTO STRICT bound_tenant,timeline,gen
 FROM lc_meta.database_identity d CROSS JOIN lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding b
 WHERE d.singleton AND c.singleton='global' AND b.singleton AND c.write_state='OPEN';
 SELECT * INTO r FROM lc_app.wp2_effect_operations e WHERE e.tenant=bound_tenant AND e.owner_id=owner AND e.kind=wp2_effect_prepare.kind AND e.operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF r.request_sha256<>request_hash OR r.timeline_id<>timeline OR r.generation<>gen THEN RAISE EXCEPTION 'Effect intent conflict' USING ERRCODE='23514'; END IF;
  RETURN to_jsonb(r);
 END IF;
 INSERT INTO lc_app.wp2_effect_operations VALUES(i,bound_tenant,owner,kind,op,request_hash,plan,timeline,gen,'PREPARED',NULL,NULL,clock_timestamp()) RETURNING * INTO r;
 INSERT INTO lc_app.wp2_effect_events(effect_id,state) VALUES(i,'PREPARED'); RETURN to_jsonb(r);
END $$;
CREATE FUNCTION lc_app.wp2_effect_step(i uuid, owner lc_app.object_id, token uuid, target text, outcome jsonb DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r lc_app.wp2_effect_operations%ROWTYPE;
BEGIN
 IF session_user<>'lc_app_runtime' OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Effect session denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT r FROM lc_app.wp2_effect_operations WHERE id=i AND owner_id=owner FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding b
  WHERE c.singleton='global' AND b.singleton AND c.write_state='OPEN' AND c.data_timeline_id=r.timeline_id AND b.authority_generation=r.generation)
 THEN RAISE EXCEPTION 'Stale effect generation' USING ERRCODE='23514'; END IF;
 IF target='DISPATCHED' AND r.state='PREPARED' THEN
  UPDATE lc_app.wp2_effect_operations SET state=target,dispatch_token=token WHERE id=i;
 ELSIF target IN ('RESULT','UNKNOWN') AND r.state='DISPATCHED' AND r.dispatch_token=token THEN
  UPDATE lc_app.wp2_effect_operations SET state=target,result=outcome WHERE id=i;
 ELSIF target='COMPLETE' AND r.state='RESULT' AND r.dispatch_token=token THEN
  UPDATE lc_app.wp2_effect_operations SET state=target WHERE id=i;
 ELSIF target=r.state AND r.dispatch_token=token AND (outcome IS NULL OR outcome=r.result) THEN RETURN to_jsonb(r);
 ELSE RAISE EXCEPTION 'Effect transition denied' USING ERRCODE='23514'; END IF;
 INSERT INTO lc_app.wp2_effect_events(effect_id,state) VALUES(i,target);
 SELECT * INTO STRICT r FROM lc_app.wp2_effect_operations WHERE id=i; RETURN to_jsonb(r);
END $$;
CREATE FUNCTION lc_app.wp2_exclude(i uuid, owner lc_app.object_id, op lc_app.operation_id, request_hash lc_app.sha256)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o lc_app.wp2_objects%ROWTYPE; x lc_app.wp2_exclusions%ROWTYPE; gate_value bigint;
BEGIN
 IF session_user<>'lc_app_runtime' OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Exclusion session denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT o FROM lc_app.wp2_objects WHERE id=i AND owner_id=owner;
 IF NOT EXISTS(SELECT 1 FROM lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding b
  WHERE c.singleton='global' AND b.singleton AND c.write_state='OPEN' AND c.data_timeline_id=o.timeline_id AND b.authority_generation=o.generation)
 THEN RAISE EXCEPTION 'Stale exclusion generation' USING ERRCODE='23514'; END IF;
 UPDATE lc_app.media_reference_gate g SET revision=g.revision+1 WHERE singleton RETURNING g.revision INTO STRICT gate_value;
 IF EXISTS(SELECT 1 FROM lc_app.wp2_references WHERE object_id=i)
  OR EXISTS(SELECT 1 FROM lc_app.wp2_effect_operations WHERE state IN ('PREPARED','DISPATCHED','UNKNOWN'))
 THEN RAISE EXCEPTION 'Reference exclusion incomplete' USING ERRCODE='23514'; END IF;
 SELECT * INTO x FROM lc_app.wp2_exclusions WHERE object_id=i;
 IF FOUND THEN
  IF x.owner_id<>owner OR x.operation_id<>op OR x.request_sha256<>request_hash THEN RAISE EXCEPTION 'Exclusion conflict' USING ERRCODE='23514'; END IF;
 ELSE INSERT INTO lc_app.wp2_exclusions(object_id,owner_id,operation_id,request_sha256,gate_revision) VALUES(i,owner,op,request_hash,gate_value) RETURNING * INTO x;
 END IF;
 RETURN jsonb_build_object('objectId',i,'excluded',true,'deletionActuator','DISABLED','physicalDeletionAuthorized',false,'gateRevision',x.gate_revision);
END $$;

REVOKE ALL ON lc_app.wp2_storage_binding,lc_app.wp2_objects,lc_app.wp2_effect_operations,lc_app.wp2_effect_events,
 lc_app.wp2_reference_sources,lc_app.wp2_references,lc_app.wp2_exclusions FROM PUBLIC;
GRANT SELECT ON lc_app.wp2_storage_binding,lc_app.wp2_objects,lc_app.wp2_effect_operations,lc_app.wp2_effect_events,
 lc_app.wp2_reference_sources,lc_app.wp2_references,lc_app.wp2_exclusions TO lc_app_runtime;
GRANT INSERT ON lc_app.wp2_objects TO lc_app_runtime;
GRANT SELECT ON lc_meta.inactive_effect_migrations TO lc_app_runtime,lc_app_probe,lc_app_operator,lc_app_reference;
REVOKE ALL ON FUNCTION lc_app.wp2_reference_text(text),lc_app.wp2_urls(jsonb),lc_app.wp2_source_key(oid,jsonb),lc_app.wp2_reference_before(),
 lc_app.wp2_reference_after(),lc_app.wp2_no_truncate(),lc_app.wp2_object_guard(),
 lc_app.wp2_effect_prepare(uuid,lc_app.object_id,text,lc_app.operation_id,lc_app.sha256,jsonb),
 lc_app.wp2_effect_step(uuid,lc_app.object_id,uuid,text,jsonb),lc_app.wp2_exclude(uuid,lc_app.object_id,lc_app.operation_id,lc_app.sha256) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lc_app.wp2_effect_prepare(uuid,lc_app.object_id,text,lc_app.operation_id,lc_app.sha256,jsonb),
 lc_app.wp2_effect_step(uuid,lc_app.object_id,uuid,text,jsonb),lc_app.wp2_exclude(uuid,lc_app.object_id,lc_app.operation_id,lc_app.sha256) TO lc_app_runtime;
-- The older bounded/synthetic scan must never act as a WP2 exclusion authority.
REVOKE EXECUTE ON FUNCTION lc_app.m6e_exclude_media(jsonb) FROM lc_app_runtime;

CREATE OR REPLACE FUNCTION lc_meta.wp1_predecessor_inventory() RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE name text; n bigint; bytes bigint; total bigint:=0; total_bytes bigint:=0; rows jsonb; payload jsonb:='{}';
BEGIN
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
ALTER FUNCTION lc_meta.m4c_inventory() RENAME TO wp2_predecessor_inventory;
CREATE FUNCTION lc_meta.m4c_inventory() RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE name text; n bigint; bytes bigint; total bigint:=0; total_bytes bigint:=0;
BEGIN
 IF EXISTS(SELECT 1 FROM lc_app.wp2_effect_operations WHERE state NOT IN ('COMPLETE'))
 OR EXISTS(SELECT 1 FROM lc_app.community_posts p WHERE p.image_url IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM lc_app.wp2_objects o JOIN lc_app.wp2_references r ON r.object_id=o.id
   WHERE o.public_url=p.image_url AND o.owner_id=p.user_id AND r.source_table='community_posts' AND r.source_key=lc_app.wp2_source_key('lc_app.community_posts'::regclass,to_jsonb(p))))
 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='EFFECTS_RECONCILIATION_REQUIRED'; END IF;
 FOREACH name IN ARRAY ARRAY['wp2_objects','wp2_effect_operations','wp2_effect_events','wp2_references','wp2_exclusions','wp2_recovery_events','principal_allocations','media_reference_exclusions'] LOOP
  EXECUTE format('SELECT count(*),coalesce(sum(octet_length(to_jsonb(t)::text)),0) FROM lc_app.%I t',name) INTO n,bytes;
  total:=total+n;total_bytes:=total_bytes+bytes;
  IF total>10000 OR total_bytes>4194304 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='RECOVERY_REQUIRED'; END IF;
 END LOOP;
 RETURN encode(sha256(convert_to(jsonb_build_array(lc_meta.wp2_predecessor_inventory(),
 (SELECT to_jsonb(x) FROM lc_app.wp2_storage_binding x),
 (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id),'[]'::jsonb) FROM lc_app.wp2_objects x),
 (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id),'[]'::jsonb) FROM lc_app.wp2_effect_operations x),
 (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY source_table,source_key,object_id),'[]'::jsonb) FROM lc_app.wp2_references x),
 (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY object_id),'[]'::jsonb) FROM lc_app.wp2_exclusions x),
 (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY recovery_id),'[]'::jsonb) FROM lc_app.wp2_recovery_events x),
 (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY effect_id,state),'[]'::jsonb) FROM lc_app.wp2_effect_events x))::text,'UTF8')),'hex');
END
$$;
REVOKE ALL ON FUNCTION lc_meta.m4c_inventory(),lc_meta.wp2_predecessor_inventory() FROM PUBLIC;

-- WP2 uses an explicit retaining-upload profile; old profiles are not silently adopted.
GRANT EXECUTE ON FUNCTION lc_app.wp1_read_binding(jsonb) TO lc_app_runtime;
CREATE OR REPLACE FUNCTION lc_meta.m4c_validate_open(r jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text; base jsonb;
BEGIN
 IF r IS NULL OR jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(r))<>18 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId','inventorySha256','applicationSchemaSha256','authoritySchemaSha256','profile'] LOOP
  IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 base:=(r-'sourceCloseIntentId'-'sourceCloseAppEventId'-'inventorySha256'-'applicationSchemaSha256'-'authoritySchemaSha256'-'profile')||'{"kind":"CLOSE"}'::jsonb;
 PERFORM lc_meta.m4b_validate_plan(base);
 IF r->'kind' IS DISTINCT FROM '"OPEN"'::jsonb OR r->>'profile'<>'same-lineage-wp2-uploads-v1' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 FOREACH k IN ARRAY ARRAY['sourceCloseIntentId','sourceCloseAppEventId'] LOOP
  IF (r->>k)!~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['inventorySha256','applicationSchemaSha256','authoritySchemaSha256'] LOOP
  IF (r->>k)!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='INVALID_COORDINATION_PLAN'; END IF;
 END LOOP;
END $$;
