// LOCAL test composition only. Real public service/provider contracts; model
// transport is an in-process double. Never register in normal application modules.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { AiCoachService } from '../ai-coach/ai-coach.service';
import { AiContextService } from '../flashcards/services/ai-context.service';
import { AbuseControls } from '../security/abuse-controls';
import { ProviderBudget } from '../security/provider-budget';
import { HttpException } from '@nestjs/common';
import { ApplicationPgError } from './pg-errors';
import { PronunciationService } from '../pronunciation/pronunciation.service';
import type { AssessPronunciationDto } from '../pronunciation/dto/assess-pronunciation.dto';

// A privately minted refusal survives rollback; arbitrary HTTP exceptions and
// UNKNOWN_COMMIT/database failures cannot become a provider refusal.
const refusals = new WeakMap<object, HttpException>();
class SyntheticProviderRefusal extends ApplicationPgError {
  constructor(error: HttpException) {
    super('ABORTED');
    refusals.set(this, error);
  }
}
export const syntheticInferenceRefusal = (value: unknown) =>
  value && typeof value === 'object' ? refusals.get(value) : undefined;

interface Principal {
  id: string;
  isGuest?: boolean | null;
}
interface Transport {
  kind?: 'pronunciation';
  key: string;
  payload: unknown;
  fault?: 'malformed' | 'unavailable';
  hold?: () => Promise<void>;
}
const transport = new AsyncLocalStorage<Transport>();
const branded = new WeakSet<object>();
let installed = false;
function installTransport() {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.NODE_ENV === 'production'
  )
    throw Error('SYNTHETIC_INFERENCE_DISABLED');
  if (installed) return;
  const native = globalThis.fetch;
  globalThis.fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const t = transport.getStore();
    if (
      !t &&
      url.hostname !== 'generativelanguage.googleapis.com' &&
      url.hostname !== 'synthetic-pronunciation.invalid'
    )
      return native(input, init);
    if (t?.kind === 'pronunciation') {
      if (
        url.href !== 'http://synthetic-pronunciation.invalid/transcribe' ||
        init?.method !== 'POST' ||
        new Headers(init.headers).get('X-Service-Token') !== t.key ||
        init.redirect !== 'error' ||
        !(init.body instanceof FormData) ||
        !(init.body.get('audio') instanceof Blob)
      )
        throw Error('EXTERNAL_INFERENCE_DISABLED');
      await t.hold?.();
      if (init.signal?.aborted) throw Error('SYNTHETIC_PROVIDER_ABORTED');
      if (t.fault === 'unavailable') return new Response('', { status: 503 });
      return Response.json(t.fault === 'malformed' ? {} : t.payload);
    }
    // Never fall back to the real provider, including a call outside the private scope.
    if (
      !t ||
      url.hostname !== 'generativelanguage.googleapis.com' ||
      url.protocol !== 'https:' ||
      url.pathname !== '/v1beta/models/synthetic-local:generateContent' ||
      new Headers(init?.headers).get('x-goog-api-key') !== t.key ||
      url.search !== '' ||
      init?.redirect !== 'error' ||
      init?.method !== 'POST'
    )
      throw Error('EXTERNAL_INFERENCE_DISABLED');
    await t.hold?.();
    if (init.signal?.aborted) throw Error('SYNTHETIC_PROVIDER_ABORTED');
    if (t.fault === 'unavailable') return new Response('', { status: 503 });
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                text:
                  t.fault === 'malformed'
                    ? 'invalid JSON'
                    : JSON.stringify(t.payload),
              },
            ],
          },
        },
      ],
    });
  };
  installed = true;
}
export const isSyntheticInference = (v: unknown): v is SyntheticInference =>
  !!v &&
  typeof v === 'object' &&
  branded.has(v) &&
  Object.getPrototypeOf(v) === SyntheticInference.prototype;
