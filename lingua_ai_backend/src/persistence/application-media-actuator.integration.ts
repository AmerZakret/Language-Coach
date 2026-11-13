import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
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
import { waitForDatabase } from './coordination-fault.test-support';

jest.setTimeout(60000);
describe('M6-B guarded synthetic upload execution and retained crash evidence', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>,
    files: SyntheticUploadFiles;
  let actuator: GuardedSyntheticUpload,
    key: string,
    token: string,
    other: string;
  const bytes = Buffer.from('synthetic-upload-bytes');
  const make = (store = files) =>
    new GuardedSyntheticUpload(
      {
        app: f.database(),
        authority: f.operator,
        connect: () => f.authorityClient('reader'),
      },
      store,
      key,
      { timeline: M4B_TIMELINE, generation: '1' },
      'synthetic-m6b-upload-only',
    );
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
      signOptions: { algorithm: 'HS256', expiresIn: '1h' },
    });
    token = jwt.sign({ sub: M4B_OWNER });
    other = jwt.sign({ sub: M4B_OTHER });
    actuator = make();
  });
  afterEach(async () => {
    await f?.dispose();
  });
  test('durable C2 intent, exact immutable bytes/version and settled upload replay survive reconstruction', async () => {
    const id = newUploadIdentity();
    expect((await actuator.upload(token, id, bytes)).status).toBe(
      'UPLOAD_RECORDED',
    );
    const before = await f.operator.mediaEvidence(id.id);
    const a = await actuator.upload(token, id, bytes),
      b = await make(new SyntheticUploadFiles(files.root)).upload(
        token,
        id,
        bytes,
      );
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      status: 'UPLOAD_RECORDED',
      deletionAuthorized: false,
      referenceBindingAuthorized: false,
    });
    expect(await f.operator.mediaEvidence(id.id)).toEqual(before);
    expect(readFileSync(join(files.root, id.id + '.blob'))).toEqual(bytes);
  });
  test('different owner, payload or effect cannot reuse a durable object identity', async () => {
    const id = newUploadIdentity();
    await actuator.upload(token, id, bytes);
    await expect(actuator.upload(other, id, bytes)).rejects.toThrow(
      'IDENTITY_CONFLICT',
    );
    await expect(
      actuator.upload(token, id, Buffer.from('changed')),
    ).rejects.toThrow('IDENTITY_CONFLICT');
    await expect(
      actuator.inspect(token, { ...id, effect: newUploadIdentity().effect }),
    ).rejects.toThrow('OWNER_OR_EFFECT');
  });
  test('bad JWT and missing principal cannot create a durable intent', async () => {
    const id = newUploadIdentity();
    await expect(actuator.upload('bad', id, bytes)).rejects.toThrow(
      'AUTHENTICATION',
    );
    const missing = new JwtService({ secret: key }).sign({
      sub: 'ffffffffffffffffffffffff',
    });
    await expect(actuator.upload(missing, id, bytes)).rejects.toThrow(
      'AUTHENTICATION',
    );
    expect(await f.operator.mediaEvidence(id.id)).toBeNull();
  });
  test('partial storage evidence and corruption remain UNKNOWN, never overwritten or successful', async () => {
    const id = newUploadIdentity();
    await actuator.upload(token, id, bytes);
    const blob = join(files.root, id.id + '.blob');
    writeFileSync(blob, 'corrupt-synthetic-bytes');
    expect((await actuator.upload(token, id, bytes)).status).toBe('UNKNOWN');
    expect(readFileSync(blob, 'utf8')).toBe('corrupt-synthetic-bytes');
    expect(files.observe(id.id).state).toBe('UNKNOWN');
  });
  test('concurrent same-object execution dispatches once, competitors observe BUSY or settled evidence', async () => {
    const id = newUploadIdentity();
    const results = await Promise.all([
      actuator.upload(token, id, bytes),
      make().upload(token, id, bytes),
    ]);
    expect(results.some((r) => r.status === 'UPLOAD_RECORDED')).toBe(true);
    expect(
      results.every((r) => ['UPLOAD_RECORDED', 'BUSY'].includes(r.status)),
    ).toBe(true);
    expect(
      (
        await f.authorityRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM timeline_authority.file_effects',
        )
      ).rows[0].n,
    ).toBe(1);
  });
  test.each(['permit-committed', 'intent-committed', 'bytes-written'] as const)(
    'actual process crash at %s never redispatches uncertain upload',
    async (pause) => {
      const id = newUploadIdentity();
      let worker: ChildProcess | undefined;
      try {
        worker = fork(
          resolve(__dirname, 'upload-process.test-support.ts'),
          [],
          {
            execArgv: [
              '-r',
              require.resolve('ts-node/register/transpile-only'),
            ],
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            env: {
              ...process.env,
              TS_NODE_PROJECT: '/workspace/lingua_ai_backend/tsconfig.json',
            },
          },
        );
        const reached = Promise.race([
          once(worker, 'message'),
          once(worker, 'exit').then(() => {
            throw Error('EARLY_WORKER_EXIT');
          }),
        ]);
        worker.send({
          appName: f.appName,
          authorityName: f.authorityName,
          instance: f.appIdentity.databaseInstanceId,
          root: files.root,
          token,
          key,
          identity: id,
          pause,
        });
        expect((await reached)[0]).toEqual({ event: 'PHASE', phase: pause });
        const exited = once(worker, 'exit');
        worker.kill('SIGKILL');
        await exited;
        await waitForDatabase(
          async () => (await f.reader.snapshot()).orphan_effect_count === '1',
        );
        const recovered = make(new SyntheticUploadFiles(files.root));
        const before = await f.operator.mediaEvidence(id.id);
        expect((await recovered.inspect(token, id)).status).toBe('UNKNOWN');
        if (pause === 'permit-committed')
          await expect(recovered.upload(token, id, bytes)).rejects.toThrow(
            'CLOSED',
          );
        else
          expect((await recovered.upload(token, id, bytes)).status).toBe(
            'UNKNOWN',
          );
        expect(await f.operator.mediaEvidence(id.id)).toEqual(before);
        expect(files.observe(id.id).state).toBe(
          pause === 'bytes-written' ? 'PRESENT' : 'ABSENT',
        );
      } finally {
        if (worker && worker.exitCode === null && worker.signalCode === null)
          worker.kill('SIGKILL');
      }
    },
  );
  test('CLOSE denies new uploads before bytes or object intent are created', async () => {
    await f.coordinator.close(await f.plan());
    const id = newUploadIdentity();
    await expect(actuator.upload(token, id, bytes)).rejects.toThrow('CLOSED');
    expect(files.observe(id.id).state).toBe('ABSENT');
    expect(await f.operator.mediaEvidence(id.id)).toBeNull();
  });
  test('absence, concurrent references and uncertain deletion never authorize a delete actuator', async () => {
    const id = newUploadIdentity();
    await actuator.upload(token, id, bytes);
    expect(actuator.remove()).toMatchObject({
      status: 'BLOCKED_REFERENCE_EXCLUSION_REQUIRED',
      deletionAuthorized: false,
    });
    await f.appRoot.query(
      "INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,body_text,image_url) VALUES('777777777777777777777777',$1,'One','en','reference',$2)",
      [M4B_OWNER, '/uploads/community/' + id.id + '.png'],
    );
    expect(make().remove().deletionAuthorized).toBe(false);
    expect(files.observe(id.id).state).toBe('PRESENT');
  });
  test.each(['object_key', 'status'])(
    'SELF-REVIEW: contradictory %s cannot produce upload success',
    async (field) => {
      const id = newUploadIdentity();
      await actuator.upload(token, id, bytes);
      if (field === 'object_key')
        await f.authorityRoot.query(
          "UPDATE timeline_authority.objects SET object_key='synthetic-wrong-key' WHERE id=$1",
          [id.id],
        );
      else
        await f.authorityRoot.query(
          "UPDATE timeline_authority.objects SET status='LINKED' WHERE id=$1",
          [id.id],
        );
      expect((await make().inspect(token, id)).status).toBe('UNKNOWN');
    },
  );
  test('SELF-REVIEW: capture inspection identity before asynchronous authorization', async () => {
    const id = newUploadIdentity(),
      otherId = newUploadIdentity();
    await actuator.upload(token, id, bytes);
    await actuator.upload(token, otherId, bytes);
    const mutable = { ...id },
      pending = actuator.inspect(token, mutable);
    mutable.id = otherId.id;
    mutable.effect = otherId.effect;
    expect(await pending).toMatchObject({
      objectId: id.id,
      effectId: id.effect,
    });
  });
});
