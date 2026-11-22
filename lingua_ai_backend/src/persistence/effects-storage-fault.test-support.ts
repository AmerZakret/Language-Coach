// Standalone controlled REAL S3 network fault proof; never collected by Jest.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { createEffectsFixture } from './effects-runtime.test-support';
import { EffectsMedia } from './effects-media';
import type { ObjectConfig } from '../community/object-storage';
import { CommitBoundaryProxy } from './coordination-fault.test-support';
import { ApplicationDatabase } from './application-database';
import { EffectJournal } from './effect-journal';
const label = process.argv[2];
assert(
  process.env.APPLICATION_PG_DISPOSABLE === 'true' &&
    process.env.NODE_ENV === 'test',
);
assert(/^[a-z0-9-]+$/.test(label));
async function boundary(action: string) {
  writeFileSync(
    '/results/' + label + '-' + action + '-request.json',
    JSON.stringify({ action }),
    { flag: 'wx' },
  );
  const ack = '/results/' + label + '-' + action + '-ack.json',
    deadline = Date.now() + 30000;
  while (!existsSync(ack)) {
    if (Date.now() > deadline) throw Error('FAULT_CONTROLLER_TIMEOUT');
    await new Promise((r) => setTimeout(r, 100));
  }
}
async function main() {
  const credentials = (
    JSON.parse(readFileSync('/effects/synthetic-credentials.json', 'utf8')) as {
      a: { accessKey: string; secretKey: string };
    }
  ).a;
  const config: ObjectConfig = {
    endpoint: 'http://object-store:8333',
    bucket: 'language-coach-wp2-a',
    namespace: 'wp2-objects-a',
    environment: 'synthetic-m4b',
    storageIdentity: 'wp2-object-store',
    timeout: 3000,
    ...credentials,
  };
  const checks: Record<string, unknown>[] = [];
  for (const kind of ['outage', 'lost-ack', 'known-outage']) {
    console.log('STORAGE_CASE', kind, 'START');
    const f = await createEffectsFixture();
    try {
      const a = await f
          .allocator()
          .guest(randomUUID(), randomBytes(32).toString('hex')),
        bearer = ['Bearer', a.access_token].join(' '),
        key = randomUUID();
      const image = await sharp({
          create: { width: 2, height: 2, channels: 3, background: '#327654' },
        })
          .png()
          .toBuffer(),
        file = {
          buffer: image,
          mimetype: 'image/png',
          originalname: 'synthetic.png',
          size: image.length,
        } as Express.Multer.File;
      if (kind === 'known-outage') {
        const proxy = new CommitBoundaryProxy(
          'app-postgres',
          'pause-before-commit',
        );
        const port = await proxy.listen(),
          database = new ApplicationDatabase(f.appConfig('runtime', port));
        try {
          const first = new EffectsMedia(
            new EffectJournal(
              database,
              f.authority(),
              f.key,
              'isolated-wp2-only',
            ),
            config,
            'isolated-wp2-only',
          );
          proxy.armOnQuery('INSERT INTO lc_app.wp2_objects');
          const attempt = assert.rejects(
            first.createPost(
              bearer,
              key,
              'en',
              'Synthetic storage failure',
              file,
            ),
          );
          await Promise.race([
            proxy.reached,
            attempt.then(() => {
              throw Error('UPLOAD_FAILED_BEFORE_SQL_BOUNDARY');
            }),
          ]);
          await proxy.close();
          await attempt;
        } finally {
          await proxy.close();
          await database.close();
        }
      } else {
        await boundary(kind === 'outage' ? 'stop' : 'proxy');
        const first = new EffectsMedia(
          f.journal(),
          config,
          'isolated-wp2-only',
        );
        await assert.rejects(
          first.createPost(
            bearer,
            key,
            'en',
            'Synthetic storage failure',
            file,
          ),
        );
      }
      const before = (
        await f.appRoot.query<{ id: string; state: string }>(
          'SELECT id,state FROM lc_app.wp2_effect_operations',
        )
      ).rows[0];
      assert.equal(before.state, 'DISPATCHED');
      const object = (
        await f.authorityRoot.query<{
          id: string;
          status: string;
          object_key: string;
        }>('SELECT id,status,object_key FROM timeline_authority.objects')
      ).rows[0];
      assert.equal(
        object.status,
        kind === 'known-outage' ? 'STORED' : 'PENDING',
      );
      assert.equal((await f.operator.snapshot()).orphan_effect_count, '1');
      if (kind === 'known-outage') {
        await boundary('stop-known');
        await assert.rejects(
          new EffectsMedia(f.journal(), config, 'isolated-wp2-only').createPost(
            bearer,
            key,
            'en',
            'Synthetic storage failure',
            file,
          ),
        );
        assert.equal(
          (
            await f.appRoot.query<{ n: number }>(
              'SELECT count(*)::int n FROM lc_app.community_posts',
            )
          ).rows[0].n,
          0,
        );
        assert.equal(
          (
            await f.appRoot.query<{ state: string }>(
              'SELECT state FROM lc_app.wp2_effect_operations',
            )
          ).rows[0].state,
          'DISPATCHED',
        );
      }
      await boundary(
        kind === 'outage'
          ? 'restart'
          : kind === 'lost-ack'
            ? 'restore'
            : 'restart-known',
      );
      const fresh = new EffectsMedia(f.journal(), config, 'isolated-wp2-only');
      await assert.rejects(
        fresh.read(bearer, '/uploads/community/' + object.id + '.png'),
      );
      const post = (await fresh.createPost(
        bearer,
        key,
        'en',
        'Synthetic storage failure',
        file,
      )) as { imageUrl: string; _id: string };
      assert(post.imageUrl.endsWith(object.id + '.png'));
      const read = await fresh.read(bearer, post.imageUrl);
      if (kind === 'lost-ack') {
        const ack = JSON.parse(
          readFileSync('/results/' + label + '-upstream-ack.json', 'utf8'),
        ) as { version: string };
        assert.equal(
          (
            await f.appRoot.query<{ version: string }>(
              'SELECT version FROM lc_app.wp2_objects',
            )
          ).rows[0].version,
          ack.version,
        );
      }
      assert(read.buffer.length > 0);
      assert.equal(
        (
          await f.appRoot.query<{ state: string }>(
            'SELECT state FROM lc_app.wp2_effect_operations',
          )
        ).rows[0].state,
        'COMPLETE',
      );
      assert.equal(
        (
          await f.appRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM lc_app.community_posts',
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (
          await f.appRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM lc_app.wp2_objects',
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (
          await f.authorityRoot.query<{ n: number }>(
            'SELECT count(*)::int n FROM timeline_authority.objects',
          )
        ).rows[0].n,
        1,
      );
      assert.equal((await f.operator.snapshot()).orphan_effect_count, '0');
      await assert.rejects(
        fresh.exclude(bearer, object.id, randomUUID(), 'a'.repeat(64)),
      );
      assert.deepEqual(
        await fresh.createPost(
          bearer,
          key,
          'en',
          'Synthetic storage failure',
          file,
        ),
        post,
      );
      checks.push({
        kind,
        status: 'PASS',
        realNetworkFault: true,
        objectId: object.id,
        operationId: before.id,
        oneObjectOnePost: true,
        referencedObjectProtected: true,
        deletionActuator: 'DISABLED',
      });
      console.log('STORAGE_CASE', kind, 'PASS');
    } finally {
      await f.dispose();
    }
  }
  writeFileSync(
    '/results/' + label + '-result.json',
    JSON.stringify(
      {
        evidence: 'REAL POSTGRESQL AND SEAWEEDFS WITH REAL NETWORK FAULTS',
        checks,
      },
      null,
      2,
    ),
    { flag: 'wx' },
  );
  console.log('REAL_STORAGE_FAULTS_PASS', checks.length);
}
void main().catch((error: unknown) => {
  console.error(
    'SANITIZED_STORAGE_FAULT_PROOF_FAILED',
    error instanceof Error ? error.constructor.name : 'UNKNOWN',
    error instanceof Error && 'category' in error
      ? error.category
      : 'ASSERTION_OR_BOUNDARY',
  );
  process.exitCode = 1;
});
