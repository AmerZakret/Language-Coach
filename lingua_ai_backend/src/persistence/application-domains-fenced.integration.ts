import { randomUUID } from 'node:crypto';
import {
  createCoordinationFixture,
  M4B_OWNER,
  M4B_OTHER,
} from './coordination-test-support';
import { createGenerationFixture } from './generation-test-support';
import { createIsolatedWriteRepositories } from './isolated-write-repositories';
import {
  CommitBoundaryProxy,
  waitForDatabase,
} from './coordination-fault.test-support';
import type { IsolatedWriteTx } from './isolated-write-transaction';
import type { IsolatedWriteTransactions } from './isolated-write-transaction';
import { isolatedWriteRepositoryScope } from './repository-scope';
import { isolatedDatabaseDomains } from './isolated-domain-repositories';

jest.setTimeout(60000);
describe('M4-G database-only domain fencing', () => {
  let f: Awaited<ReturnType<typeof createCoordinationFixture>>;
  const card = '444444444444444444444444';
  beforeEach(async () => {
    f = await createCoordinationFixture();
    await f.appRoot.query(
      `INSERT INTO lc_app.flashcards(id,user_id,target_word,turkish_translation,target_language,legacy_meta) VALUES($1,$2,'word','kelime','en','{"v":1,"absent":["nativeLanguage","nativeTranslation","exampleSentence","note","aiContext"],"null":[],"bsonTypes":{},"defaultProjection":[]}')`,
      [card, M4B_OWNER],
    );
  });
  afterEach(async () => {
    await f?.dispose();
  });
  test('SELF-REVIEW: an unawaited facade operation cannot escape or commit other writes', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (release = resolve));
    let pending: Promise<unknown> | undefined;
    try {
      await expect(
        r.transactions.run(a, async (tx) => {
          await r.profile(tx, { name: 'must-rollback' });
          pending = r.transactions.operation(tx, () => barrier);
          void pending.catch(() => undefined);
        }),
      ).rejects.toBeDefined();
    } finally {
      release();
      await pending;
    }
    expect(
      (
        await f.appRoot.query<{ name: string }>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [M4B_OWNER],
        )
      ).rows[0].name,
    ).toBe('One');
  });
  test('overlapping facade operations between SQL calls poison the transaction', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    await expect(
      r.transactions.run(a, async (tx) => {
        const pending = r.transactions.operation(tx, () => hold);
        try {
          await expect(
            r.profile(tx, { name: 'overlap' }),
          ).rejects.toMatchObject({ category: 'TRANSACTION_USAGE' });
        } finally {
          release();
          await pending;
        }
      }),
    ).rejects.toBeDefined();
    expect(
      (
        await f.appRoot.query<{ name: string }>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [M4B_OWNER],
        )
      ).rows[0].name,
    ).toBe('One');
  });
  test('SELF-REVIEW: forged domain composition cannot substitute the transaction principal', async () => {
    await f.appRoot.query(
      "INSERT INTO lc_app.chat_messages(id,user_id,target_language,role,message) VALUES('888888888888888888888888',$1,'en','user','other')",
      [M4B_OTHER],
    );
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    const scope = isolatedWriteRepositoryScope(
      r.transactions,
      'synthetic-m4b-tests',
    );
    const timeline = (await f.reader.snapshot()).timeline_id;
    const fake = {
      operation: <T>(tx: IsolatedWriteTx, work: () => Promise<T>) =>
        r.transactions.operation(tx, work),
      owner: () => M4B_OTHER,
      timeline: () => timeline,
    } as unknown as IsolatedWriteTransactions;
    await expect(
      (async () => {
        const d = isolatedDatabaseDomains(fake, scope);
        return r.transactions.run(a, (tx) =>
          d.clearChat(tx, 'en', 'substituted-owner'),
        );
      })(),
    ).rejects.toBeDefined();
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.chat_messages',
        )
      ).rows[0].n,
    ).toBe(1);
  });
  test('review concurrency, receipt replay, current resource and permanent tombstone', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    const run = (key: string) =>
      r.transactions.run(a, (tx) => r.reviewFlashcard(tx, card, 5, key));
    await Promise.all([run('review-a'), run('review-a'), run('review-b')]);
    expect(
      (
        await f.appRoot.query(
          'SELECT review_count,jsonb_array_length(history) AS n FROM lc_app.flashcards WHERE id=$1',
          [card],
        )
      ).rows[0],
    ).toEqual({ review_count: '2', n: 2 });
    await expect(
      r.transactions.run(a, (tx) => r.reviewFlashcard(tx, card, 1, 'review-a')),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await r.transactions.run(a, (tx) =>
      r.deleteFlashcard(tx, card, 'delete-a'),
    );
    expect(await run('review-a')).toEqual({ _id: card });
    await r.transactions.run(a, (tx) =>
      r.deleteFlashcard(tx, card, 'delete-a'),
    );
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.flashcard_operations',
        )
      ).rows[0].n,
    ).toBe(3);
  });
  test('flashcard cross-user and invalid input rejection poison the whole transaction', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OTHER);
    await expect(
      r.transactions.run(a, (tx) =>
        r.reviewFlashcard(tx, card, 5, 'cross-user'),
      ),
    ).rejects.toMatchObject({ code: 'FLASHCARD_FORBIDDEN' });
    const owner = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(owner, async (tx) => {
        await r.profile(tx, { name: 'must-rollback' });
        await r
          .reviewFlashcard(tx, card, 99, 'bad-score')
          .catch(() => undefined);
      }),
    ).rejects.toBeDefined();
    expect(
      (
        await f.appRoot.query<{ name: string }>(
          'SELECT name FROM lc_app.users WHERE id=$1',
          [M4B_OWNER],
        )
      ).rows[0].name,
    ).toBe('One');
  });
  test('community captures authenticated author, freezes receipts and preserves desired reaction semantics', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER),
      b = await r.transactions.admit(M4B_OTHER);
    const c = {
      type: 'community-create' as const,
      text: 'hello',
      learningLanguage: 'en',
    };
    const post = (await r.transactions.run(a, (tx) =>
      r.community(tx, c, 'post-a'),
    )) as { _id: string; userName: string };
    expect(post.userName).toBe('One');
    await Promise.all([
      r.transactions.run(b, (tx) =>
        r.community(
          tx,
          { type: 'community-reaction', id: post._id, liked: true },
          'like-a',
        ),
      ),
      r.transactions.run(b, (tx) =>
        r.community(
          tx,
          { type: 'community-reaction', id: post._id, liked: true },
          'like-b',
        ),
      ),
    ]);
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.community_likes WHERE post_id=$1',
          [post._id],
        )
      ).rows[0].n,
    ).toBe(1);
    await r.transactions.run(a, (tx) =>
      r.community(
        tx,
        {
          type: 'community-update',
          id: post._id,
          text: 'edited',
          expectedRevision: 0,
        },
        'edit-a',
      ),
    );
    expect(
      await r.transactions.run(a, (tx) => r.community(tx, c, 'post-a')),
    ).toEqual(post);
    await expect(
      r.transactions.run(b, (tx) =>
        r.community(
          tx,
          { type: 'community-delete', id: post._id, expectedRevision: 1 },
          'delete-other',
        ),
      ),
    ).rejects.toMatchObject({ code: 'COMMUNITY_POST_FORBIDDEN' });
    await r.transactions.run(a, (tx) =>
      r.community(
        tx,
        { type: 'community-delete', id: post._id, expectedRevision: 1 },
        'delete-a',
      ),
    );
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.community_likes',
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      await r.transactions.run(a, (tx) => r.community(tx, c, 'post-a')),
    ).toEqual(post);
  });
  test('community CAS conflicts and receipt failure roll back business data', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    const p = (await r.transactions.run(a, (tx) =>
      r.community(
        tx,
        { type: 'community-create', text: 'text', learningLanguage: 'en' },
        'post-a',
      ),
    )) as { _id: string };
    const result = await Promise.allSettled(
      ['a', 'b'].map((key) =>
        r.transactions.run(a, (tx) =>
          r.community(
            tx,
            {
              type: 'community-update',
              id: p._id,
              text: key,
              expectedRevision: 0,
            },
            'edit-' + key,
          ),
        ),
      ),
    );
    expect(result.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    await f.appRoot.query(
      "CREATE FUNCTION public.fail_domain_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END $$",
    );
    // Catalog verification blocks the extra function even before effects.
    await expect(
      r.transactions.run(a, (tx) =>
        r.community(
          tx,
          { type: 'community-delete', id: p._id, expectedRevision: 1 },
          'bad-delete',
        ),
      ),
    ).rejects.toMatchObject({ category: 'SCHEMA_MISMATCH' });
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.community_posts',
        )
      ).rows[0].n,
    ).toBe(1);
  });
  test('Chat clear has frozen replay and no cross-owner deletion', async () => {
    await f.appRoot.query(
      "INSERT INTO lc_app.chat_messages(id,user_id,target_language,role,message) VALUES('555555555555555555555555',$1,'en','user','one'),('666666666666666666666666',$2,'en','user','two')",
      [M4B_OWNER, M4B_OTHER],
    );
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    const first = await r.transactions.run(a, (tx) =>
      r.clearChat(tx, 'en', 'clear-a'),
    );
    expect(first).toEqual({ success: true, deletedCount: 1 });
    expect(
      await r.transactions.run(a, (tx) => r.clearChat(tx, 'en', 'clear-a')),
    ).toEqual(first);
    expect(
      (
        await f.appRoot.query<{ user_id: string }>(
          'SELECT user_id FROM lc_app.chat_messages',
        )
      ).rows[0].user_id,
    ).toBe(M4B_OTHER);
    await expect(
      r.transactions.run(a, (tx) => r.clearChat(tx, 'de', 'clear-a')),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  test('media commands, forged capabilities and provider paths stay unsupported without invoking callbacks', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(a, (tx) =>
        r.community(
          tx,
          {
            type: 'community-create',
            learningLanguage: 'en',
            text: 'x',
            image: {},
          } as never,
          'media',
        ),
      ),
    ).rejects.toBeDefined();
    let called = 0;
    const hostile = Object.defineProperty({}, 'type', {
      get() {
        called++;
        throw Error('sensitive');
      },
    });
    await expect(
      r.transactions.run(a, (tx) =>
        r.community(tx, hostile as never, 'hostile'),
      ),
    ).rejects.toBeDefined();
    expect(called).toBe(0);
    expect(() => r.createFlashcard()).toThrow('DISABLED');
    expect(() => r.sendChat()).toThrow('DISABLED');
    await expect(
      r.clearChat({} as IsolatedWriteTx, 'en', 'forged'),
    ).rejects.toBeDefined();
  });
  test('an existing media reference cannot be removed by the text-only Community adapter', async () => {
    await f.appRoot.query(
      "INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,body_text,image_url) VALUES('777777777777777777777777',$1,'One','en','image','/uploads/community/existing.png')",
      [M4B_OWNER],
    );
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    await expect(
      r.transactions.run(a, (tx) =>
        r.community(
          tx,
          {
            type: 'community-delete',
            id: '777777777777777777777777',
            expectedRevision: 0,
          },
          'delete-image',
        ),
      ),
    ).rejects.toMatchObject({ code: 'MEDIA_INTEGRATION_REQUIRED' });
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.community_posts',
        )
      ).rows[0].n,
    ).toBe(1);
  });
  test('CLOSE waits for in-flight domain A0, rolls back old work and rejects delayed admissions', async () => {
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve)),
      hold = new Promise<void>((resolve) => (release = resolve));
    const write = r.transactions.run(a, async (tx) => {
      await r.reviewFlashcard(tx, card, 5, 'blocked');
      enter();
      await hold;
    });
    void write.catch(() => undefined);
    await entered;
    const plan = await f.plan();
    await f.coordinator.begin(plan);
    const close = f.coordinator.apply(plan);
    void close.catch(() => undefined);
    try {
      await waitForDatabase(
        async () =>
          (
            await f.appRoot.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
            )
          ).rows[0].n > 0,
      );
    } finally {
      release();
    }
    await expect(write).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    await close;
    await expect(
      r.transactions.run(a, (tx) => r.clearChat(tx, 'en', 'late')),
    ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    expect(
      (
        await f.appRoot.query<{ review_count: string }>(
          'SELECT review_count FROM lc_app.flashcards WHERE id=$1',
          [card],
        )
      ).rows[0].review_count,
    ).toBe('0');
  });
  test('lock timeout releases A0 and leaves no partial receipt', async () => {
    const other = await f.appClient('admin');
    await other.query('BEGIN');
    await other.query('SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE', [
      M4B_OWNER,
    ]);
    const r = f.repositories,
      a = await r.transactions.admit(M4B_OWNER);
    try {
      await expect(
        r.transactions.run(a, (tx) =>
          r.reviewFlashcard(tx, card, 5, 'timeout'),
        ),
      ).rejects.toMatchObject({ category: 'TIMEOUT' });
    } finally {
      await other.query('ROLLBACK');
    }
    expect(
      (
        await f.appRoot.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM lc_app.flashcard_operations',
        )
      ).rows[0].n,
    ).toBe(0);
    await r.transactions.run(a, (tx) =>
      r.reviewFlashcard(tx, card, 5, 'timeout'),
    );
  });
  test('real lost domain COMMIT response is unknown; same key recovers one review', async () => {
    const proxy = new CommitBoundaryProxy('app-postgres', 'drop-after-commit'),
      port = await proxy.listen();
    const r = createIsolatedWriteRepositories(
      f.database('runtime', port),
      f.reader,
      'synthetic-m4b-tests',
    );
    try {
      const a = await r.transactions.admit(M4B_OWNER);
      proxy.arm();
      await expect(
        r.transactions.run(a, (tx) => r.reviewFlashcard(tx, card, 5, 'lost')),
      ).rejects.toMatchObject({ category: 'UNKNOWN_COMMIT' });
      await proxy.reached;
      const b = await f.repositories.transactions.admit(M4B_OWNER);
      await f.repositories.transactions.run(b, (tx) =>
        f.repositories.reviewFlashcard(tx, card, 5, 'lost'),
      );
      expect(
        (
          await f.appRoot.query<{ review_count: string }>(
            'SELECT review_count FROM lc_app.flashcards WHERE id=$1',
            [card],
          )
        ).rows[0].review_count,
      ).toBe('1');
    } finally {
      await proxy.close();
    }
  });
  test('witnessed generation advance fences all delayed domain calls', async () => {
    const g = await createGenerationFixture();
    try {
      await g.coordinator.control(await g.resume.plan());
      const a = await g.repositories.transactions.admit(M4B_OWNER);
      await g.coordinator.control(await g.plan());
      await g.allocateFixture();
      await expect(
        g.repositories.transactions.run(a, (tx) =>
          g.repositories.community(
            tx,
            { type: 'community-create', text: 'stale', learningLanguage: 'en' },
            randomUUID(),
          ),
        ),
      ).rejects.toMatchObject({ code: 'AUTHORITY_CLOSED' });
    } finally {
      await g.dispose();
    }
  });
});
