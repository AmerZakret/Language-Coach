import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
  type Provider,
} from '@nestjs/common';
import { UsersService } from '../users/users.service';
import { LessonsService } from '../lessons/lessons.service';
import { ProgressService } from '../progress/progress.service';
import { FlashcardsService } from '../flashcards/flashcards.service';
import { FlashcardIdempotencyService } from '../flashcards/flashcard-idempotency.service';
import { CommunityService } from '../community/community.service';
import { AiCoachService } from '../ai-coach/ai-coach.service';
import { disabledFlashcardContext } from '../operations/gemini-text-provider';
import { targetLanguageCode } from '../common/target-language';
import type { FoundationTx } from './application-transaction';
import type { FreshAccountTransaction } from './fresh-local-accounts';
import type { DisposableRepositoryScope } from './repository-scope';
import { PgUsersRepository } from './users.repository';
import { PgLessonsRepository } from './lessons.repository';
import {
  PgProgressesRepository,
  PgProgressResetsRepository,
  ProgressPersistenceError,
} from './progress.repositories';
import {
  PgFlashcardsRepository,
  type NewFlashcard,
  type FlashcardMutation,
} from './flashcards.repositories';
import { FlashcardPersistenceError } from './flashcard-operations.repository';
import {
  PgCommunityRepository,
  type CommunityMutation,
} from './community.repositories';
import type { CommunityMediaPort } from './community-media';
import { PgChatRepository } from './chat.repositories';
import { ApplicationPgError } from './pg-errors';
import { MutationPersistenceError } from './mutation-receipts.repository';

export function externalEffectUnavailable(): never {
  throw new ServiceUnavailableException({
    code: 'FEATURE_DISABLED',
    message: 'External effects are disabled for this installation.',
  });
}

export function freshHttpError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  if (
    error instanceof ProgressPersistenceError ||
    error instanceof MutationPersistenceError ||
    error instanceof FlashcardPersistenceError
  )
    throw new HttpException(
      { code: error.code, message: error.code },
      error.status,
    );
  if (error instanceof ApplicationPgError && error.category === 'CHECK')
    throw new BadRequestException('Invalid operation input');
  throw new ServiceUnavailableException({
    code: 'RETRYABLE_SERVER_FAILURE',
    message: 'Operation could not be acknowledged. Retry the same operation.',
  });
}

const mediaDisabled: CommunityMediaPort = {
  capture: externalEffectUnavailable,
  link: externalEffectUnavailable,
  assertSyntheticRemoval: (url) => {
    if (url != null) externalEffectUnavailable();
  },
};

