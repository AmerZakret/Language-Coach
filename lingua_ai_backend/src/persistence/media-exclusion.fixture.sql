-- INACTIVE disposable M6-E extension. No deletion function or storage actuator.
CREATE TABLE lc_app.media_reference_gate (
  singleton boolean PRIMARY KEY CHECK (singleton),
  revision bigint NOT NULL CHECK (revision >= 0 AND revision < 9007199254740991)
);
INSERT INTO lc_app.media_reference_gate VALUES (true,0);
CREATE TABLE lc_app.media_reference_exclusions (
  object_id uuid PRIMARY KEY,
  public_url text NOT NULL UNIQUE,
  operation_id uuid NOT NULL UNIQUE,
  request jsonb NOT NULL CHECK (jsonb_typeof(request)='object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE lc_meta.media_exclusion_migrations (
  singleton boolean PRIMARY KEY CHECK (singleton),
  sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE FUNCTION lc_app.m6e_media_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Immutable media exclusion evidence' USING ERRCODE='42501'; END $$;
CREATE TRIGGER media_exclusion_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
ON lc_app.media_reference_exclusions FOR EACH STATEMENT EXECUTE FUNCTION lc_app.m6e_media_immutable();
CREATE TRIGGER media_migration_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
ON lc_meta.media_exclusion_migrations FOR EACH STATEMENT EXECUTE FUNCTION lc_app.m6e_media_immutable();

-- Updating this row is essential: an old REPEATABLE READ/SERIALIZABLE snapshot
-- must serialize-fail, rather than wait on a lock then miss a new tombstone.
CREATE FUNCTION lc_app.m6e_media_reference_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='community_posts' THEN
    IF NEW.image_url IS NULL THEN RETURN NEW; END IF;
  ELSE
    IF NEW.result IS NULL OR NEW.result='null'::jsonb THEN RETURN NEW; END IF;
  END IF;
  UPDATE lc_app.media_reference_gate SET revision=revision+1 WHERE singleton;
  IF NOT FOUND THEN RAISE EXCEPTION 'Media gate missing' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='community_posts' THEN
    IF EXISTS(SELECT 1 FROM lc_app.media_reference_exclusions WHERE public_url=NEW.image_url) THEN
      RAISE EXCEPTION 'Media reference excluded' USING ERRCODE='23514';
    END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM lc_app.media_reference_exclusions e
      WHERE jsonb_path_exists(NEW.result,'$.** ? (@ == $url)',jsonb_build_object('url',e.public_url))) THEN
      RAISE EXCEPTION 'Media receipt reference excluded' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER m6e_media_post_reference BEFORE INSERT OR UPDATE OF image_url
ON lc_app.community_posts FOR EACH ROW EXECUTE FUNCTION lc_app.m6e_media_reference_guard();
ALTER TABLE lc_app.community_posts ENABLE ALWAYS TRIGGER m6e_media_post_reference;
CREATE TRIGGER m6e_media_receipt_reference BEFORE INSERT OR UPDATE OF result
ON lc_app.mutation_receipts FOR EACH ROW EXECUTE FUNCTION lc_app.m6e_media_reference_guard();
ALTER TABLE lc_app.mutation_receipts ENABLE ALWAYS TRIGGER m6e_media_receipt_reference;

CREATE FUNCTION lc_app.m6e_exclude_media(q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE old_request jsonb;
BEGIN
  IF session_user<>'lc_app_runtime' OR current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Media exclusion session refused' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(q)<>'object' OR q-ARRAY['objectId','publicUrl','operationId','createEffect','ownerId',
    'appStorageIdentity','appDatabaseInstanceId','timelineId','generation','namespace','objectKey','version','sha256','bytes']<>'{}'::jsonb
    OR NOT(q ?& ARRAY['objectId','publicUrl','operationId','createEffect','ownerId','appStorageIdentity',
      'appDatabaseInstanceId','timelineId','generation','namespace','objectKey','version','sha256','bytes'])
    OR EXISTS(SELECT 1 FROM jsonb_each(q) p WHERE p.value='null'::jsonb)
    OR q->>'ownerId' !~ '^[a-f0-9]{24}$' OR q->>'sha256' !~ '^[a-f0-9]{64}$'
    OR q->>'namespace'<>'synthetic-m6b' OR q->>'generation'<>'1'
    OR q->>'publicUrl'<>'/uploads/community/'||(q->>'objectId')||'.png'
    OR q->>'version'<>'synthetic-'||(q->>'sha256')
    OR (q->>'bytes')::bigint NOT BETWEEN 1 AND 1048576
    OR q->>'objectKey'<>'synthetic-m6b/synthetic-m4b/'||(q->>'timelineId')||'/1/'||(q->>'objectId')||'.png'
  THEN RAISE EXCEPTION 'Media identity refused' USING ERRCODE='23514'; END IF;
  PERFORM (q->>'objectId')::uuid,(q->>'operationId')::uuid,(q->>'createEffect')::uuid;
  IF NOT EXISTS(SELECT 1 FROM lc_meta.database_identity d CROSS JOIN lc_app.coordination_binding b
    CROSS JOIN lc_app.application_timeline_control c
    WHERE d.singleton AND b.singleton AND c.singleton='global' AND c.write_state='OPEN'
      AND d.storage_identity=q->>'appStorageIdentity' AND d.database_instance_id::text=q->>'appDatabaseInstanceId'
      AND b.data_timeline_id::text=q->>'timelineId' AND b.authority_generation::text=q->>'generation'
      AND c.data_timeline_id::text=q->>'timelineId')
  THEN RAISE EXCEPTION 'Media store binding refused' USING ERRCODE='23514'; END IF;
  UPDATE lc_app.media_reference_gate SET revision=revision+1 WHERE singleton;
  IF NOT FOUND THEN RAISE EXCEPTION 'Media gate missing' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM lc_app.community_posts WHERE image_url=q->>'publicUrl')
    OR EXISTS(SELECT 1 FROM lc_app.mutation_receipts WHERE jsonb_path_exists(result,
      '$.** ? (@ == $url)',jsonb_build_object('url',q->>'publicUrl')))
  THEN RAISE EXCEPTION 'Media reference exists' USING ERRCODE='23514'; END IF;
  SELECT request INTO old_request FROM lc_app.media_reference_exclusions WHERE object_id=(q->>'objectId')::uuid;
  IF FOUND THEN
    IF old_request<>q THEN RAISE EXCEPTION 'Media operation conflict' USING ERRCODE='23514'; END IF;
    RETURN old_request;
  END IF;
  INSERT INTO lc_app.media_reference_exclusions(object_id,public_url,operation_id,request)
  VALUES((q->>'objectId')::uuid,q->>'publicUrl',(q->>'operationId')::uuid,q);
  RETURN q;
END $$;
REVOKE ALL ON FUNCTION lc_app.m6e_exclude_media(jsonb),lc_app.m6e_media_reference_guard(),lc_app.m6e_media_immutable() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lc_app.m6e_exclude_media(jsonb) TO lc_app_runtime;
GRANT SELECT ON lc_meta.media_exclusion_migrations TO lc_app_runtime,lc_app_operator;
