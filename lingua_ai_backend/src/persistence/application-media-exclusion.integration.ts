import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import {
  createCoordinationFixture,
  M4B_OWNER,
  M4B_OTHER,
  M4B_TIMELINE,
} from './coordination-test-support';
import {
  GuardedSyntheticUpload,
  SyntheticUploadFiles,
  newUploadIdentity,
} from './guarded-upload.test-support';
import {
  SyntheticMediaReferenceCoordinator,
  type ExcludeReferences,
  type ReferencePhase,
} from './media-reference-coordinator.test-support';
import {
  CommitBoundaryProxy,
  waitForDatabase,
} from './coordination-fault.test-support';
import {
  loadMediaExclusion,
  migrateMediaExclusion,
  verifyMediaExclusionSchema,
} from './media-exclusion-schema';
import { verifyCoordinationSchema } from './coordination-migrations';

jest.setTimeout(60000);
describe('M6-E SQL-enforced inactive media reference exclusion; deletion DISABLED', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>,
    files: SyntheticUploadFiles,
    key: string,
    raw: string,
    bearer: string,
    other: string,
    uploader: GuardedSyntheticUpload;
  const coordinators: SyntheticMediaReferenceCoordinator[] = [],
    workers: ChildProcess[] = [];
  const make = (port?: number) => {
    const c = new SyntheticMediaReferenceCoordinator(
      f.database('runtime', port),
      f.operator,
      f.authorityConfig('reader'),
      files,
      key,
      { timeline: M4B_TIMELINE, generation: '1' },
      'synthetic-m6e-sql-exclusion-only',
    );
    coordinators.push(c);
    return c;
  };
  const kill = async (child: ChildProcess) => {
    const done = once(child, 'exit');
    child.kill('SIGKILL');
    await done;
  };
  async function image() {
    const id = newUploadIdentity();
    await uploader.upload(
      raw,
      id,
      Buffer.from('M6-E retained synthetic bytes'),
    );
    return {
      objectId: id.id,
      createEffect: id.effect,
      operationId: randomUUID(),
    };
  }
  async function post(owner = M4B_OWNER) {
    return (await f.repositories.transactions.run(
      await f.repositories.transactions.admit(owner),
      (tx) =>
        f.repositories.community(
          tx,
          {
            type: 'community-create',
            learningLanguage: 'en',
            text: 'Retained text',
          },
          randomUUID(),
        ),
    )) as { _id: string; revision: number };
  }
  const url = (id: string) => '/uploads/community/' + id + '.png';
  async function start(q: ExcludeReferences, pause: ReferencePhase) {
    const child = fork(
      resolve(__dirname, 'media-reference-process.test-support.ts'),
      [],
      {
        execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { ...process.env },
      },
    );
    workers.push(child);
    child.send({
      action: 'exclude',
      request: q,
      pause,
      exclusion: 'synthetic-m6e-sql-exclusion-only',
      appName: f.appName,
      authorityName: f.authorityName,
      instance: f.appIdentity.databaseInstanceId,
      root: files.root,
      key,
      bearer,
    });
    expect((await once(child, 'message'))[0]).toEqual({ event: 'READY' });
    return child;
  }
  beforeEach(async () => {
    f = await createCoordinationFixture('synthetic-m6e-media-only');
    await f.authorityRoot.query(
      'INSERT INTO timeline_authority.object_binding VALUES(true,$1,$2,$3,$4)',
      [
        'synthetic-m4b',
        'synthetic-m6b',
        'synthetic-fixture',
        'synthetic-m6b-files',
      ],
    );
    files = SyntheticUploadFiles.create('/evidence');
    key = randomBytes(64).toString('base64');
    const jwt = new JwtService({
      secret: key,
      signOptions: { expiresIn: '1h', algorithm: 'HS256' },
    });
    raw = jwt.sign({ sub: M4B_OWNER });
    bearer = 'Bearer ' + raw;
    other = 'Bearer ' + jwt.sign({ sub: M4B_OTHER });
    uploader = new GuardedSyntheticUpload(
      {
        app: f.database(),
        authority: f.operator,
        connect: () => f.authorityClient('reader'),
      },
      files,
      key,
      { timeline: M4B_TIMELINE, generation: '1' },
      'synthetic-m6b-upload-only',
      'm6e-media',
    );
  });
  afterEach(async () => {
    for (const c of workers.splice(0))
      if (c.exitCode === null && c.signalCode === null) await kill(c);
    await Promise.all(coordinators.splice(0).map((c) => c.close()));
    await f?.dispose();
  });
  test('sealed opt-in schema rejects the baseline profile; predecessor manifests stay unchanged', async () => {
    await f.appMigrator.query('BEGIN');
    await f.appMigrator.query('SET LOCAL ROLE lc_app_owner');
    await verifyMediaExclusionSchema(f.appMigrator, f.appConfig('migrator'));
    await expect(
      verifyCoordinationSchema(
        f.appMigrator,
        'application',
        f.appConfig('migrator'),
      ),
    ).rejects.toMatchObject({ category: 'SCHEMA_MISMATCH' });
    await f.appMigrator.query('ROLLBACK');
    await migrateMediaExclusion(
      f.appMigrator,
      f.appConfig('migrator'),
      'synthetic-m6e-media-only',
    );
    expect(loadMediaExclusion().manifest.format).toBe(
      'LC-M6E-INACTIVE-MEDIA-1',
    );
  });
  test('durable identity, exact replay and ordinary SQL reference exclusion survive reconstruction', async () => {
    const q = await image(),
      p = await post();
    const result = await make().exclude(bearer, q);
    expect(result).toMatchObject({
      status: 'DATABASE_REFERENCES_EXCLUDED',
      guardDurable: true,
      deletionAuthorized: false,
      allWritersVerified: false,
      deletionActuator: 'DISABLED',
    });
    expect(await make().exclude(bearer, q)).toEqual(result);
    const sql = await f.appClient();
    await expect(
      sql.query('UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2', [
        url(q.objectId),
        p._id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    expect(files.observe(q.objectId).state).toBe('PRESENT');
    await expect(
      make().exclude(bearer, { ...q, operationId: randomUUID() }),
    ).rejects.toBeDefined();
  });
  test('cross-owner and unauthenticated attempts cannot create exclusion evidence', async () => {
    const q = await image();
    await expect(make().exclude(other, q)).rejects.toMatchObject({
      code: 'OBJECT_OWNER_OR_EFFECT',
    });
    await expect(make().exclude('invalid', q)).rejects.toMatchObject({
      code: 'AUTHENTICATION',
    });
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.media_reference_exclusions'))
        .rowCount,
    ).toBe(0);
  });
  test('a live reference blocks exclusion regardless of reference owner', async () => {
    const q = await image(),
      p = await post(M4B_OTHER);
    await f.appRoot.query(
      'UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2',
      [url(q.objectId), p._id],
    );
    await expect(make().exclude(bearer, q)).rejects.toMatchObject({
      code: 'REFERENCE_EXISTS',
    });
  });
  test('immutable receipt-only and nested historical references also block exclusion', async () => {
    const q = await image(),
      p = await post();
    await make().attach(bearer, {
      ...q,
      postId: p._id,
      expectedRevision: 0,
      operationId: randomUUID(),
    });
    await f.appRoot.query(
      'UPDATE lc_app.community_posts SET image_url=NULL WHERE id=$1',
      [p._id],
    );
    await expect(make().exclude(bearer, q)).rejects.toMatchObject({
      code: 'REFERENCE_EXISTS',
    });
  });
  test('raw receipt creation cannot reintroduce an excluded public URL', async () => {
    const q = await image();
    await make().exclude(bearer, q);
    const c = await f.appClient();
    await expect(
      c.query(
        `INSERT INTO lc_app.mutation_receipts(id,user_id,operation_type,operation_id,request_hash,data_timeline_id,result)
      VALUES($6,$1,'community-create',$2,$3,$4,$5)`,
        [
          M4B_OWNER,
          randomUUID(),
          'a'.repeat(64),
          M4B_TIMELINE,
          JSON.stringify({ nested: { imageUrl: url(q.objectId) } }),
          randomBytes(12).toString('hex'),
        ],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  test.each(['REPEATABLE READ', 'SERIALIZABLE'])(
    'stale %s writers cannot miss a committed exclusion',
    async (isolation) => {
      const q = await image(),
        p = await post(),
        c = await f.appClient();
      await c.query('BEGIN ISOLATION LEVEL ' + isolation);
      await c.query('SELECT 1 FROM lc_app.community_posts');
      await make().exclude(bearer, q);
      await expect(
        c.query('UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2', [
          url(q.objectId),
          p._id,
        ]),
      ).rejects.toMatchObject({ code: '40001' });
      await c.query('ROLLBACK');
    },
  );
  test('reference-first raw transaction makes exclusion wait, then refuse on current committed state', async () => {
    const q = await image(),
      p = await post(),
      c = await f.appClient();
    await c.query('BEGIN');
    await c.query(
      'UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2',
      [url(q.objectId), p._id],
    );
    const waiting = make()
      .exclude(bearer, q)
      .then(
        () => ({ ok: true }),
        () => ({ ok: false }),
      );
    await waitForDatabase(
      async () =>
        (
          await f.appRoot.query<{ ready: boolean }>(
            `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%m6e_exclude_media%') AS ready`,
          )
        ).rows[0].ready,
    );
    await c.query('COMMIT');
    expect(await waiting).toEqual({ ok: false });
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.media_reference_exclusions'))
        .rowCount,
    ).toBe(0);
  });
  test('exclusion-first independent worker blocks new raw references until durable guard commits', async () => {
    const q = await image(),
      p = await post(),
      child = await start(q, 'database-excluded');
    child.send('go');
    expect((await once(child, 'message'))[0]).toMatchObject({
      event: 'PHASE',
      phase: 'database-excluded',
    });
    const c = await f.appClient();
    const writing = c
      .query('UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2', [
        url(q.objectId),
        p._id,
      ])
      .then(
        () => ({ ok: true }),
        () => ({ ok: false }),
      );
    await waitForDatabase(
      async () =>
        (
          await f.appRoot.query<{ ready: boolean }>(
            `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'UPDATE lc_app.community_posts%') AS ready`,
          )
        ).rows[0].ready,
    );
    const done = once(child, 'message');
    child.send('continue');
    expect((await done)[0]).toMatchObject({
      event: 'RESULT',
      result: { guardDurable: true },
    });
    expect(await writing).toEqual({ ok: false });
  });
  test.each(['database-excluded', 'exclusion-permit', 'excluded'] as const)(
    'crash at %s never invents durable deletion eligibility',
    async (phase) => {
      const q = await image(),
        child = await start(q, phase);
      child.send('go');
      expect((await once(child, 'message'))[0]).toMatchObject({
        event: 'PHASE',
        phase,
      });
      await kill(child);
      expect(files.observe(q.objectId).state).toBe('PRESENT');
      expect(
        (
          await f.appRoot.query(
            'SELECT 1 FROM lc_app.media_reference_exclusions',
          )
        ).rowCount,
      ).toBe(0);
      if (phase === 'exclusion-permit')
        await expect(make().exclude(bearer, q)).rejects.toBeDefined();
      else
        expect(await make().exclude(bearer, q)).toMatchObject({
          guardDurable: true,
          deletionAuthorized: false,
        });
    },
  );
  test('lost application COMMIT response returns UNKNOWN; replay inspects durable exclusion', async () => {
    const q = await image(),
      proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      await expect(
        make(port).exclude(bearer, q, (phase) => {
          if (phase === 'database-excluded') proxy.arm();
          return Promise.resolve();
        }),
      ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
      expect(await make().exclude(bearer, q)).toMatchObject({
        guardDurable: true,
        deletionAuthorized: false,
      });
    } finally {
      await proxy.close();
    }
  });
  test('process crash after exclusion COMMIT retains the guard and exact replay without delivery', async () => {
    const q = await image(),
      p = await post(),
      child = await start(q, 'exclusion-committed');
    child.send('go');
    expect((await once(child, 'message'))[0]).toEqual({
      event: 'PHASE',
      phase: 'exclusion-committed',
    });
    const before = (
      await f.appRoot.query('SELECT * FROM lc_app.media_reference_exclusions')
    ).rows;
    expect(before).toHaveLength(1);
    await kill(child);
    const sql = await f.appClient();
    await expect(
      sql.query('UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2', [
        url(q.objectId),
        p._id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await make().exclude(bearer, q)).toMatchObject({
      guardDurable: true,
      deletionAuthorized: false,
      deletionActuator: 'DISABLED',
    });
    expect(
      (await f.appRoot.query('SELECT * FROM lc_app.media_reference_exclusions'))
        .rows,
    ).toEqual(before);
    expect(files.observe(q.objectId).state).toBe('PRESENT');
  });
  test.each([
    ['sha256', 'a'.repeat(64)],
    ['bytes', 1],
    ['version_id', 'wrong-version'],
    ['owner_hash', 'b'.repeat(64)],
    ['public_name', 'ffffffff-ffff-4fff-8fff-ffffffffffff.png'],
    ['content_type', 'image/webp'],
  ] as const)(
    'contradictory %s evidence never creates exclusion or a deletion effect',
    async (field, value) => {
      const q = await image();
      await f.authorityRoot.query(
        `UPDATE timeline_authority.objects SET ${field}=$1 WHERE id=$2`,
        [value, q.objectId],
      );
      await expect(make().exclude(bearer, q)).rejects.toBeDefined();
      expect(
        (
          await f.appRoot.query(
            'SELECT 1 FROM lc_app.media_reference_exclusions',
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await f.authorityRoot.query<{ delete_effect: string | null }>(
            'SELECT delete_effect FROM timeline_authority.objects WHERE id=$1',
            [q.objectId],
          )
        ).rows[0].delete_effect,
      ).toBeNull();
      expect(files.observe(q.objectId).state).toBe('PRESENT');
    },
  );
  test('CLOSE and contradictory object journals refuse before claiming eligibility', async () => {
    const q = await image();
    await f.authorityRoot.query(
      'UPDATE timeline_authority.objects SET object_key=$1 WHERE id=$2',
      ['wrong/namespace', q.objectId],
    );
    await expect(make().exclude(bearer, q)).rejects.toBeDefined();
    await f.coordinator.close(await f.plan());
    await expect(make().exclude(bearer, q)).rejects.toBeDefined();
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.media_reference_exclusions'))
        .rowCount,
    ).toBe(0);
  });
  test('runtime cannot mutate exclusion history or disable enforcement; privileged bypass remains an external blocker', async () => {
    const q = await image(),
      p = await post();
    await make().exclude(bearer, q);
    const c = await f.appClient();
    for (const statement of [
      'DELETE FROM lc_app.media_reference_exclusions',
      'UPDATE lc_app.media_reference_gate SET revision=0',
      'ALTER TABLE lc_app.community_posts DISABLE TRIGGER m6e_media_post_reference',
      "SET session_replication_role='replica'",
    ])
      await expect(c.query(statement)).rejects.toMatchObject({ code: '42501' });
    await f.appRoot.query(
      'ALTER TABLE lc_app.community_posts DISABLE TRIGGER m6e_media_post_reference',
    );
    await f.appRoot.query(
      'UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2',
      [url(q.objectId), p._id],
    );
    await expect(make().exclude(bearer, q)).rejects.toMatchObject({
      category: 'SCHEMA_MISMATCH',
    });
    expect(files.observe(q.objectId).state).toBe('PRESENT');
  });
  test('competing same-operation workers converge; a different operation cannot replace evidence', async () => {
    const q = await image();
    const results = await Promise.all([
      make().exclude(bearer, q),
      make().exclude(bearer, q),
    ]);
    expect(results[0]).toEqual(results[1]);
    await expect(
      make().exclude(bearer, { ...q, operationId: randomUUID() }),
    ).rejects.toBeDefined();
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.media_reference_exclusions'))
        .rowCount,
    ).toBe(1);
  });
  test('gate timeout rolls back before authority effects; same identity recovers after release', async () => {
    const q = await image();
    await f.appRoot.query('BEGIN');
    await f.appRoot.query(
      'UPDATE lc_app.media_reference_gate SET revision=revision+1',
    );
    try {
      await expect(make().exclude(bearer, q)).rejects.toMatchObject({
        category: 'TIMEOUT',
      });
    } finally {
      await f.appRoot.query('ROLLBACK');
    }
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.media_reference_exclusions'))
        .rowCount,
    ).toBe(0);
    expect(await make().exclude(bearer, q)).toMatchObject({
      guardDurable: true,
    });
  });
  test('CLOSE while a worker holds the database guard suppresses eligibility and rolls back', async () => {
    const q = await image(),
      child = await start(q, 'database-excluded');
    child.send('go');
    expect((await once(child, 'message'))[0]).toMatchObject({ event: 'PHASE' });
    await f.coordinator.begin(await f.plan());
    const done = once(child, 'message');
    child.send('continue');
    expect((await done)[0]).toMatchObject({ event: 'ERROR' });
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.media_reference_exclusions'))
        .rowCount,
    ).toBe(0);
    expect(files.observe(q.objectId).state).toBe('PRESENT');
  });
  test('nested receipt-only evidence blocks exclusion even without any post image', async () => {
    const q = await image();
    await f.appRoot.query(
      `INSERT INTO lc_app.mutation_receipts(id,user_id,operation_type,operation_id,request_hash,data_timeline_id,result)
      VALUES($6,$1,'community-create',$2,$3,$4,$5)`,
      [
        M4B_OWNER,
        randomUUID(),
        'b'.repeat(64),
        M4B_TIMELINE,
        JSON.stringify({ history: [{ imageUrl: url(q.objectId) }] }),
        randomBytes(12).toString('hex'),
      ],
    );
    await expect(make().exclude(bearer, q)).rejects.toMatchObject({
      code: 'REFERENCE_EXISTS',
    });
  });
  test('ALWAYS trigger also protects replica-mode and MERGE reference writes', async () => {
    const q = await image(),
      p = await post();
    await make().exclude(bearer, q);
    await f.appRoot.query("SET session_replication_role='replica'");
    try {
      await expect(
        f.appRoot.query(
          'UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2',
          [url(q.objectId), p._id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await f.appRoot.query("SET session_replication_role='origin'");
    }
    const c = await f.appClient();
    await expect(
      c.query(
        'MERGE INTO lc_app.community_posts p USING (SELECT $1::text id) s ON p.id=s.id WHEN MATCHED THEN UPDATE SET image_url=$2',
        [p._id, url(q.objectId)],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  test('direct SQL exclusion refuses another store binding and preserves the existing request', async () => {
    const q = await image();
    await make().exclude(bearer, q);
    const row = (
      await f.appRoot.query<{ request: Record<string, unknown> }>(
        'SELECT request FROM lc_app.media_reference_exclusions',
      )
    ).rows[0].request;
    const c = await f.appClient();
    await expect(
      c.query('SELECT lc_app.m6e_exclude_media($1::jsonb)', [
        JSON.stringify({ ...row, appDatabaseInstanceId: randomUUID() }),
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    expect(
      (
        await f.appRoot.query<{ request: Record<string, unknown> }>(
          'SELECT request FROM lc_app.media_reference_exclusions',
        )
      ).rows[0].request,
    ).toEqual(row);
  });
  test('contradictory deletion-effect journal evidence refuses replay eligibility', async () => {
    const q = await image();
    await make().exclude(bearer, q);
    await f.authorityRoot.query(
      'UPDATE timeline_authority.objects SET delete_effect=create_effect WHERE id=$1',
      [q.objectId],
    );
    expect((await f.operator.mediaEvidence(q.objectId))!.delete_valid).toBe(
      false,
    );
    await expect(make().exclude(bearer, q)).rejects.toMatchObject({
      code: 'EVIDENCE_UNKNOWN',
    });
    expect(files.observe(q.objectId).state).toBe('PRESENT');
  });
});