export function createFreshLocalDomainProviders(
  scope: DisposableRepositoryScope,
  transact: FreshAccountTransaction,
  timeline: string,
  users: PgUsersRepository,
): Provider[] {
  const lessons = new PgLessonsRepository(scope);
  const progress = new PgProgressesRepository(scope);
  const resets = new PgProgressResetsRepository(scope);
  const cards = new PgFlashcardsRepository(scope, {
    generateContext: (word) => Promise.resolve(disabledFlashcardContext(word)),
  });
  const community = new PgCommunityRepository(
    scope,
    mediaDisabled,
    () => new Date(),
  );
  const chat = new PgChatRepository(scope, {
    generateReply: externalEffectUnavailable,
  });
  const language = (value?: string) =>
    value === undefined ? undefined : targetLanguageCode(value);
  const timelineAdmission = {
    dataTimelineId: timeline,
    legacyReceipts: false,
  };
  const receipt = (operationId: string) => ({
    ...timelineAdmission,
    operationId,
  });
  const principal = <T>(
    owner: string,
    work: (tx: FoundationTx) => Promise<T>,
    readOnly = false,
  ) =>
    transact(async (tx) => {
      if (!(await users.findById(tx, owner))) return { missing: true } as const;
      return { missing: false, value: await work(tx) } as const;
    }, readOnly)
      .then((result) => {
        if (result.missing) throw new UnauthorizedException();
        return result.value;
      })
      .catch(freshHttpError);
  const post = (owner: string, command: CommunityMutation, key: string) =>
    principal(owner, (tx) =>
      community.mutate(tx, owner, command, receipt(key)),
    );
  return [
    {
      provide: UsersService,
      useValue: {
        updateProfile: (id: string, name?: string, targetLanguage?: string) =>
          principal(id, (tx) =>
            users.updateProfile(tx, id, { name, targetLanguage }),
          ),
      },
    },
    {
      provide: LessonsService,
      useValue: {
        findAll: (target?: string, level?: string) =>
          transact(
            (tx) => lessons.findAll(tx, language(target), level),
            true,
          ).catch(freshHttpError),
        findOne: (id: string) =>
          transact((tx) => lessons.findOne(tx, id), true).catch(freshHttpError),
      },
    },
    {
      provide: ProgressService,
      useValue: {
        getUserProgress: (id: string, target?: string) =>
          principal(
            id,
            (tx) => progress.snapshot(tx, id, language(target)),
            true,
          ),
        completeLesson: (
          id: string,
          lessonId: string,
          score: number,
          progressEpoch: number,
        ) =>
          principal(id, (tx) =>
            progress.complete(tx, id, { lessonId, score, progressEpoch }),
          ),
        resetProgress: (id: string, epoch: number, key: string) =>
          principal(id, (tx) =>
            resets.reset(tx, id, epoch, key, timelineAdmission),
          ),
        getResetReceipt: (id: string, epoch: number, key: string) =>
          principal(
            id,
            (tx) => resets.recover(tx, id, epoch, key, timelineAdmission),
            true,
          ),
      },
    },
    {
      provide: FlashcardsService,
      useValue: {
        getAll: (id: string, target?: string) =>
          principal(id, (tx) => cards.getAll(tx, id, language(target)), true),
        getDueCards: (id: string, target?: string) =>
          principal(id, (tx) => cards.getDue(tx, id, language(target)), true),
      },
    },
    {
      provide: FlashcardIdempotencyService,
      useValue: {
        execute: (
          owner: string,
          key: string | undefined,
          operation: string,
          payload: Record<string, unknown>,
        ) => {
          const { id, ...input } = payload;
          delete input.userId;
          let command: FlashcardMutation;
          switch (operation) {
            case 'create-flashcard':
              command = {
                type: 'create-flashcard',
                input: input as unknown as NewFlashcard,
              };
              break;
            case 'update-flashcard':
              command = { type: 'update-flashcard', id: id as string, input };
              break;
            case 'delete-flashcard':
              command = { type: 'delete-flashcard', id: id as string };
              break;
            case 'review-flashcard':
              command = {
                type: 'review-flashcard',
                id: id as string,
                score: payload.score as number,
              };
              break;
            default:
              throw new BadRequestException('Unsupported flashcard operation');
          }
          return principal(owner, (tx) =>
            cards.mutate(tx, owner, command, {
              ...timelineAdmission,
              operationId: key,
            }),
          );
        },
      },
    },
    {
      provide: CommunityService,
      useValue: {
        create: (
          owner: string,
          _name: string,
          learningLanguage: string,
          text: string,
          image: unknown,
          key: string,
        ) => {
          if (image !== undefined) externalEffectUnavailable();
          return principal(owner, async (tx) => {
            const user = await users.findById(tx, owner);
            if (!user) throw new ApplicationPgError('IDENTITY');
            return community.mutate(
              tx,
              owner,
              {
                type: 'community-create',
                authorName: user.name,
                learningLanguage,
                text,
              },
              receipt(key),
            );
          });
        },
        update: (
          id: string,
          owner: string,
          text: string,
          removeImage: boolean,
          image: unknown,
          key: string,
          expectedRevision: number,
        ) => {
          if (image !== undefined || removeImage) externalEffectUnavailable();
          return post(
            owner,
            { type: 'community-update', id, text, expectedRevision },
            key,
          );
        },
        delete: (
          id: string,
          owner: string,
          key: string,
          expectedRevision: number,
        ) =>
          post(owner, { type: 'community-delete', id, expectedRevision }, key),
        setLike: (id: string, owner: string, liked: boolean, key: string) =>
          post(owner, { type: 'community-reaction', id, liked }, key),
        findAll: (
          owner: string,
          page: number,
          limit: number,
          target?: string,
        ) =>
          principal(
            owner,
            (tx) => community.feed(tx, owner, page, limit, language(target)),
            true,
          ),
      },
    },
    {
      provide: AiCoachService,
      useValue: {
        getHistory: (owner: string, target?: string) =>
          principal(
            owner,
            (tx) => chat.getHistory(tx, owner, language(target)),
            true,
          ),
        clearHistory: (
          owner: string,
          target: string | undefined,
          key: string,
        ) =>
          principal(owner, (tx) =>
            chat.clear(tx, owner, language(target), receipt(key)),
          ),
        sendMessage: externalEffectUnavailable,
        checkWriting: externalEffectUnavailable,
      },
    },
  ];
}
