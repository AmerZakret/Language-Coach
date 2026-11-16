// TEST ONLY: retained synthetic files plus the existing real C2 upload journal.
// No real storage client, reference writer, deletion or production activation.
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { JwtService } from '@nestjs/jwt';
import type { Client } from 'pg';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority } from './isolated-authority';
import {
  verifySelectedCoordinationSchema,
  type CoordinationProfile,
} from './resume-migrations';
import { sha256 } from './pg-schema';
import { IDENTITY_V4 } from './pg-config';
import { dataProperties } from './domain-row-mapping';

const fail = (code: string): never => {
  throw Error('SYNTHETIC_MEDIA_' + code);
};
const format = 'LC-M6B-SYNTHETIC-UPLOAD-1';
const fileStores = new WeakSet<object>();
// A file fsync alone does not persist its newly created directory entry. This
// local Linux/Docker fixture refuses a filesystem that cannot acknowledge both.
function syncDirectory(directory: string) {
  const fd = openSync(directory, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export const isSyntheticUploadFiles = (
  value: unknown,
): value is SyntheticUploadFiles =>
  !!value &&
  typeof value === 'object' &&
  fileStores.has(value) &&
  Object.getPrototypeOf(value) === SyntheticUploadFiles.prototype;
export class SyntheticUploadFiles {
  static create(parent: string) {
    if (process.env.APPLICATION_PG_DISPOSABLE !== 'true') fail('DISABLED');
    const p = realpathSync(parent);
    if (![realpathSync(tmpdir()), '/evidence'].includes(p)) fail('DIRECTORY');
    const root = mkdtempSync(join(p, 'lc-m6b-media-'));
    writeFileSync(join(root, '.synthetic-format'), format, {
      flag: 'wx',
      mode: 0o600,
    });
    const marker = openSync(join(root, '.synthetic-format'), 'r');
    try {
      fsyncSync(marker);
    } finally {
      closeSync(marker);
    }
    syncDirectory(root);
    syncDirectory(p);
    return new SyntheticUploadFiles(root);
  }
  constructor(readonly root: string) {
    if (
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      resolve(root) !== root ||
      !/^lc-m6b-media-[A-Za-z0-9]+$/.test(basename(root)) ||
      ![realpathSync(tmpdir()), '/evidence'].includes(
        realpathSync(dirname(root)),
      ) ||
      lstatSync(root).isSymbolicLink() ||
      !lstatSync(root).isDirectory() ||
      readFileSync(join(root, '.synthetic-format'), 'utf8') !== format
    )
      fail('DIRECTORY');
    fileStores.add(this);
    Object.freeze(this);
  }
  private file(id: string, suffix: string) {
    if (typeof id !== 'string' || !IDENTITY_V4.test(id)) fail('ID');
    return join(this.root, id + suffix);
  }
  observe(id: string) {
    const attempt = this.file(id, '.attempt'),
      blob = this.file(id, '.blob'),
      receipt = this.file(id, '.receipt');
    if (![attempt, blob, receipt].some(existsSync))
      return { state: 'ABSENT' as const };
    try {
      if (
        ![attempt, blob, receipt].every(
          (p) =>
            lstatSync(p).isFile() &&
            !lstatSync(p).isSymbolicLink() &&
            lstatSync(p).size <= 1024 * 1024,
        )
      )
        return { state: 'UNKNOWN' as const };
      const a = JSON.parse(readFileSync(attempt, 'utf8')) as {
        id: string;
        sha256: string;
        bytes: number;
      };
      const bytes = readFileSync(blob);
      if (
        a.id !== id ||
        a.sha256 !== sha256(bytes) ||
        a.bytes !== bytes.length ||
        readFileSync(receipt, 'utf8') !== a.sha256
      )
        return { state: 'UNKNOWN' as const };
      return {
        state: 'PRESENT' as const,
        sha256: a.sha256,
        bytes: a.bytes,
        version: 'synthetic-' + a.sha256,
      };
    } catch {
      return { state: 'UNKNOWN' as const };
    }
  }
  put(id: string, input: Buffer) {
    const bytes = Buffer.from(input);
    if (!bytes.length || bytes.length > 1024 * 1024) fail('SIZE');
    // Durable attempt precedes any bytes. Existing/partial attempts never redispatch.
    const intent = JSON.stringify({
      id,
      sha256: sha256(bytes),
      bytes: bytes.length,
    });
    for (const [suffix, data] of [
      ['.attempt', intent],
      ['.blob', bytes],
      ['.receipt', sha256(bytes)],
    ] as const) {
      const fd = openSync(this.file(id, suffix), 'wx', 0o600);
      try {
        writeFileSync(fd, data);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      syncDirectory(this.root);
    }
    return this.observe(id);
  }
}
export interface SyntheticUploadContext {
  app: ApplicationDatabase;
  authority: IsolatedAuthority; // operator observation only
  connect: () => Promise<Client>; // fixture-owned reader; never a real URI
}
export interface UploadIdentity {
  id: string;
  effect: string;
}
export const newUploadIdentity = (): UploadIdentity =>
  Object.freeze({ id: randomUUID(), effect: randomUUID() });
export class GuardedSyntheticUpload {
  private readonly jwt: JwtService;
  constructor(
    private readonly c: SyntheticUploadContext,
    private readonly files: SyntheticUploadFiles,
    key: string,
    private readonly pin: { timeline: string; generation: string },
    confirmation?: 'synthetic-m6b-upload-only',
    private readonly profile: CoordinationProfile = 'm4b',
  ) {
    if (
      confirmation !== 'synthetic-m6b-upload-only' ||
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      c.app.config.role !== 'lc_app_runtime' ||
      !c.app.config.identity?.environment.startsWith('synthetic-') ||
      key.length < 48 ||
      !IDENTITY_V4.test(pin.timeline) ||
      pin.generation !== '1'
    )
      fail('DISABLED');
    this.pin = Object.freeze({ ...pin });
    this.jwt = new JwtService({ secret: key });
  }
  private async owner(token: string) {
    let owner: string;
    try {
      if (typeof token !== 'string' || token.length > 8192)
        fail('AUTHENTICATION');
      const p = await this.jwt.verifyAsync<{ sub: unknown }>(token, {
        algorithms: ['HS256'],
        ignoreExpiration: false,
      });
      if (typeof p.sub !== 'string' || !/^[a-f0-9]{24}$/i.test(p.sub))
        return fail('AUTHENTICATION');
      owner = p.sub.toLowerCase();
    } catch {
      return fail('AUTHENTICATION');
    }
    const s = await this.c.authority.snapshot();
    if (
      s.timeline_id !== this.pin.timeline ||
      s.generation !== this.pin.generation ||
      s.application_storage_identity !==
        this.c.app.config.identity!.storageIdentity ||
      s.application_database_instance_id !==
        this.c.app.config.identity!.databaseInstanceId
    )
      fail('BINDING');
    const exists = await this.c.app.withClient(async (client) => {
      await verifySelectedCoordinationSchema(
        client,
        'application',
        this.c.app.config,
        this.profile,
      );
      return (
        (await client.query('SELECT 1 FROM lc_app.users WHERE id=$1', [owner]))
          .rowCount === 1
      );
    });
    if (!exists) fail('AUTHENTICATION');
    return { owner, snapshot: s };
  }
  async inspect(token: string, identity: UploadIdentity) {
    dataProperties(identity, ['id', 'effect']);
    identity = Object.freeze({ ...identity });
    if (
      typeof identity.id !== 'string' ||
      typeof identity.effect !== 'string' ||
      !IDENTITY_V4.test(identity.id) ||
      !IDENTITY_V4.test(identity.effect)
    )
      fail('INPUT');
    const { owner, snapshot } = await this.owner(token);
    const ledger = await this.c.authority.mediaEvidence(identity.id);
    if (!ledger)
      return Object.freeze({
        // A permit can commit before object_begin. Object absence cannot prove
        // that no attempt occurred or authorize redispatch.
        status: 'UNKNOWN',
        deletionAuthorized: false,
      });
    if (
      ledger.owner_hash !== sha256(owner) ||
      ledger.create_effect !== identity.effect
    )
      fail('OWNER_OR_EFFECT');
    const local = this.files.observe(identity.id);
    const fresh = await this.c.authority.mediaEvidence(identity.id);
    if (
      !isDeepStrictEqual(snapshot, await this.c.authority.snapshot()) ||
      !isDeepStrictEqual(ledger, fresh)
    )
      return Object.freeze({ status: 'UNKNOWN', deletionAuthorized: false });
    const complete =
      ledger.create_valid &&
      ledger.create_status === 'SETTLED' &&
      ledger.environment === snapshot.environment &&
      ledger.timeline_id === this.pin.timeline &&
      ledger.verified_timeline === this.pin.timeline &&
      ledger.generation === this.pin.generation &&
      ledger.verified_generation === this.pin.generation &&
      ledger.namespace === 'synthetic-m6b' &&
      ledger.bucket === 'synthetic-fixture' &&
      ledger.storage_identity === 'synthetic-m6b-files' &&
      ledger.public_name === identity.id + '.png' &&
      ledger.object_key ===
        `synthetic-m6b/${snapshot.environment}/${this.pin.timeline}/${this.pin.generation}/${identity.id}.png` &&
      ledger.content_type === 'image/png' &&
      ledger.delete_effect === null &&
      ledger.last_event === ledger.status &&
      !!ledger.events_sha256 &&
      ['STORED', 'LINKED'].includes(ledger.status) &&
      local.state === 'PRESENT' &&
      ledger.version_id === local.version &&
      ledger.sha256 === local.sha256 &&
      ledger.bytes === local.bytes;
    return Object.freeze({
      status: complete ? 'UPLOAD_RECORDED' : 'UNKNOWN',
      objectId: identity.id,
      effectId: identity.effect,
      evidenceSha256: ledger.events_sha256,
      localState: local.state,
      deletionAuthorized: false,
      referenceBindingAuthorized: false,
    });
  }
  async upload(
    token: string,
    identity: UploadIdentity,
    input: Buffer,
    phase?: (
      phase: 'permit-committed' | 'intent-committed' | 'bytes-written',
    ) => Promise<void>,
  ) {
    dataProperties(identity, ['id', 'effect']);
    const i = Object.freeze({ ...identity }),
      bytes = Buffer.from(input);
    if (
      typeof i.id !== 'string' ||
      typeof i.effect !== 'string' ||
      !IDENTITY_V4.test(i.id) ||
      !IDENTITY_V4.test(i.effect) ||
      !bytes.length ||
      bytes.length > 1024 * 1024
    )
      fail('INPUT');
    const { owner, snapshot: s } = await this.owner(token);
    const client = await this.c.connect();
    try {
      // Per-object session exclusion is acquired before C2 H0, never while holding H0.
      if (
        !(
          await client.query<{ held: boolean }>(
            'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS held',
            [i.id],
          )
        ).rows[0].held
      )
        return Object.freeze({ status: 'BUSY', deletionAuthorized: false });
      const existing = await this.c.authority.mediaEvidence(i.id);
      if (existing) {
        if (
          existing.owner_hash !== sha256(owner) ||
          existing.create_effect !== i.effect ||
          existing.sha256 !== sha256(bytes) ||
          existing.bytes !== bytes.length
        )
          fail('IDENTITY_CONFLICT');
        return await this.inspect(token, i); // retain exclusion until observation completes
      }
      if (
        s.mode !== 'OPEN' ||
        s.pending_intent_count !== '0' ||
        s.orphan_effect_count !== '0'
      )
        fail('CLOSED');
      const name = i.id + '.png',
        key = `synthetic-m6b/${s.environment}/${s.timeline_id}/${s.generation}/${name}`;
      await client.query(
        'SELECT timeline_authority.begin_file_effect($1,$2,$3,$4,$5,$6)',
        [
          s.environment,
          s.storage_identity,
          s.timeline_id,
          s.generation,
          i.effect,
          'upload-store',
        ],
      );
      await phase?.('permit-committed');
      await client.query(
        'SELECT timeline_authority.object_begin($1::jsonb,$2)',
        [
          JSON.stringify({
            id: i.id,
            publicName: name,
            environment: s.environment,
            namespace: 'synthetic-m6b',
            bucket: 'synthetic-fixture',
            storageIdentity: 'synthetic-m6b-files',
            key,
            ownerHash: sha256(owner),
            sha256: sha256(bytes),
            bytes: bytes.length,
            contentType: 'image/png',
          }),
          i.effect,
        ],
      );
      await phase?.('intent-committed');
      const observed = this.files.put(i.id, bytes);
      if (observed.state !== 'PRESENT') fail('UNCERTAIN');
      await phase?.('bytes-written');
      await client.query(
        "SELECT timeline_authority.object_record($1,$2,'STORED',$3)",
        [i.id, i.effect, observed.version],
      );
      await client.query('SELECT timeline_authority.finish_file_effect($1)', [
        i.effect,
      ]);
      return await this.inspect(token, i);
    } finally {
      await client.end().catch(() => undefined);
    }
  }
  remove() {
    return Object.freeze({
      status: 'BLOCKED_REFERENCE_EXCLUSION_REQUIRED',
      deletionAuthorized: false,
    });
  }
}