export class SyntheticInference {
  readonly controls: AbuseControls;
  readonly budget: ProviderBudget;
  readonly contextProvider: AiContextService;
  readonly pronunciationProvider: PronunciationService;
  private readonly writer: AiCoachService;
  private readonly config: ConfigService;
  private readonly key = randomBytes(48).toString('hex');
  private fault?: 'malformed' | 'unavailable';
  private hold?: () => Promise<void>;
  private pronunciationFault?: 'malformed' | 'unavailable';
  private pronunciationHold?: () => Promise<void>;
  private readonly pronunciationConfig: ConfigService;
  constructor(ownerLookup: (id: string) => Promise<unknown>) {
    installTransport();
    if (typeof ownerLookup !== 'function')
      throw Error('SYNTHETIC_INFERENCE_DISABLED');
    this.controls = new AbuseControls();
    this.budget = new ProviderBudget(this.controls);
    const config = new ConfigService({
      AI_ENABLED: 'true',
      GEMINI_API_KEY: this.key,
      GEMINI_MODEL: 'synthetic-local',
      PROVIDER_MAX_RETRIES: 0,
    });
    this.config = config;
    this.contextProvider = new AiContextService(config, this.budget);
    this.pronunciationConfig = new ConfigService({
      AI_ENABLED: 'false',
      PRONUNCIATION_ENABLED: 'true',
      PRONUNCIATION_SERVICE_URL: 'http://synthetic-pronunciation.invalid',
      PRONUNCIATION_SERVICE_TOKEN: this.key,
      PROVIDER_MAX_RETRIES: 0,
    });
    this.pronunciationProvider = new PronunciationService(
      this.pronunciationConfig,
      this.budget,
    );
    // This read bridge is only the public checkWriting user lookup. All Mongo
    // persistence/session/lifecycle methods remain absent and fail closed.
    const users = Object.freeze({
      findById: (id: string) => Object.freeze({ exec: () => ownerLookup(id) }),
    });
    this.writer = new AiCoachService(
      config,
      undefined as never,
      users as never,
      undefined as never,
      undefined as never,
      this.budget,
    );
    branded.add(this);
  }
  runAs<T>(owner: Principal, work: () => Promise<T>) {
    return this.budget.context.run(
      { owner: owner.id, ip: '127.0.0.1', guest: owner.isGuest === true },
      work,
    );
  }
  generateContext(word: string, translation: string, language: string) {
    return this.providerResult(() =>
      transport.run(
        {
          key: this.key,
          payload: {
            sentences: [`Synthetic ${language}: ${word} / ${translation}`],
            mnemonic: 'Synthetic fixture',
          },
        },
        () => this.contextProvider.generateContext(word, translation, language),
      ),
    );
  }
  generateReply(message: string) {
    return this.providerResult(() =>
      this.budget.run('chat', () =>
        Promise.resolve({ reply: `Synthetic: ${message}`, correction: '' }),
      ),
    );
  }
  private async providerResult<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof HttpException) throw new SyntheticProviderRefusal(e);
      throw e;
    }
  }
  checkWriting(
    id: string,
    topic: string,
    text: string,
    language: string,
    target: string,
  ) {
    return transport.run(
      {
        key: this.key,
        payload: {
          grammarScore: 80,
          vocabularyScore: 85,
          clarityScore: 90,
          overallScore: 85,
          corrections: [],
          feedback: 'Synthetic local evaluation',
          improvedVersion: text,
        },
        fault: this.fault,
        hold: this.hold,
      },
      () => this.writer.checkWriting(id, topic, text, language, target),
    );
  }
  setWritingFault(fault?: 'malformed' | 'unavailable') {
    this.fault = fault;
  }
  assessPronunciation(file: Express.Multer.File, dto: AssessPronunciationDto) {
    return transport.run(
      {
        kind: 'pronunciation',
        key: this.key,
        payload: {
          recognizedText: 'Synthetic speech',
          detectedLanguage: 'en',
          languageProbability: 1,
        },
        fault: this.pronunciationFault,
        hold: this.pronunciationHold,
      },
      () => this.pronunciationProvider.assess(file, dto),
    );
  }
  setPronunciationFault(fault?: 'malformed' | 'unavailable') {
    this.pronunciationFault = fault;
  }
  setPronunciationDeadlineForTest(ms: 500) {
    this.pronunciationConfig.set('PROVIDER_PRONUNCIATION_TIMEOUT_MS', ms);
  }
  holdPronunciation() {
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((r) => {
      entered = r;
    });
    const gate = new Promise<void>((r) => {
      release = r;
    });
    this.pronunciationHold = () => {
      entered();
      return gate;
    };
    return {
      entered: ready,
      release: () => {
        this.pronunciationHold = undefined;
        release();
      },
    };
  }
  setWritingDeadlineForTest(ms: 500) {
    this.config.set('PROVIDER_WRITING_TIMEOUT_MS', ms);
  }
  holdWriting() {
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((r) => {
        entered = r;
      }),
      gate = new Promise<void>((r) => {
        release = r;
      });
    this.hold = () => {
      entered();
      return gate;
    };
    return {
      entered: ready,
      release: () => {
        this.hold = undefined;
        release();
      },
    };
  }
  onModuleDestroy() {
    this.controls.onModuleDestroy();
  }
}
