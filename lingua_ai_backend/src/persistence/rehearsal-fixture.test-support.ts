import { mongo } from 'mongoose';
import {
  collections,
  digest,
  type Collection,
  type SourcePin,
} from './rehearsal-contract';

export const rehearsalPin: SourcePin = {
  syntheticId: 'synthetic-m6-11111111111141118111111111111111',
  timelineId: '11111111-1111-4111-8111-111111111111',
  controlVersion: 1,
};
const O = (s: string) => new mongo.ObjectId(s);
// Public deterministic data marker, never an authentication credential.
const syntheticHash = digest('synthetic-m6-password-fixture');
export const rehearsalOwner = '111111111111111111111111';
export const rehearsalOther = '222222222222222222222222';
const id = (n: number) => O(n.toString(16).padStart(24, '0'));
export const rehearsalDate = new Date('2025-01-02T03:04:05.123Z');
const times = { __v: 2, createdAt: rehearsalDate, updatedAt: rehearsalDate };
const event = '22222222-2222-4222-8222-222222222222';
const firstEvent = '33333333-3333-4333-8333-333333333333';
export function syntheticDocuments(): Record<
  Collection,
  Record<string, unknown>[]
> {
  return {
    users: [
      {
        _id: O(rehearsalOwner),
        name: 'İpek\0\\😀e\u0301',
        email: 'one@example.invalid',
        passwordHash: syntheticHash,
        isGuest: false,
        level: 'Beginner',
        totalXp: 20,
        progressEpoch: 1,
        progressWriteRevision: 4,
        streak: 0,
        targetLanguage: 'English',
        xpPerLanguage: { en: 20 },
        levelPerLanguage: { en: 'Beginner' },
        ...times,
      },
      {
        _id: O(rehearsalOther),
        name: 'عربي',
        email: 'two@example.invalid',
        passwordHash: syntheticHash,
        level: null,
        targetLanguage: null,
      },
    ],
    lessons: [
      {
        _id: id(3),
        id: 'lesson-1',
        targetLanguage: ' English ',
        title: 'Synthetic 😀',
        description: 'e\u0301\0\\0',
        category: 'test',
        difficulty: 'easy',
        order: 1.5,
        duration: 10.25,
        xpReward: 20,
        questions: [
          {
            _id: id(30),
            type: 'multiple-choice',
            question: 'Q',
            options: ['a', 'b'],
            correctAnswer: 'a',
          },
        ],
        ...times,
      },
    ],
    progresses: [
      {
        _id: id(4),
        userId: O(rehearsalOwner),
        lessonId: 'lesson-1',
        score: 95.5,
        awardedXp: 20,
        progressEpoch: 1,
        targetLanguage: 'en',
        ...times,
      },
    ],
    progressresets: [
      {
        _id: id(5),
        userId: O(rehearsalOwner),
        operationId: 'reset:one',
        expectedEpoch: 0,
        progressEpoch: 1,
        dataTimelineId: rehearsalPin.timelineId,
        ...times,
      },
    ],
    flashcards: [
      {
        _id: id(6),
        userId: O(rehearsalOwner),
        targetWord: 'Straße\0\\',
        turkishTranslation: 'sokak',
        targetLanguage: 'German',
        nativeLanguage: 'tr',
        interval: 2.5,
        easinessFactor: 2.6,
        nextReviewDate: rehearsalDate,
        reviewCount: 2,
        history: [
          { _id: id(31), date: rehearsalDate, score: 4 },
          { _id: null, date: null, score: null },
          null,
        ],
        aiContext: { text: '😀', null: null, nested: { '\\0': true } },
        ...times,
      },
      {
        _id: id(7),
        userId: O(rehearsalOther),
        targetWord: 'legacy',
        turkishTranslation: 'eski',
        targetLanguage: null,
        note: null,
        aiContext: null,
      },
    ],
    flashcardoperations: [
      {
        _id: id(8),
        userId: O(rehearsalOwner),
        operationType: 'delete-flashcard',
        operationId: 'card:deleted',
        requestHash: 'a'.repeat(64),
        resourceId: id(999),
        dataTimelineId: rehearsalPin.timelineId,
        ...times,
      },
    ],
    communityposts: [
      {
        _id: id(9),
        userId: rehearsalOwner,
        userName: 'İpek',
        learningLanguage: 'en',
        text: 'hello\0\\😀',
        imageUrl: '/uploads/community/synthetic-one.webp',
        revision: 3,
        likes: [rehearsalOther, rehearsalOwner],
        likesCount: 2,
        ...times,
      },
      {
        _id: id(10),
        userId: rehearsalOther,
        userName: 'عربي',
        learningLanguage: 'Arabic',
        text: 'legacy',
        imageUrl: null,
        likes: null,
        likesCount: null,
      },
    ],
    mutationreceipts: [
      {
        _id: id(11),
        userId: rehearsalOwner,
        operationType: 'community-delete',
        operationId: 'post:deleted',
        requestHash: 'b'.repeat(64),
        result: null,
        dataTimelineId: rehearsalPin.timelineId,
        ...times,
      },
      {
        _id: id(12),
        userId: rehearsalOwner,
        operationType: 'ai-send',
        operationId: 'chat:sent',
        requestHash: 'c'.repeat(64),
        result: {
          reply: 'frozen\0\\',
          sentAt: rehearsalDate.toISOString(),
          id: id(13).toHexString(),
        },
        dataTimelineId: rehearsalPin.timelineId,
        ...times,
      },
    ],
    chatmessages: [
      {
        _id: id(13),
        userId: O(rehearsalOwner),
        targetLanguage: 'en',
        role: 'user',
        message: 'hi',
        ...times,
      },
      {
        _id: id(14),
        userId: O(rehearsalOwner),
        targetLanguage: 'English',
        role: 'assistant',
        message: '😀\0',
        ...times,
      },
    ],
    chatbarriers: [
      {
        _id: id(15),
        userId: rehearsalOwner,
        targetLanguage: 'en',
        revision: 7,
        __v: 3,
      },
    ],
    timelinecontrolevents: [
      {
        _id: firstEvent,
        request: {
          action: 'initialize',
          eventId: firstEvent,
          targetTimelineId: rehearsalPin.timelineId,
          operatorReference: 'synthetic-m6',
        },
        previousTimelineId: null,
        resultVersion: 0,
        resultState: 'OPEN',
        timestamp: rehearsalDate,
      },
      {
        _id: event,
        request: {
          action: 'close',
          eventId: event,
          targetTimelineId: rehearsalPin.timelineId,
          expectedTimelineId: rehearsalPin.timelineId,
          expectedState: 'OPEN',
          expectedVersion: 0,
          operatorReference: 'synthetic-m6',
        },
        previousTimelineId: rehearsalPin.timelineId,
        resultVersion: 1,
        resultState: 'CLOSED',
        timestamp: rehearsalDate,
      },
    ],
    timelinecontrol: [
      {
        _id: 'global',
        singleton: 'global',
        dataTimelineId: rehearsalPin.timelineId,
        writeState: 'CLOSED',
        controlVersion: 1,
        fenceVersion: 1,
        createdAt: rehearsalDate,
        updatedAt: rehearsalDate,
        lastEventId: event,
      },
    ],
    progressauditrepairs: [
      {
        _id: id(16),
        type: 'derived-level-repair',
        userId: O(rehearsalOwner),
        status: 'applied',
        auditedAt: rehearsalDate.toISOString(),
        appliedAt: rehearsalDate,
        progressEpoch: 1,
        progressWriteRevision: 4,
        languageLevelsAbsent: false,
        beforeFingerprint: 'd'.repeat(64),
        afterFingerprint: 'e'.repeat(64),
        fields: ['level'],
        before: { level: 'Wrong' },
        after: { level: 'Beginner' },
      },
    ],
  };
}
export function syntheticBson(
  documents = syntheticDocuments(),
): Record<Collection, Buffer[]> {
  return Object.fromEntries(
    collections.map((c) => [
      c,
      documents[c].map((d) => Buffer.from(mongo.BSON.serialize(d))),
    ]),
  ) as Record<Collection, Buffer[]>;
}
