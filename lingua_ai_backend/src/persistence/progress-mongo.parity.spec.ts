import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import {
  createConnection,
  Types,
  type Connection,
  type Model,
  type ClientSession,
} from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Lesson, LessonSchema } from '../lessons/schemas/lesson.schema';
import { Progress, ProgressSchema } from '../progress/schemas/progress.schema';
import {
  ProgressReset,
  ProgressResetSchema,
} from '../progress/schemas/progress-reset.schema';
import { ProgressService } from '../progress/progress.service';
import { MutationTimeline } from '../operations/mutation-timeline';
import { ProgressAuditTool } from '../tooling/progress-audit';
import {
  progressContract,
  normalizeProgressContract,
  progressLessons,
  PROGRESS_OWNER,
  PROGRESS_TIMELINE,
} from './progress-contract.test-support';

describe('actual Mongo progress synthetic contract oracle', () => {
  jest.setTimeout(120000);
  let replica: MongoMemoryReplSet, connection: Connection;
  let users: Model<User>,
    lessons: Model<Lesson>,
    progress: Model<Progress>,
    resets: Model<ProgressReset>;
  let service: ProgressService;
  const corpus: Record<string, unknown> = {
    source: 'synthetic-mongo-progress-v1',
  };
  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(replica.getUri()).asPromise();
    users = connection.model('User', UserSchema);
    lessons = connection.model('Lesson', LessonSchema);
    progress = connection.model('Progress', ProgressSchema);
    resets = connection.model('ProgressReset', ProgressResetSchema);
    await Promise.all([
      users.init(),
      lessons.init(),
      progress.init(),
      resets.init(),
    ]);
    const timeline = {
      admission: () =>
        Promise.resolve({
          dataTimelineId: PROGRESS_TIMELINE,
          legacyReceipts: false,
        }),
      transaction: (
        _domain: string,
        work: (session: ClientSession) => Promise<unknown>,
      ) => connection.transaction(work),
      assertReceipt: (
        receipt: Parameters<MutationTimeline['assertReceipt']>[0],
        scope: Parameters<MutationTimeline['assertReceipt']>[1],
      ) => {
        MutationTimeline.prototype.assertReceipt(receipt, scope);
      },
    };
    service = new ProgressService(
      connection,
      progress,
      users,
      lessons,
      resets,
      timeline as unknown as MutationTimeline,
    );
    await users.create({
      _id: new Types.ObjectId(PROGRESS_OWNER),
      name: 'Synthetic progress',
      email: 'progress@example.invalid',
      passwordHash: randomBytes(32).toString('hex'),
      totalXp: 30,
      xpPerLanguage: { English: 20, en: 10 },
      progressWriteRevision: 7,
    });
    await lessons.create(
      progressLessons.map((item, order) => ({
        ...item,
        order,
        level: 'Beginner',
        title: item.id,
        description: 'fixture',
        category: 'Grammar',
        difficulty: 'Easy',
        duration: 5,
      })),
    );
  });
  afterAll(async () => {
    const exportMode = process.env.APPLICATION_PG_EXPORT_PROGRESS_PARITY;
    if (exportMode === 'true' || exportMode === 'r1') {
      const directory = resolve(
        __dirname,
        '../../../.release-validation',
        exportMode === 'r1' ? 'migration-m3-b2-r1' : 'migration-m3-b2',
      );
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        resolve(directory, 'mongo-parity.json'),
        JSON.stringify(corpus, null, 2) + '\n',
      );
    }
    await connection?.close();
    await replica?.stop();
  });
  const state = async () => {
    const user = (await users.findById(PROGRESS_OWNER).lean())!;
    return {
      totalXp: user.totalXp,
      level: user.level,
      progressEpoch: user.progressEpoch,
      progressWriteRevision: user.progressWriteRevision,
      streak: user.streak,
      xpPerLanguage: user.xpPerLanguage,
      levelPerLanguage: user.levelPerLanguage,
      __v: user.__v,
    };
  };
  it('exports actual completion/reset/recovery results and error codes', async () => {
    corpus.contract = normalizeProgressContract(
      await progressContract({
        complete: (lesson, score, epoch) =>
          service.completeLesson(PROGRESS_OWNER, lesson, score, epoch),
        reset: (epoch, key) =>
          service.resetProgress(PROGRESS_OWNER, epoch, key),
        recover: (epoch, key) =>
          service.getResetReceipt(PROGRESS_OWNER, epoch, key),
        snapshot: (language) =>
          service.getUserProgress(PROGRESS_OWNER, language),
        state,
      }),
    );
    expect((corpus.contract as Record<string, unknown>).first).toMatchObject({
      data: { xpEarned: 50, newTotalXp: 80 },
    });
    expect(await progress.countDocuments()).toBe(0);
    expect(await resets.countDocuments()).toBe(2);
  });
  it('records raw legacy missing/null/numeric progress visibility without repairs', async () => {
    const rows = [
      {
        _id: new Types.ObjectId('cccccccccccccccccccccccc'),
        userId: new Types.ObjectId(PROGRESS_OWNER),
        lessonId: 'legacy',
        score: 12.5,
        status: 'in-progress',
        createdAt: new Date('2025-01-02T03:04:05.006Z'),
      },
      {
        _id: new Types.ObjectId('dddddddddddddddddddddddd'),
        userId: new Types.ObjectId(PROGRESS_OWNER),
        lessonId: 'one',
        score: -1,
        targetLanguage: null,
        awardedXp: null,
        progressEpoch: null,
        createdAt: null,
      },
    ];
    await progress.collection.insertMany(rows);
    corpus.legacyRows = JSON.parse(JSON.stringify(rows)) as unknown;
    const global = await service.getUserProgress(PROGRESS_OWNER);
    const language = await service.getUserProgress(PROGRESS_OWNER, 'en');
    expect(global.completedLessons).toHaveLength(2);
    expect(language.completedLessons.map((row) => row.lessonId)).toEqual([
      'legacy',
    ]);
    corpus.legacy = normalizeProgressContract({ global, language });
  });
  it('records actual audit apply evidence; does not enable required-mode repair', async () => {
    await users.updateOne(
      { _id: PROGRESS_OWNER },
      { $set: { level: 'Advanced' } },
    );
    const tool = new ProgressAuditTool(connection.getClient(), connection.db!);
    const raw = (await tool.users.findOne({
      _id: new Types.ObjectId(PROGRESS_OWNER),
    }))!;
    const report = await tool.auditUser(raw);
    const receipt = await tool.apply(report, { apply: true });
    expect(receipt).toMatchObject({
      type: 'derived-level-repair',
      status: 'applied',
    });
    corpus.audit = JSON.parse(JSON.stringify(receipt)) as unknown;
    await tool.rollback(String(receipt!._id), { apply: true });
    await tool.users.updateOne(
      { _id: raw._id },
      { $unset: { progressWriteRevision: '', levelPerLanguage: '' } },
    );
    const legacyRaw = (await tool.users.findOne({ _id: raw._id }))!;
    const second = await tool.apply(await tool.auditUser(legacyRaw), {
      apply: true,
    });
    expect(second).toMatchObject({
      progressWriteRevision: null,
      languageLevelsAbsent: true,
    });
    await tool.rollback(String(second!._id), { apply: true });
    corpus.auditRolledBack = JSON.parse(
      JSON.stringify(
        await tool.receipts.findOne({
          _id: second!._id as Types.ObjectId,
        }),
      ),
    ) as unknown;
  });
  it('records source regex membership, exact stored timestamps and invalid-global-XP rejection', async () => {
    const id = new Types.ObjectId('111111111111111111111111');
    await users.create({
      _id: id,
      name: 'Synthetic R1',
      email: 'r1@example.invalid',
      passwordHash: randomBytes(32).toString('hex'),
      xpPerLanguage: { en: 20 },
    });
    const raw = ['\u0130ngilizce', 'i\u0307ngilizce'].map(
      (targetLanguage, index) => ({
        _id: new Types.ObjectId(),
        userId: id,
        lessonId: index ? 'german' : 'one',
        targetLanguage,
        score: 73,
        status: 'completed',
        createdAt: new Date('2025-02-03T04:05:06.789Z'),
      }),
    );
    await progress.collection.insertMany(raw);
    const result = await service.getUserProgress(id.toHexString(), 'en');
    expect(result.completedLessons.map((row) => row.lessonId)).toEqual(['one']);
    expect(
      (
        JSON.parse(JSON.stringify(result.completedLessons[0])) as {
          completedAt: string;
        }
      ).completedAt,
    ).toBe('2025-02-03T04:05:06.789Z');
    corpus.r1 = {
      owner: id.toHexString(),
      rows: JSON.parse(JSON.stringify(raw)) as unknown,
      language: JSON.parse(JSON.stringify(result)) as unknown,
    };
    await users.collection.updateOne({ _id: id }, { $set: { totalXp: null } });
    await expect(
      service.getUserProgress(id.toHexString(), 'en'),
    ).rejects.toMatchObject({ status: 500 });
  });
});
