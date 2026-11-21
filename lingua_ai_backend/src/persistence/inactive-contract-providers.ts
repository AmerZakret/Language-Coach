// Inactive composition only. Never register these providers in application modules.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  type Provider,
} from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { AuthService } from '../auth/auth.service';
import { JwtService } from '@nestjs/jwt';
import { LessonsService } from '../lessons/lessons.service';
import { FlashcardsService } from '../flashcards/flashcards.service';
import { FlashcardIdempotencyService } from '../flashcards/flashcard-idempotency.service';
import { AiCoachService } from '../ai-coach/ai-coach.service';
import { createIsolatedReadAdapters } from './isolated-read-adapters';
import { UsersService } from '../users/users.service';
import { ProgressService } from '../progress/progress.service';
import { CommunityService } from '../community/community.service';
import { MutationPersistenceError } from './mutation-receipts.repository';
import type { TextCommunityMutation } from './isolated-domain-repositories';
import {
  mutationProtocol,
  type TimelineHeaders,
} from '../compatibility/protocol-validation';
import { ServerTimelineError } from '../operations/mutation-timeline';
import { ApplicationDatabase } from './application-database';
import { IsolatedAuthority } from './isolated-authority';
import { createIsolatedServiceAdapters } from './isolated-service-adapters';
import { ProgressPersistenceError } from './progress.repositories';
import { ApplicationPgError } from './pg-errors';
import type { CoordinationProfile } from './resume-migrations';
import {
  FlashcardPersistenceError,
  operationKey,
} from './flashcard-operations.repository';
import { maxLength } from 'class-validator';
import type {
  FlashcardMutation,
  NewFlashcard,
} from './flashcards.repositories';
import { dataProperties } from './domain-row-mapping';
import {
  SyntheticInference,
  syntheticInferenceRefusal,
} from './synthetic-inference.test-support';
import { AiContextService } from '../flashcards/services/ai-context.service';
import { RateLimitError } from '../security/abuse-controls';
import { PronunciationService } from '../pronunciation/pronunciation.service';
import type { AssessPronunciationDto } from '../pronunciation/dto/assess-pronunciation.dto';
import type { PrincipalAllocation } from './principal-allocation';

