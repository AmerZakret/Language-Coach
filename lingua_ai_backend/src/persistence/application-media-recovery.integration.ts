import { randomBytes, randomUUID } from 'node:crypto';
import {
  createCoordinationFixture,
  M4B_OTHER,
} from './coordination-test-support';
import { mediaFixture } from './media-recovery.test-support';
import { IsolatedMediaRecovery } from './isolated-media-recovery';
import { ApplicationDatabase } from './application-database';
import type { PoolClient } from 'pg';
import {
  CommitBoundaryProxy,
  startCoordinationWorker,
  stopCoordinationWorker,
} from './coordination-fault.test-support';
jest.setTimeout(60000);
describe('M4-G inactive media reconciliation with real C2 evidence and synthetic version observations', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>,
    m: Awaited<ReturnType<typeof mediaFixture>>,
    recovery: IsolatedMediaRecovery;
  beforeEach(async () => {
    f = await createCoordinationFixture();
    m = await mediaFixture(f);
    recovery = new IsolatedMediaRecovery(
      f.operator,
      f.database(),
      'synthetic-m4g-media-tests',
    );
  });
  afterEach(async () => {
    await f?.dispose();
  });
  const inspect = () => recovery.inspect(m.id, m.observation);
  const ready = async () => {
    await m.store();
    await m.link();
    await m.settle();
    await m.reference();
  };
  const receipt = async (owner = '111111111111111111111111') => {
    await f.appRoot.query(
      `INSERT INTO lc_app.mutation_receipts(id,user_id,operation_type,operation_id,request_hash,data_timeline_id,result)
      VALUES($1,$2,'community-reaction',$3,$4,$5,$6)`,
      [
        randomBytes(12).toString('hex'),
        owner,
        randomUUID(),
        'b'.repeat(64),
        '11111111-1111-4111-8111-111111111111',
        JSON.stringify({
          history: [{ imageUrl: '/uploads/community/' + m.id + '.png' }],
        }),
      ],
    );
  };
  test('receipt-only nested references prevent a settled deletion journal from appearing unreferenced', async () => {
    await m.store();
    await m.settle();
    await receipt();
    const { p } = await m.beginDelete();
    await m.c.query('SELECT timeline_authority.object_claim_delete($1,$2)', [
      m.id,
      p,
    ]);
    await m.c.query(
      "SELECT timeline_authority.object_record($1,$2,'DELETED')",
      [m.id, p],
    );
    await m.c.query('SELECT timeline_authority.finish_file_effect($1)', [p]);
    expect(await inspect()).toMatchObject({
      status: 'INCONSISTENT',
      reason: 'DELETED_OBJECT_STILL_REFERENCED',
      references: 1,
      deletionEligibility: 'DENY',
      deletionAuthorized: false,
      referenceExclusionVerified: false,
    });
  });
  test('complete empty local snapshot is zero observations, never a global absence/deletion proof', async () => {
    await m.store();
    await m.settle();
    expect(await inspect()).toMatchObject({
      status: 'PENDING',
      references: 0,
      referenceScope: 'BOUNDED_PG_SNAPSHOT_ONLY',
      allReferenceDomainsVerified: false,
      deletionEligibility: 'DENY',
      deletionActuator: 'DISABLED',
    });
  });
  test('a receipt actor may differ from the media owner without losing the protected reference', async () => {
    await m.store();
    await m.link();
    await m.settle();
    await receipt(M4B_OTHER);
    expect(await inspect()).toMatchObject({
      status: 'COMPLETE',
      references: 1,
      deletionAuthorized: false,
    });
  });
  test('missing durable evidence is unknown reference visibility, not an empty inventory', async () => {
    const id = randomUUID();
    expect(
      await recovery.inspect(id, { ...m.observation, objectId: id }),
    ).toMatchObject({ references: null, deletionEligibility: 'DENY' });
  });
  test('bounded enumeration refuses overflow rather than certifying a partial reference list', async () => {
    await m.store();
    await m.settle();
    await f.appRoot.query(
      `INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,body_text,image_url)
      SELECT lpad(to_hex(n),24,'0'),'111111111111111111111111','Synthetic','en','overflow',$1 FROM generate_series(1,10001) n`,
      ['/uploads/community/' + m.id + '.png'],
    );
    await expect(inspect()).rejects.toMatchObject({
      category: 'SCHEMA_MISMATCH',
    });
    expect(m.storage.removeCalls).toBe(0);
  });
  test('a reference added after the read transaction proves snapshot assessment is not deletion authority', async () => {
    await m.store();
    await m.settle();
    const db = f.database(),
      native = db.withClient.bind(db) as ApplicationDatabase['withClient'];
    const assess = new IsolatedMediaRecovery(
      f.operator,
      db,
      'synthetic-m4g-media-tests',
    );
    const concurrentReference: ApplicationDatabase['withClient'] = async <T>(
      work: (client: PoolClient) => Promise<T>,
      options = {},
    ) => {
      const result = await native<T>(work, options);
      await m.reference();
      return result;
    };
    jest.spyOn(db, 'withClient').mockImplementation(concurrentReference);
    const result = await assess.inspect(m.id, m.observation);
    expect(result).toMatchObject({
      references: 0,
      deletionEligibility: 'DENY',
      referenceExclusionVerified: false,
    });
    expect(
      (await f.appRoot.query('SELECT 1 FROM lc_app.community_posts')).rowCount,
    ).toBe(1);
    expect(m.storage.removeCalls).toBe(0);
  });
  test('real reference lookup timeout never becomes an empty successful inventory; a later read recovers', async () => {
    await m.store();
    await m.settle();
    await f.appRoot.query('BEGIN');
    await f.appRoot.query(
      'LOCK TABLE lc_app.community_posts IN ACCESS EXCLUSIVE MODE',
    );
    try {
      await expect(inspect()).rejects.toBeDefined();
    } finally {
      await f.appRoot.query('ROLLBACK');
    }
    expect(await inspect()).toMatchObject({
      references: 0,
      deletionEligibility: 'DENY',
    });
    expect(m.storage.removeCalls).toBe(0);
  });
  test('uncommitted and rolled-back receipt writes cannot make absence into deletion authority', async () => {
    await m.store();
    await m.settle();
    await f.appRoot.query('BEGIN');
    try {
      await receipt();
      expect(await inspect()).toMatchObject({
        references: 0,
        deletionEligibility: 'DENY',
        referenceExclusionVerified: false,
      });
    } finally {
      await f.appRoot.query('ROLLBACK');
    }
    expect(await inspect()).toMatchObject({
      references: 0,
      deletionAuthorized: false,
    });
    await receipt();
    expect(await inspect()).toMatchObject({
      references: 1,
      deletionAuthorized: false,
    });
  });
  test('stale verified generation refuses completion and never produces eligibility', async () => {
    await ready();
    await f.authorityRoot.query(
      'UPDATE timeline_authority.objects SET verified_generation=2 WHERE id=$1',
      [m.id],
    );
    expect(await inspect()).toMatchObject({
      status: 'INCONSISTENT',
      deletionEligibility: 'DENY',
      deletionActuator: 'DISABLED',
    });
  });
  test('SELF-REVIEW: another valid app database cannot supply reference evidence for this authority', async () => {
    await ready();
    const other = await createCoordinationFixture();
    try {
      await other.appRoot.query(
        "INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,body_text,image_url) SELECT '777777777777777777777777',id,name,'en','copy',$1 FROM lc_app.users LIMIT 1",
        ['/uploads/community/' + m.id + '.png'],
      );
      const mismatched = new IsolatedMediaRecovery(
        f.operator,
        other.database(),
        'synthetic-m4g-media-tests',
      );
      expect((await mismatched.inspect(m.id, m.observation)).status).toBe(
        'INCONSISTENT',
      );
    } finally {
      await other.dispose();
    }
  });
  test('retained exact version + linked journal + same-owner reference is repeatably observed, never a delete permit', async () => {
    await ready();
    const before = await f.operator.mediaEvidence(m.id);
    const results = await Promise.all([inspect(), inspect()]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toMatchObject({
      status: 'COMPLETE',
      reason: 'REFERENCED_VERSION_RETAINED',
      references: 1,
      deletionAuthorized: false,
      authorityCompletionAuthorized: false,
    });
    expect(await f.operator.mediaEvidence(m.id)).toEqual(before);
  });
  test('two separate recovery observers use durable evidence without sharing media caches or dispatching', async () => {
    await ready();
    await f.operator.close();
    const input = {
      appName: f.appName,
      authorityName: f.authorityName,
      instance: f.appIdentity.databaseInstanceId,
      id: m.id,
      observation: m.observation,
    };
    const a = startCoordinationWorker(input, 'media'),
      b = startCoordinationWorker(input, 'media');
    try {
      await Promise.all([a.wait('READY'), b.wait('READY')]);
      a.child.send({ event: 'GO' });
      b.child.send({ event: 'GO' });
      expect(
        (await Promise.all([a.wait('RESULT'), b.wait('RESULT')])).map(
          (x) => x.code,
        ),
      ).toEqual(['COMPLETE', 'COMPLETE']);
      expect(m.storage.removeCalls).toBe(0);
    } finally {
      await Promise.all([
        stopCoordinationWorker(a.child),
        stopCoordinationWorker(b.child),
      ]);
    }
  });
  test('SELF-REVIEW: settled effect metadata without its durable settlement event cannot complete', async () => {
    await m.store();
    await m.link();
    await m.reference();
    await f.authorityRoot.query(
      "UPDATE timeline_authority.file_effects SET status='SETTLED',finished_at=clock_timestamp() WHERE effect_id=$1",
      [m.effect],
    );
    expect((await inspect()).status).toBe('INCONSISTENT');
  });
  test('crash after durable object intent before synthetic storage effect remains unknown, not completed or retried', async () => {
    await m.c.end();
    expect(await inspect()).toMatchObject({
      status: 'UNKNOWN',
      reason: 'ACTIVE_OR_ORPHAN_EFFECT',
    });
    expect(
      (
        await f.authorityRoot.query<{ status: string }>(
          'SELECT status FROM timeline_authority.file_effects WHERE effect_id=$1',
          [m.effect],
        )
      ).rows[0].status,
    ).toBe('ACTIVE');
  });
  test('DB reference committed before LINKED evidence remains protected pending', async () => {
    await m.store();
    await m.settle();
    await m.reference();
    expect(await inspect()).toMatchObject({
      status: 'PENDING',
      reason: 'REFERENCE_PROTECTED_LINK_RECORD_REQUIRED',
      references: 1,
      deletionAuthorized: false,
    });
  });
  test('deletion intent before metadata commit cannot delete a referenced object', async () => {
    await ready();
    const { p } = await m.beginDelete();
    await m.c.query('SELECT timeline_authority.finish_file_effect($1)', [p]);
    expect(await inspect()).toMatchObject({
      status: 'PENDING',
      references: 1,
      deletionAuthorized: false,
    });
  });
  test('DB deletion committed but no storage outcome is not success', async () => {
    await ready();
    const { p } = await m.beginDelete();
    await m.c.query('SELECT timeline_authority.finish_file_effect($1)', [p]);
    await f.appRoot.query('DELETE FROM lc_app.community_posts');
    expect(await inspect()).toMatchObject({
      status: 'PENDING',
      references: 0,
      deletionAuthorized: false,
    });
    expect(
      await recovery.inspect(m.id, { ...m.observation, state: 'ABSENT' }),
    ).toMatchObject({ status: 'UNKNOWN' });
  });
  test('claimed storage deletion with lost outcome remains ACTIVE/unknown and repeated observers never dispatch', async () => {
    await ready();
    const { p } = await m.beginDelete();
    await f.appRoot.query('DELETE FROM lc_app.community_posts');
    expect(
      (
        await m.c.query<{ claimed: boolean }>(
          'SELECT timeline_authority.object_claim_delete($1,$2) AS claimed',
          [m.id, p],
        )
      ).rows[0].claimed,
    ).toBe(true);
    m.storage.removeCurrent(m.key);
    await m.c.end();
    const a = await inspect(),
      b = await inspect();
    expect(a).toEqual(b);
    expect(a).toMatchObject({ status: 'UNKNOWN', deletionAuthorized: false });
    expect(m.storage.removeCalls).toBe(1);
    expect(m.storage.hasCurrent(m.key)).toBe(false);
  });
  test('settled deletion journal and retained version leave cross-store reconciliation unresolved', async () => {
    await ready();
    const { p } = await m.beginDelete();
    await f.appRoot.query('DELETE FROM lc_app.community_posts');
    await m.c.query('SELECT timeline_authority.object_claim_delete($1,$2)', [
      m.id,
      p,
    ]);
    await m.c.query(
      "SELECT timeline_authority.object_record($1,$2,'DELETED')",
      [m.id, p],
    );
    await m.c.query('SELECT timeline_authority.finish_file_effect($1)', [p]);
    const result = await inspect();
    expect(result).toMatchObject({
      status: 'UNKNOWN',
      reason: 'CROSS_STORE_REFERENCE_EXCLUSION_UNVERIFIED',
      references: 0,
      allReferenceDomainsVerified: false,
      referenceExclusionVerified: false,
      deletionEligibility: 'DENY',
      deletionActuator: 'DISABLED',
      deletionAuthorized: false,
      authorityCompletionAuthorized: false,
    });
    const restarted = new IsolatedMediaRecovery(
      f.operator,
      f.database(),
      'synthetic-m4g-media-tests',
    );
    expect(await restarted.inspect(m.id, m.observation)).toEqual(result);
    await m.reference();
    expect(await inspect()).toMatchObject({
      status: 'INCONSISTENT',
      reason: 'DELETED_OBJECT_STILL_REFERENCED',
    });
    expect(m.storage.removeCalls).toBe(0);
  });
  test('wrong owner, wrong version/hash/storage identity and missing version cannot establish completion', async () => {
    await ready();
    for (const patch of [
      { version: 'v2' },
      { sha256: '0'.repeat(64) },
      { storageIdentity: 'wrong' },
      { state: 'UNKNOWN' as const },
    ])
      expect(
        (await recovery.inspect(m.id, { ...m.observation, ...patch })).status,
      ).not.toBe('COMPLETE');
    await m.reference(M4B_OTHER);
    expect(await inspect()).toMatchObject({
      status: 'INCONSISTENT',
      reason: 'IDENTITY_OR_JOURNAL_CONFLICT',
    });
  });
  test('missing immutable journal evidence and missing object refuse completion', async () => {
    await ready();
    await f.authorityRoot.query(
      "UPDATE timeline_authority.objects SET status='STORED' WHERE id=$1",
      [m.id],
    );
    expect(await inspect()).toMatchObject({ status: 'INCONSISTENT' });
    const id = randomUUID();
    expect(
      await recovery.inspect(id, { ...m.observation, objectId: id }),
    ).toMatchObject({ status: 'PENDING', reason: 'MISSING_DURABLE_OBJECT' });
    await expect(
      f.authorityRoot.query('DELETE FROM timeline_authority.object_events'),
    ).rejects.toMatchObject({ code: 'P0001' });
  });
  test('hostile observation is rejected without evaluation; reader cannot inspect privileged media ledger', async () => {
    let calls = 0;
    const input = Object.defineProperty({}, 'state', {
      get() {
        calls++;
        throw Error('sensitive');
      },
    });
    await expect(recovery.inspect(m.id, input as never)).rejects.toBeDefined();
    expect(calls).toBe(0);
    await expect(f.reader.mediaEvidence(m.id)).rejects.toMatchObject({
      category: 'DISABLED',
    });
  });
  test('authority disconnect has no app or storage fallback and connection cleanup permits subsequent inspection', async () => {
    await ready();
    const proxy = new CommitBoundaryProxy(
        'authority-postgres',
        'drop-after-commit',
      ),
      port = await proxy.listen();
    await proxy.close();
    const failed = new IsolatedMediaRecovery(
      f.authority('operator', port),
      f.database(),
      'synthetic-m4g-media-tests',
    );
    await expect(failed.inspect(m.id, m.observation)).rejects.toMatchObject({
      category: 'CONNECTION',
    });
    expect((await inspect()).status).toBe('COMPLETE');
  });
});
