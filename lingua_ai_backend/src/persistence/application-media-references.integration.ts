import { randomBytes, randomUUID } from 'node:crypto';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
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
  type AttachReference,
  type ExcludeReferences,
  type ReferencePhase,
} from './media-reference-coordinator.test-support';
import {
  CommitBoundaryProxy,
  waitForDatabase,
} from './coordination-fault.test-support';

jest.setTimeout(60000);
describe('M6-C real C2 upload binding, fenced PG references and cooperating exclusion', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>,
    files: SyntheticUploadFiles,
    uploader: GuardedSyntheticUpload;
  let key: string, raw: string, bearer: string, other: string;
  const coordinators: SyntheticMediaReferenceCoordinator[] = [],
    workers: ChildProcess[] = [];
  const pin = () => ({ timeline: M4B_TIMELINE, generation: '1' });
  const make = (port?: number) => {
    const c = new SyntheticMediaReferenceCoordinator(
      f.database('runtime', port),
      f.operator,
      f.authorityConfig('reader'),
      files,
      key,
      pin(),
      'synthetic-m6c-reference-only',
    );
    coordinators.push(c);
    return c;
  };
  async function image() {
    const id = newUploadIdentity();
    await uploader.upload(raw, id, Buffer.from('synthetic-reference-bytes'));
    return { objectId: id.id, createEffect: id.effect };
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
  async function start(
    action: 'attach' | 'exclude',
    request: AttachReference | ExcludeReferences,
    pause?: ReferencePhase,
  ) {
    const child = fork(
      resolve(__dirname, 'media-reference-process.test-support.ts'),
      [],
      {
        execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: {
          ...process.env,
          TS_NODE_PROJECT: '/workspace/lingua_ai_backend/tsconfig.json',
        },
      },
    );
    workers.push(child);
    child.send({
      action,
      request,
      pause,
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
  const kill = async (child: ChildProcess) => {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  };
  beforeEach(async () => {
    f = await createCoordinationFixture();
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
    bearer = ['Bearer', raw].join(' ');
    other = ['Bearer', jwt.sign({ sub: M4B_OTHER })].join(' ');
    uploader = new GuardedSyntheticUpload(
      {
        app: f.database(),
        authority: f.operator,
        connect: () => f.authorityClient('reader'),
      },
      files,
      key,
      pin(),
      'synthetic-m6b-upload-only',
    );
  });
  afterEach(async () => {
    for (const c of workers.splice(0))
      if (c.exitCode === null && c.signalCode === null) await kill(c);
    await Promise.all(coordinators.splice(0).map((c) => c.close()));
    await f?.dispose();
  });
  test('durable object/public URL/owner/version bind to one PG reference and permanent replay receipt', async () => {
    const i = await image(),
      p = await post(),
      q = { ...i, postId: p._id, expectedRevision: 0, operationId: 'bind:one' };
    const refs = make(),
      a = await refs.attach(bearer, q),
      b = await make().attach(bearer, q);
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      _id: p._id,
      imageUrl: '/uploads/community/' + i.objectId + '.png',
      revision: 1,
    });
    expect(
      (
        await f.appRoot.query(
          'SELECT image_url FROM lc_app.community_posts WHERE id=$1',
          [p._id],
        )
      ).rows,
    ).toEqual([{ image_url: '/uploads/community/' + i.objectId + '.png' }]);
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM lc_app.mutation_receipts WHERE operation_type='community-update'",
        )
      ).rows[0].n,
    ).toBe(1);
    expect(files.observe(i.objectId).state).toBe('PRESENT');
  });
  test('object ownership and post ownership are separately enforced', async () => {
    const i = await image(),
      own = await post(),
      foreign = await post(M4B_OTHER),
      refs = make();
    await expect(
      refs.attach(other, {
        ...i,
        postId: foreign._id,
        expectedRevision: 0,
        operationId: 'bind:other',
      }),
    ).rejects.toMatchObject({ code: 'OBJECT_OWNER_OR_EFFECT' });
    await expect(
      refs.attach(bearer, {
        ...i,
        postId: foreign._id,
        expectedRevision: 0,
        operationId: 'bind:foreign-post',
      }),
    ).rejects.toMatchObject({ code: 'POST_OWNER' });
    await expect(
      refs.attach('bad', {
        ...i,
        postId: own._id,
        expectedRevision: 0,
        operationId: 'bind:bad',
      }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION' });
  });
  test('same bytes under another object identity cannot hijack an existing replay key', async () => {
    const a = await image(),
      b = await image(),
      p = await post(),
      refs = make();
    await refs.attach(bearer, {
      ...a,
      postId: p._id,
      expectedRevision: 0,
      operationId: 'bind:identity',
    });
    await expect(
      refs.attach(bearer, {
        ...b,
        postId: p._id,
        expectedRevision: 0,
        operationId: 'bind:identity',
      }),
    ).rejects.toMatchObject({ code: 'OBJECT_REPLAY_CONFLICT' });
  });
  test('a referenced object cannot be excluded', async () => {
    const i = await image(),
      p = await post(),
      refs = make();
    await refs.attach(bearer, {
      ...i,
      postId: p._id,
      expectedRevision: 0,
      operationId: 'bind:ref',
    });
    await expect(
      refs.exclude(bearer, { ...i, operationId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'REFERENCE_EXISTS' });
    expect((await f.operator.mediaEvidence(i.objectId))?.status).toBe('STORED');
    expect(files.observe(i.objectId).state).toBe('PRESENT');
  });
  test('an unexpected legacy reference owned by another user still prevents exclusion', async () => {
    const i = await image(),
      p = await post(M4B_OTHER),
      refs = make();
    await f.appRoot.query(
      'UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2',
      ['/uploads/community/' + i.objectId + '.png', p._id],
    );
    await expect(
      refs.exclude(bearer, { ...i, operationId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'REFERENCE_EXISTS' });
    expect((await f.operator.mediaEvidence(i.objectId))?.status).toBe('STORED');
    expect(files.observe(i.objectId).state).toBe('PRESENT');
  });
  test('zero-reference exclusion is durable/idempotent and prevents later cooperating insertion', async () => {
    const i = await image(),
      p = await post(),
      q = { ...i, operationId: randomUUID() },
      refs = make();
    const a = await refs.exclude(bearer, q),
      before = await f.operator.mediaEvidence(i.objectId);
    expect(a).toMatchObject({
      status: 'COOPERATING_REFERENCES_EXCLUDED',
      deletionAuthorized: false,
      allWritersVerified: false,
    });
    expect(await make().exclude(bearer, q)).toEqual(a);
    expect(await f.operator.mediaEvidence(i.objectId)).toEqual(before);
    await expect(
      refs.attach(bearer, {
        ...i,
        postId: p._id,
        expectedRevision: 0,
        operationId: 'late:link',
      }),
    ).rejects.toMatchObject({ code: 'REFERENCE_EXCLUDED' });
    expect(files.observe(i.objectId).state).toBe('PRESENT');
  });
  test('negative control: arbitrary legacy SQL can bypass cooperating exclusion, so deletion remains disabled', async () => {
    const i = await image(),
      p = await post(),
      refs = make();
    await refs.exclude(bearer, { ...i, operationId: randomUUID() });
    await f.appRoot.query(
      'UPDATE lc_app.community_posts SET image_url=$1 WHERE id=$2',
      ['/uploads/community/' + i.objectId + '.png', p._id],
    );
    expect(uploader.remove().deletionAuthorized).toBe(false);
    await expect(
      refs.exclude(bearer, { ...i, operationId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'REFERENCE_EXISTS' });
    expect(files.observe(i.objectId).state).toBe('PRESENT');
  });
  test.each(['attach', 'exclude'] as const)(
    'separate-process %s wins A0 before its competing operation',
    async (action) => {
      const i = await image(),
        p = await post(),
        attach = {
          ...i,
          postId: p._id,
          expectedRevision: 0,
          operationId: 'race:attach',
        },
        exclude = { ...i, operationId: randomUUID() };
      const child = await start(
        action,
        action === 'attach' ? attach : exclude,
        'locked',
      );
      child.send('GO');
      expect((await once(child, 'message'))[0]).toEqual({
        event: 'PHASE',
        phase: 'locked',
      });
      const refs = make(),
        competing =
          action === 'attach'
            ? refs.exclude(bearer, exclude)
            : refs.attach(bearer, attach);
      const checked = expect(competing).rejects.toMatchObject({
        code: action === 'attach' ? 'REFERENCE_EXISTS' : 'REFERENCE_EXCLUDED',
      });
      await waitForDatabase(
        async () =>
          !!(
            await f.appRoot.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
            )
          ).rowCount,
      );
      const result = once(child, 'message');
      child.send('RESUME');
      expect((await result)[0]).toHaveProperty('event', 'RESULT');
      await checked;
      expect(files.observe(i.objectId).state).toBe('PRESENT');
    },
  );
  test('process crash after PG reference COMMIT before delivery replays without relinking or lost evidence', async () => {
    const i = await image(),
      p = await post(),
      q = {
        ...i,
        postId: p._id,
        expectedRevision: 0,
        operationId: 'crash:committed',
      };
    const child = await start('attach', q, 'committed');
    child.send('GO');
    expect((await once(child, 'message'))[0]).toEqual({
      event: 'PHASE',
      phase: 'committed',
    });
    await kill(child);
    const receipt = await f.appRoot.query<{ result: unknown }>(
      'SELECT result FROM lc_app.mutation_receipts WHERE operation_id=$1',
      [q.operationId],
    );
    expect(await make().attach(bearer, q)).toEqual(receipt.rows[0].result);
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.community_posts WHERE image_url=$1',
          ['/uploads/community/' + i.objectId + '.png'],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  test('real lost PG COMMIT acknowledgement fails unknown; fresh retry reads the committed receipt', async () => {
    const i = await image(),
      p = await post(),
      q = {
        ...i,
        postId: p._id,
        expectedRevision: 0,
        operationId: 'lost:commit',
      };
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    try {
      await expect(
        make(port).attach(bearer, q, (phase) => {
          if (phase === 'reference-written') proxy.arm();
          return Promise.resolve();
        }),
      ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
      expect(await make().attach(bearer, q)).toMatchObject({
        imageUrl: '/uploads/community/' + i.objectId + '.png',
      });
    } finally {
      await proxy.close();
    }
  });
  test.each(['exclusion-permit', 'excluded'] as const)(
    'process crash at %s retains conservative durable state across restart',
    async (pause) => {
      const i = await image(),
        p = await post(),
        q = { ...i, operationId: randomUUID() },
        child = await start('exclude', q, pause);
      child.send('GO');
      expect((await once(child, 'message'))[0]).toEqual({
        event: 'PHASE',
        phase: pause,
      });
      await kill(child);
      await waitForDatabase(
        async () =>
          !(
            await f.appRoot.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name='language-coach-app-foundation' AND state<>'idle'",
            )
          ).rowCount,
      );
      if (pause === 'exclusion-permit') {
        await waitForDatabase(
          async () => (await f.reader.snapshot()).orphan_effect_count === '1',
        );
        await expect(
          make().attach(bearer, {
            ...i,
            postId: p._id,
            expectedRevision: 0,
            operationId: 'orphan:block',
          }),
        ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
      } else {
        expect((await make().exclude(bearer, q)).status).toBe(
          'COOPERATING_REFERENCES_EXCLUDED',
        );
        await expect(
          make().attach(bearer, {
            ...i,
            postId: p._id,
            expectedRevision: 0,
            operationId: 'excluded:block',
          }),
        ).rejects.toMatchObject({ code: 'REFERENCE_EXCLUDED' });
      }
      expect(files.observe(i.objectId).state).toBe('PRESENT');
      expect(uploader.remove().deletionAuthorized).toBe(false);
    },
  );
  test('a primed separate process rejects a stale writer after CLOSE', async () => {
    const i = await image(),
      p = await post(),
      q = {
        ...i,
        postId: p._id,
        expectedRevision: 0,
        operationId: 'closed:writer',
      },
      child = await start('attach', q);
    await f.coordinator.close(await f.plan());
    const result = once(child, 'message');
    child.send('GO');
    expect((await result)[0]).toMatchObject({
      event: 'ERROR',
      code: 'AUTHORITY_CLOSED',
    });
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.mutation_receipts WHERE operation_id=$1',
          [q.operationId],
        )
      ).rows[0].n,
    ).toBe(0);
  });
  test('wrong store and namespace corruption cannot create a reference', async () => {
    const i = await image(),
      p = await post(),
      refs = make();
    const otherStore = await createCoordinationFixture();
    const foreign = new SyntheticMediaReferenceCoordinator(
      otherStore.database(),
      f.operator,
      f.authorityConfig('reader'),
      files,
      key,
      pin(),
      'synthetic-m6c-reference-only',
    );
    try {
      await expect(
        foreign.attach(bearer, {
          ...i,
          postId: p._id,
          expectedRevision: 0,
          operationId: 'store:wrong',
        }),
      ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    } finally {
      await foreign.close();
      await otherStore.dispose();
    }
    await f.authorityRoot.query(
      "UPDATE timeline_authority.objects SET object_key='wrong/namespace' WHERE id=$1",
      [i.objectId],
    );
    await expect(
      refs.attach(bearer, {
        ...i,
        postId: p._id,
        expectedRevision: 0,
        operationId: 'namespace:wrong',
      }),
    ).rejects.toMatchObject({ code: 'EVIDENCE_UNKNOWN' });
  });
  test('SELF-REVIEW: unbranded observation/storage implementations cannot authorize references', () => {
    expect(
      () =>
        new SyntheticMediaReferenceCoordinator(
          f.database(),
          f.operator,
          f.authorityConfig('reader'),
          {} as SyntheticUploadFiles,
          key,
          pin(),
          'synthetic-m6c-reference-only',
        ),
    ).toThrow();
  });
});
