import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { sha256 } from './pg-schema';
import { M4B_OWNER } from './coordination-test-support';
import type { createCoordinationFixture } from './coordination-test-support';
import type { SyntheticVersionObservation } from './media-recovery-contract';

/** In-memory versioned fixture. No filesystem, sockets or real storage adapter. */
export class SyntheticVersionStore {
  private readonly versions = new Map<string, Buffer>();
  private readonly current = new Set<string>();
  removeCalls = 0;
  create(key: string) {
    if (this.versions.has(key)) throw Error('IMMUTABLE_FIXTURE_KEY');
    this.versions.set(key, Buffer.from('synthetic-image'));
    this.current.add(key);
  }
  removeCurrent(key: string) {
    this.removeCalls++;
    this.current.delete(key);
  }
  hasCurrent(key: string) {
    return this.current.has(key);
  }
  observe(
    id: string,
    key: string,
    storageIdentity: string,
  ): SyntheticVersionObservation {
    const bytes = this.versions.get(key);
    return {
      scope: 'synthetic-version-only',
      objectId: id,
      storageIdentity,
      key,
      version: bytes ? 'v1' : null,
      sha256: bytes ? sha256(bytes) : null,
      bytes: bytes?.length ?? null,
      contentType: bytes ? 'image/png' : null,
      state: bytes ? 'PRESENT' : 'ABSENT',
    };
  }
}

/** Real C2 permit/object journal, synthetic object-store acknowledgments only. */
export async function mediaFixture(
  f: Awaited<ReturnType<typeof createCoordinationFixture>>,
) {
  const s = await f.reader.snapshot(),
    id = randomUUID(),
    name = id + '.png',
    effect = randomUUID();
  const storageIdentity = 'synthetic-m4g-objects',
    key = `synthetic-m4g/${s.environment}/${s.timeline_id}/${s.generation}/${name}`;
  await f.authorityRoot.query(
    'INSERT INTO timeline_authority.object_binding VALUES(true,$1,$2,$3,$4)',
    [s.environment, 'synthetic-m4g', 'synthetic-bucket', storageIdentity],
  );
  const c = await f.authorityClient('reader');
  const permit = async (
    client: Client,
    p: string,
    kind: 'upload-store' | 'upload-remove',
  ) => {
    await client.query(
      'SELECT timeline_authority.begin_file_effect($1,$2,$3,$4,$5,$6)',
      [s.environment, s.storage_identity, s.timeline_id, s.generation, p, kind],
    );
  };
  await permit(c, effect, 'upload-store');
  await c.query('SELECT timeline_authority.object_begin($1::jsonb,$2)', [
    JSON.stringify({
      id,
      publicName: name,
      environment: s.environment,
      namespace: 'synthetic-m4g',
      bucket: 'synthetic-bucket',
      storageIdentity,
      key,
      ownerHash: sha256(M4B_OWNER),
      sha256: sha256('synthetic-image'),
      bytes: 15,
      contentType: 'image/png',
    }),
    effect,
  ]);
  const storage = new SyntheticVersionStore();
  const store = async () => {
    storage.create(key);
    await c.query(
      "SELECT timeline_authority.object_record($1,$2,'STORED','v1')",
      [id, effect],
    );
  };
  const link = async () => {
    await c.query("SELECT timeline_authority.object_record($1,$2,'LINKED')", [
      id,
      effect,
    ]);
  };
  const settle = async () => {
    await c.query('SELECT timeline_authority.finish_file_effect($1)', [effect]);
  };
  const reference = async (owner = M4B_OWNER) => {
    await f.appRoot.query(
      "INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,body_text,image_url) VALUES($1,$2,'Synthetic','en','image',$3)",
      [
        randomUUID().replaceAll('-', '').slice(0, 24),
        owner,
        '/uploads/community/' + name,
      ],
    );
  };
  const beginDelete = async () => {
    const p = randomUUID(),
      operation = randomUUID();
    await permit(c, p, 'upload-remove');
    await c.query(
      "SELECT timeline_authority.object_record($1,$2,'DELETE_PENDING',NULL,$3,$4)",
      [id, p, operation, sha256(M4B_OWNER)],
    );
    return { p, operation };
  };
  return {
    id,
    c,
    effect,
    storage,
    key,
    get observation() {
      return storage.observe(id, key, storageIdentity);
    },
    store,
    link,
    settle,
    reference,
    beginDelete,
  };
}