interface RequestBinding {
  readonly allocationKey: unknown;
  readonly allocationToken: unknown;
  readonly bearer: string;
  readonly headers: TimelineHeaders;
  active: boolean;
  readonly login: boolean;
}
export function createInactiveContractProviders(
  database: ApplicationDatabase,
  authority: IsolatedAuthority,
  key: string,
  pin: {
    confirmation: 'synthetic-m4h-tests';
    dataTimelineId: string;
    generation: string;
  },
  profile: CoordinationProfile = 'm4b',
  metadata?: ApplicationDatabase,
  simulation?: 'synthetic-m6d-inference-only',
  allocation?: PrincipalAllocation,
) {
  if (profile === 'wp1-runtime' && simulation !== undefined)
    throw new ApplicationPgError('DISABLED');
  const inference =
    simulation === 'synthetic-m6d-inference-only'
      ? new SyntheticInference(async (id) => {
          const { user } = await bound(id);
          return Object.freeze({ ...user, _id: user.id });
        })
      : undefined;
  let commands: ReturnType<typeof createIsolatedServiceAdapters>;
  let reads: ReturnType<typeof createIsolatedReadAdapters>;
  try {
    commands = createIsolatedServiceAdapters(
      database,
      authority,
      key,
      pin,
      profile,
      inference,
    );
    reads = createIsolatedReadAdapters(
      database,
      authority,
      key,
      pin,
      profile,
      metadata,
    );
  } catch (error) {
    inference?.onModuleDestroy();
    throw error;
  }
  const timeline = pin.dataTimelineId; // capture before caller can mutate configuration
  const context = new AsyncLocalStorage<RequestBinding>();
  const responses = new WeakMap<RequestBinding, Response>();
  const unsupported = (): never => {
    throw new ServiceUnavailableException({
      code: 'PG_OPERATION_UNSUPPORTED',
      message: 'Operation is unavailable in this inactive adapter.',
    });
  };
  const current = () => {
    const binding = context.getStore();
    if (!binding?.active)
      throw new UnauthorizedException('User not found or session invalid');
    return binding;
  };
  async function boundary<T>(
    work: () => Promise<T>,
    lessonId?: string,
    operation = '',
  ): Promise<T> {
    try {
      return await work();
    } catch (e: unknown) {
      const providerRefusal = syntheticInferenceRefusal(e);
      const failure = providerRefusal ?? e;
      if (failure instanceof RateLimitError) {
        const binding = context.getStore();
        const response = binding && responses.get(binding);
        if (binding?.active && response && !response.headersSent)
          response.setHeader('Retry-After', String(failure.retryAfter));
      }
      if (providerRefusal) throw providerRefusal;
      if (e instanceof HttpException) throw e;
      if (e instanceof ProgressPersistenceError) {
        const messages: Record<string, string> = {
          MISSING_PROGRESS_EPOCH:
            operation === 'reset'
              ? 'A valid expected epoch is required'
              : 'A valid progress epoch is required',
          INVALID_PROGRESS_EPOCH:
            operation === 'reset'
              ? 'A valid expected epoch is required'
              : 'A valid progress epoch is required',
          INVALID_OPERATION_ID: 'A valid X-Idempotency-Key is required',
          STALE_PROGRESS_EPOCH: 'Progress was reset; this work is obsolete',
          STALE_RESET_EPOCH: 'Progress was reset; this work is obsolete',
          FUTURE_PROGRESS_EPOCH: 'Progress epoch is ahead of the server',
          FUTURE_RESET_EPOCH: 'Progress epoch is ahead of the server',
          RESET_IDEMPOTENCY_CONFLICT:
            'Idempotency key was used for a different request',
          RESET_NOT_COMMITTED: 'No committed reset receipt found',
        };
        if (e.code === 'LESSON_NOT_FOUND')
          throw new NotFoundException(`Lesson with ID ${lessonId} not found`);
        if (e.code === 'AUTHENTICATED_USER_NOT_FOUND')
          throw new NotFoundException('Authenticated user not found');
        if (
          e.code === 'SERVER_TIMELINE_CHANGED' ||
          e.code === 'RECEIPT_TIMELINE_UNVERIFIED'
        )
          throw new ServerTimelineError(e.code);
        if (messages[e.code])
          throw new HttpException(
            { code: e.code, message: messages[e.code] },
            e.status,
          );
      }
      if (e instanceof MutationPersistenceError) {
        if (e.code === 'INVALID_POST_ID')
          throw new BadRequestException('Invalid post ID');
        if (e.code === 'COMMUNITY_POST_NOT_FOUND')
          throw new NotFoundException('Community post not found');
        if (e.code === 'COMMUNITY_POST_FORBIDDEN')
          throw new ForbiddenException("Cannot mutate another user's post");
        if (
          e.code === 'SERVER_TIMELINE_CHANGED' ||
          e.code === 'RECEIPT_TIMELINE_UNVERIFIED'
        )
          throw new ServerTimelineError(e.code);
        const messages: Record<string, string> = {
          INVALID_OPERATION_ID: 'A valid X-Idempotency-Key is required',
          IDEMPOTENCY_CONFLICT: 'Operation key payload changed',
          INVALID_RESOURCE_REVISION: 'Expected revision is required',
          STALE_RESOURCE_REVISION:
            operation === 'community-delete'
              ? 'Post changed. Refresh before deleting.'
              : 'Post changed. Refresh before editing.',
        };
        if (e.code === 'POST_CONTENT_REQUIRED')
          throw new BadRequestException(
            operation === 'community-create'
              ? 'Post must contain either text or an image'
              : 'Post cannot be empty',
          );
        if (e.code === 'MEDIA_INTEGRATION_REQUIRED') return unsupported();
        if (messages[e.code])
          throw new HttpException(
            { code: e.code, message: messages[e.code] },
            e.status,
          );
      }
      if (e instanceof FlashcardPersistenceError) {
        if (
          e.code === 'SERVER_TIMELINE_CHANGED' ||
          e.code === 'RECEIPT_TIMELINE_UNVERIFIED'
        )
          throw new ServerTimelineError(e.code);
        if (e.code === 'INVALID_OPERATION_ID')
          throw new BadRequestException('Invalid X-Idempotency-Key');
        if (e.code === 'IDEMPOTENCY_CONFLICT')
          throw new ConflictException(
            'Idempotency key was used for a different request',
          );
        if (e.code === 'FLASHCARD_NOT_FOUND')
          throw new NotFoundException('Flashcard not found');
        if (e.code === 'FLASHCARD_OWNER_CHANGED')
          throw new ForbiddenException(
            'Access denied: Flashcard owner changed',
          );
        if (e.code === 'FLASHCARD_FORBIDDEN') {
          const action =
            operation === 'delete-flashcard'
              ? 'delete'
              : operation === 'review-flashcard'
                ? 'review'
                : 'edit';
          throw new ForbiddenException(
            `Access denied: Cannot ${action} another user's flashcards`,
          );
        }
        const messages: Record<string, string> = {
          INVALID_OPERATION_ID: 'Invalid X-Idempotency-Key',
          IDEMPOTENCY_CONFLICT:
            'Idempotency key was used for a different request',
          FLASHCARD_NOT_FOUND: 'Flashcard not found',
          FLASHCARD_FORBIDDEN: 'Access denied',
          FLASHCARD_OWNER_CHANGED: 'Access denied: Flashcard owner changed',
        };
        throw new HttpException(
          messages[e.code] ?? 'Flashcard operation refused',
          e.status,
        );
      }
      // An unknown COMMIT is never translated to a successful domain result.
      if (e instanceof ApplicationPgError) {
        database.emit({ event: 'transaction_failure', category: e.category });
        throw new ServiceUnavailableException({
          code:
            e.category === 'UNKNOWN_COMMIT'
              ? 'PG_OUTCOME_UNKNOWN'
              : 'BACKEND_NOT_READY',
          message: 'Backend is temporarily unavailable.',
        });
      }
      throw new ServiceUnavailableException({
        code: 'BACKEND_NOT_READY',
        message: 'Backend is temporarily unavailable.',
      });
    }
  }
  async function bound(id: string, mutation = false) {
    const b = current();
    const user = await boundary(() => commands.me(b.bearer));
    if (typeof id !== 'string' || user.id !== id.toLowerCase())
      throw new ForbiddenException();
    // Recheck lifetime after asynchronous admission, before issuing another command.
    if (!b.active)
      throw new UnauthorizedException('User not found or session invalid');
    if (mutation) {
      mutationProtocol(b.headers, 'ENFORCE_MUTATIONS', 'synthetic-m6b');
      if (b.headers['x-data-timeline'] === undefined)
        throw new ServerTimelineError('SERVER_TIMELINE_REQUIRED');
      if (b.headers['x-data-timeline'] !== timeline)
        throw new ServerTimelineError('SERVER_TIMELINE_CHANGED');
    }
    return { bearer: b.bearer, user };
  }
  const users = Object.freeze({
    findById: async (id: string) => {
      const { user } = await bound(id);
      // Existing JwtStrategy and serializeUser consume _id.toString(); no hash escapes.
      return Object.freeze({ ...user, _id: user.id });
    },
    updateProfile: async (
      id: string,
      name?: string,
      targetLanguage?: string,
    ) => {
      const { bearer } = await bound(id, true);
      if (
        name !== undefined &&
        (typeof name !== 'string' || !name.length || !maxLength(name, 100))
      )
        throw new BadRequestException('Invalid profile name');
      const user = await boundary(() =>
        commands.updateProfile(bearer, { name, targetLanguage }),
      );
      return Object.freeze({ ...user, _id: user.id });
    },
    findByEmail: async (email: string) => {
      const b = current();
      if (!b.login)
        throw new UnauthorizedException('User not found or session invalid');
      const user = await boundary(() => reads.loginUser(email));
      if (!b.active)
        throw new UnauthorizedException('User not found or session invalid');
      return user;
    },
    create: unsupported,
  });
  const progresses = Object.freeze({
    completeLesson: async (
      id: string,
      lessonId: string,
      score: number,
      progressEpoch: number,
    ) => {
      const { bearer } = await bound(id, true);
      return boundary(
        () =>
          commands.completeLesson(bearer, { lessonId, score, progressEpoch }),
        lessonId,
      );
    },
    resetProgress: async (
      id: string,
      expectedEpoch: number,
      operationId: string,
    ) => {
      const { bearer } = await bound(id, true);
      return boundary(
        () => commands.resetProgress(bearer, expectedEpoch, operationId),
        undefined,
        'reset',
      );
    },
    getResetReceipt: async (
      id: string,
      expectedEpoch: number,
      operationId: string,
    ) => {
      const { bearer } = await bound(id, true);
      return boundary(
        () => commands.getResetReceipt(bearer, expectedEpoch, operationId),
        undefined,
        'reset',
      );
    },
    getUserProgress: async (id: string, language?: string) => {
      const { bearer } = await bound(id);
      return boundary(() => reads.progress(bearer, language));
    },
  });
  async function community(
    id: string,
    command: TextCommunityMutation,
    operationId: string | undefined,
  ) {
    const { bearer } = await bound(id, true);
    return boundary(
      () => commands.community(bearer, command, operationId as string),
      undefined,
      command.type,
    );
  }
  const posts = Object.freeze({
    create: (
      id: string,
      _name: string,
      learningLanguage: string,
      text?: string,
      image?: Express.Multer.File,
      operationId?: string,
    ) => {
      if (image) return unsupported();
      if (!text)
        throw new BadRequestException(
          'Post must contain either text or an image',
        );
      return community(
        id,
        { type: 'community-create', learningLanguage, text },
        operationId,
      );
    },
    update: (
      postId: string,
      id: string,
      text: string | undefined,
      removeImage: boolean,
      image?: Express.Multer.File,
      operationId?: string,
      expectedRevision?: number,
    ) => {
      if (image || removeImage) return unsupported();
      return community(
        id,
        {
          type: 'community-update',
          id: postId,
          text,
          expectedRevision: expectedRevision as number,
        },
        operationId,
      );
    },
    delete: (
      postId: string,
      id: string,
      operationId: string,
      expectedRevision?: number,
    ) =>
      community(
        id,
        {
          type: 'community-delete',
          id: postId,
          expectedRevision: expectedRevision as number,
        },
        operationId,
      ),
    setLike: (
      postId: string,
      id: string,
      liked: boolean,
      operationId: string,
    ) =>
      community(
        id,
        { type: 'community-reaction', id: postId, liked },
        operationId,
      ),
    findAll: async (id: string, page = 1, limit = 10, language?: string) => {
      const { bearer } = await bound(id);
      return boundary(() => reads.feed(bearer, page, limit, language));
    },
  });
  class InactivePasswordAuth extends AuthService {
    register(name: string, email: string, password: string) {
      if (!allocation || profile !== 'wp1-runtime') return unsupported();
      const b = current();
      return boundary(() =>
        allocation.register(
          { name, email, password },
          b.allocationKey,
          b.allocationToken,
        ),
      );
    }
    guest() {
      if (!allocation || profile !== 'wp1-runtime') return unsupported();
      const b = current();
      return boundary(() =>
        allocation.guest(b.allocationKey, b.allocationToken),
      );
    }
    async login(email: string, password: string) {
      const b = current();
      if (!b.login)
        throw new UnauthorizedException('User not found or session invalid');
      const result = await super.login(email, password);
      await boundary(() => reads.assertCurrent());
      if (!b.active)
        throw new UnauthorizedException('User not found or session invalid');
      return result;
    }
  }
  const providers: Provider[] = [
    {
      provide: PronunciationService,
      useValue: Object.freeze({
        assess: async (
          file: Express.Multer.File,
          dto: AssessPronunciationDto,
        ) => {
          if (!inference) return unsupported();
          const captured = Object.freeze({ ...dto });
          const audio = file && { ...file, buffer: Buffer.from(file.buffer) };
          const b = current();
          const principal = await boundary(() => commands.me(b.bearer));
          const { user } = await bound(principal.id, true);
          const result = await boundary(() =>
            inference.runAs(user, () =>
              inference.assessPronunciation(audio, captured),
            ),
          );
          await boundary(() => reads.assertCurrent());
          await bound(user.id);
          return result;
        },
      }),
    },
    { provide: UsersService, useValue: users },
    { provide: ProgressService, useValue: progresses },
    { provide: CommunityService, useValue: posts },
    {
      provide: AuthService,
      inject: [UsersService, JwtService],
      useFactory: (users: UsersService, jwt: JwtService) =>
        new InactivePasswordAuth(users, jwt),
    },
    {
      provide: LessonsService,
      useValue: Object.freeze({
        findAll: (language?: string, level?: string) => {
          current();
          return boundary(() => reads.lessons(language, level));
        },
        findOne: (id: string) => {
          current();
          return boundary(() => reads.lesson(id));
        },
      }),
    },
    {
      provide: FlashcardsService,
      useValue: Object.freeze({
        getAll: async (id: string, language?: string) => {
          const { bearer } = await bound(id);
          return boundary(() => reads.cards(bearer, false, language));
        },
        getDueCards: async (id: string, language?: string) => {
          const { bearer } = await bound(id);
          return boundary(() => reads.cards(bearer, true, language));
        },
        create: unsupported,
        update: unsupported,
        delete: unsupported,
        review: unsupported,
      }),
    },
    {
      provide: FlashcardIdempotencyService,
      useValue: Object.freeze({
        // The controller callback carries a Mongo session contract. Never invoke
        // it or leak a PG transaction into it; dispatch a captured domain command.
        execute: async (
          id: string,
          operationId: string | undefined,
          type: string,
          input: Record<string, unknown>,
        ) => {
          dataProperties(
            input,
            type === 'create-flashcard'
              ? [
                  'userId',
                  'targetWord',
                  'turkishTranslation',
                  'targetLanguage',
                  'nativeLanguage',
                  'nativeTranslation',
                  'exampleSentence',
                  'note',
                ]
              : type === 'update-flashcard'
                ? [
                    'id',
                    'targetWord',
                    'turkishTranslation',
                    'targetLanguage',
                    'nativeLanguage',
                    'nativeTranslation',
                    'exampleSentence',
                    'note',
                  ]
                : type === 'review-flashcard'
                  ? ['id', 'score']
                  : ['id'],
          );
          input = Object.freeze({ ...input });
          let command: FlashcardMutation;
          if (type === 'delete-flashcard')
            command = { type, id: input.id as string };
          else if (type === 'review-flashcard')
            command = {
              type,
              id: input.id as string,
              score: input.score as number,
            };
          else if (
            simulation === 'synthetic-m6d-inference-only' &&
            type === 'create-flashcard'
          ) {
            const { userId, ...values } = input;
            if (userId !== id) throw new ForbiddenException();
            command = { type, input: values as unknown as NewFlashcard };
          } else if (
            simulation === 'synthetic-m6d-inference-only' &&
            type === 'update-flashcard'
          ) {
            const { id: cardId, ...values } = input;
            command = {
              type,
              id: cardId as string,
              input: values,
            };
          } else return unsupported();
          const { bearer, user } = await bound(id, true);
          // Require durable identity even though the legacy API permits unkeyed
          // card calls. Staging never guesses success after an uncertain commit.
          return boundary(
            () =>
              inference
                ? inference.runAs(user, () =>
                    commands.flashcard(
                      bearer,
                      command,
                      operationKey(operationId),
                    ),
                  )
                : commands.flashcard(
                    bearer,
                    command,
                    operationKey(operationId),
                  ),
            undefined,
            type,
          );
        },
      }),
    },
    {
      provide: AiCoachService,
      useValue: Object.freeze({
        getHistory: async (id: string, language?: string) => {
          const { bearer } = await bound(id);
          return boundary(() => reads.history(bearer, language));
        },
        clearHistory: async (
          id: string,
          language: string | undefined,
          operationId: string,
        ) => {
          const { bearer } = await bound(id, true);
          return boundary(() =>
            commands.clearHistory(bearer, language, operationId),
          );
        },
        sendMessage: async (
          id: string,
          message: string,
          language: 'en' | 'tr',
          targetLanguage: string | undefined,
          operationId: string,
        ) => {
          if (simulation !== 'synthetic-m6d-inference-only')
            return unsupported();
          const { bearer, user } = await bound(id, true);
          return boundary(() =>
            inference!.runAs(user, () =>
              commands.sendMessage(
                bearer,
                { message, language, targetLanguage },
                operationId,
              ),
            ),
          );
        },
        checkWriting: async (
          id: string,
          topic: string,
          text: string,
          language: string,
          targetLanguage: string,
        ) => {
          if (!inference) return unsupported();
          const { user } = await bound(id, true);
          const result = await boundary(() =>
            inference.runAs(user, () =>
              inference.checkWriting(id, topic, text, language, targetLanguage),
            ),
          );
          await boundary(() => reads.assertCurrent());
          await bound(id);
          return result;
        },
      }),
    },
  ];
  if (inference)
    providers.push(
      { provide: SyntheticInference, useValue: inference },
      { provide: AiContextService, useValue: inference.contextProvider },
    );
  return Object.freeze({
    providers,
    inference,
    middleware: (req: Request, res: Response, next: NextFunction) => {
      const b: RequestBinding = {
        allocationKey: req.headers['x-idempotency-key'],
        allocationToken: req.headers['x-allocation-token'],
        bearer:
          typeof req.headers.authorization === 'string'
            ? req.headers.authorization
            : '',
        headers: Object.freeze({
          'x-client-protocol': req.headers['x-client-protocol'],
          'x-data-timeline': req.headers['x-data-timeline'],
        }),
        active: true,
        login: req.method === 'POST' && /^\/auth\/login\/?$/i.test(req.path),
      };
      res.once('finish', () => {
        b.active = false;
      });
      res.once('close', () => {
        b.active = false;
      });
      responses.set(b, res);
      context.run(b, next);
    },
  });
}
