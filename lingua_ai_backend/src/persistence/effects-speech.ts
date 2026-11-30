// Explicit disposable WP2 capability. Never registered by AppModule.
import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { EffectJournal, type EffectOperation } from './effect-journal';
import { ASR_MODEL_ID } from './isolated-authority';
import { ApplicationPgError } from './pg-errors';
import { dataProperties } from './domain-row-mapping';
import { targetLanguageCode } from '../common/target-language';
import { AssessPronunciationDto } from '../pronunciation/dto/assess-pronunciation.dto';
import { PronunciationService } from '../pronunciation/pronunciation.service';
import { AbuseControls } from '../security/abuse-controls';
import { ProviderBudget } from '../security/provider-budget';
import { PgUsersRepository } from './users.repository';
import { mapPayloadJson } from './pg-row-mapping';

export interface SpeechEffectConfiguration {
  endpoint: 'http://pronunciation:8001';
  serviceToken: string;
  binding: string;
  model: typeof ASR_MODEL_ID;
  timeoutMs: number;
}
const digest = (v: string | Buffer) =>
  createHash('sha256').update(v).digest('hex');
const instances = new WeakSet<EffectsSpeech>();
export const isEffectsSpeech = (v: EffectsSpeech) =>
  instances.has(v) && Object.getPrototypeOf(v) === EffectsSpeech.prototype;
type Receipt = Record<string, unknown> & {
  resultJson: string;
  receiptSha256: string;
};
type Outcome = { receipt: Receipt; assessment: unknown };

export class EffectsSpeech {
  private readonly config: Readonly<SpeechEffectConfiguration>;
  private readonly controls: AbuseControls;
  private readonly budget: ProviderBudget;
  private readonly scorer: PronunciationService;
  private closed = false;
  constructor(
    readonly journal: EffectJournal,
    config: SpeechEffectConfiguration,
    confirmation: 'isolated-wp2-only',
  ) {
    dataProperties(config, [
      'endpoint',
      'serviceToken',
      'binding',
      'model',
      'timeoutMs',
    ]);
    if (
      confirmation !== 'isolated-wp2-only' ||
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      process.env.NODE_ENV === 'production' ||
      Object.getPrototypeOf(journal) !== EffectJournal.prototype ||
      journal.externalEvidence !== undefined ||
      config.endpoint !== 'http://pronunciation:8001' ||
      config.model !== ASR_MODEL_ID ||
      !/^wp2-[a-z0-9-]{1,64}$/.test(config.binding) ||
      !/^[A-Za-z0-9_+/=-]{32,256}$/.test(config.serviceToken) ||
      new Set(config.serviceToken).size < 12 ||
      !Number.isInteger(config.timeoutMs) ||
      config.timeoutMs < 500 ||
      config.timeoutMs > 40000
    )
      throw new ApplicationPgError('CONFIGURATION');
    this.config = Object.freeze({ ...config });
    this.controls = new AbuseControls();
    this.budget = new ProviderBudget(this.controls);
    const scoring = new ConfigService({ AI_ENABLED: false });
    (scoring as unknown as { skipProcessEnv: boolean }).skipProcessEnv = true;
    this.scorer = new PronunciationService(scoring);
    instances.add(this);
  }
  close() {
    this.closed = true;
    this.controls.onModuleDestroy();
  }
  private async request(path: string, init: RequestInit = {}) {
    if (this.closed) throw new ApplicationPgError('SHUTDOWN');
    try {
      const response = await fetch(this.config.endpoint + path, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.timeoutMs),
        headers: {
          ...init.headers,
          'X-Service-Token': this.config.serviceToken,
        },
      });
      const reader = response.body?.getReader();
      if (!reader) throw new ApplicationPgError('DATABASE');
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const r = await reader.read();
          if (r.done) break;
          size += r.value.length;
          if (size > 131072) throw new ApplicationPgError('IDENTITY');
          chunks.push(r.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return { status: response.status, value };
    } catch (error) {
      if (error instanceof ApplicationPgError) throw error;
      throw new ApplicationPgError('TIMEOUT');
    }
  }
  async checkAvailability() {
    const r = await this.request('/health/ready'),
      v = r.value as {
        status?: string;
        durableJobs?: { binding?: string; model?: string };
      };
    if (
      r.status !== 200 ||
      v?.status !== 'ready' ||
      v.durableJobs?.binding !== this.config.binding ||
      v.durableJobs.model !== this.config.model
    )
      throw new ApplicationPgError('IDENTITY');
  }
  private spec(op: EffectOperation) {
    return {
      id: op.id,
      tenant: digest(op.tenant),
      owner: digest(op.tenant + ':' + op.owner_id),
      request: op.request_sha256,
      audio: op.plan.audioHash,
      timeline: op.timeline_id,
      generation: String(op.generation),
    };
  }
  private headers(op: EffectOperation) {
    return Object.fromEntries(
      Object.entries(this.spec(op)).map(([k, v]) => [
        'x-asr-' + (k === 'id' ? 'job-id' : k),
        String(v),
      ]),
    );
  }
  private validate(op: EffectOperation, value: unknown): Receipt {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new ApplicationPgError('IDENTITY');
    const r = value as Receipt,
      spec = this.spec(op);
    if (
      Object.entries(spec).some(([k, v]) => r[k] !== v) ||
      r.state !== 'RESULT' ||
      r.model !== this.config.model ||
      r.binding !== this.config.binding ||
      r.language !== op.plan.language ||
      typeof r.resultJson !== 'string' ||
      Buffer.byteLength(r.resultJson) > 65536 ||
      digest(r.resultJson) !== r.receiptSha256
    )
      throw new ApplicationPgError('IDENTITY');
    return r;
  }
  private async executeNative(
    op: EffectOperation,
    audio: Buffer,
    mime: string,
    observe: boolean,
  ): Promise<Outcome> {
    let r = observe
      ? await this.request('/jobs/' + op.id, { headers: this.headers(op) })
      : undefined;
    if (
      !r ||
      r.status === 404 ||
      (r.status === 200 &&
        (r.value as { state?: string })?.state === 'PREPARED')
    ) {
      const form = new FormData();
      form.append(
        'audio',
        new Blob([new Uint8Array(audio)], { type: mime }),
        'synthetic-input',
      );
      form.append('language', String(op.plan.language));
      r = await this.request('/transcribe', {
        method: 'POST',
        headers: this.headers(op),
        body: form,
      });
    }
    if (r.status !== 200) return this.journal.pending();
    const receipt = this.validate(op, r.value),
      outcome = JSON.parse(receipt.resultJson) as {
        outcome: string;
        code?: string;
        status?: number;
        transcription?: {
          recognizedText?: string;
          detectedLanguage?: string;
          languageProbability?: number;
        };
      };
    if (outcome.outcome === 'REJECTED') {
      if (
        ![
          'INVALID_AUDIO',
          'AUDIO_TOO_LARGE',
          'AUDIO_TOO_LONG',
          'UNSUPPORTED_AUDIO',
          'EMPTY_AUDIO',
        ].includes(outcome.code ?? '') ||
        ![400, 413, 415, 422].includes(outcome.status ?? 0)
      )
        throw new ApplicationPgError('IDENTITY');
      return {
        receipt,
        assessment: { rejected: outcome.code, status: outcome.status },
      };
    }
    const t = outcome.transcription;
    if (
      outcome.outcome !== 'SUCCESS' ||
      typeof t?.recognizedText !== 'string' ||
      t.recognizedText.length > 4000 ||
      t.detectedLanguage !== op.plan.language ||
      !Number.isFinite(t.languageProbability) ||
      t.languageProbability! < 0 ||
      t.languageProbability! > 1
    )
      throw new ApplicationPgError('IDENTITY');
    const assessment = await this.scorer.evaluateTranscript(
      op.plan.input as AssessPronunciationDto,
      t.recognizedText,
    );
    return {
      receipt,
      assessment: {
        ...assessment,
        provider: 'faster_whisper_local',
        feedbackProvider: 'deterministic',
      },
    };
  }
  async assess(
    bearer: string,
    key: string,
    file: Express.Multer.File,
    dto: AssessPronunciationDto,
  ) {
    if (this.closed) throw new ApplicationPgError('SHUTDOWN');
    if (
      !file ||
      !Buffer.isBuffer(file.buffer) ||
      !file.buffer.length ||
      file.buffer.length > 10485760 ||
      typeof file.mimetype !== 'string' ||
      !/^(audio\/(wav|x-wav|wave|mpeg|mp3|ogg|webm|mp4|x-m4a)|video\/webm)$/.test(
        file.mimetype,
      )
    )
      throw new BadRequestException('Invalid audio');
    dataProperties(dto, [
      'targetText',
      'targetLanguage',
      'nativeTranslation',
      'nativeLanguage',
      'sourceType',
    ]);
    if (
      typeof dto.targetText !== 'string' ||
      !dto.targetText.trim() ||
      dto.targetText.length > 1000
    )
      throw new BadRequestException('Invalid target text');
    if (
      (dto.nativeTranslation !== undefined &&
        (typeof dto.nativeTranslation !== 'string' ||
          dto.nativeTranslation.length > 500)) ||
      (dto.nativeLanguage !== undefined &&
        (typeof dto.nativeLanguage !== 'string' ||
          dto.nativeLanguage.length > 64)) ||
      (dto.sourceType !== undefined &&
        !['flashcard', 'lesson', 'manual'].includes(dto.sourceType))
    )
      throw new BadRequestException('Invalid assessment metadata');
    // Nest DTO instances contain optional undefined fields. Persist the JSON
    // request, never an undefined value or a mutable class instance.
    const captured = Object.fromEntries(
      Object.entries(dto).filter(([, v]) => v !== undefined),
    );
    const language = targetLanguageCode(dto.targetLanguage),
      audio = Buffer.from(file.buffer);
    const input = {
      ...captured,
      audioHash: digest(audio),
      bytes: audio.length,
      mime: file.mimetype,
    };
    let op =
      (await this.journal.observe(bearer, 'pronunciation', key, input)) ??
      (await this.journal.prepare(bearer, 'pronunciation', key, input, {
        input: captured,
        audioHash: input.audioHash,
        language,
        model: this.config.model,
      }));
    if (
      op.plan.model !== this.config.model ||
      op.plan.audioHash !== input.audioHash
    )
      throw new ConflictException('Effect identity conflict');
    const intent = () => ({
      operationId: op.id,
      ownerHash: digest(op.tenant + ':' + op.owner_id),
      requestHash: op.request_sha256,
      model: this.config.model,
    });
    const persist = async (value: Outcome) => {
      this.validate(op, value.receipt);
      if (op.state === 'RESULT' || op.state === 'COMPLETE') {
        if (
          !isDeepStrictEqual(mapPayloadJson(op.result), mapPayloadJson(value))
        )
          throw new ApplicationPgError('IDENTITY');
      } else op = await this.journal.result(bearer, op, value);
    };
    if (op.state !== 'PREPARED') {
      const resumed = await this.journal.authority.resumeEffect<Outcome>(
        intent(),
        async () => {
          op = await this.journal.recoverClaim(bearer, op);
        },
        async (known) =>
          known ?? this.executeNative(op, audio, file.mimetype, true),
        persist,
      );
      // Claim committed before authority admission is safely recoverable: no
      // external/native execution is permitted without the matching intent.
      if (!resumed && !['RESULT', 'COMPLETE'].includes(op.state))
        op = await this.journal.recoverClaim(bearer, op);
      else if (!resumed) throw new ApplicationPgError('IDENTITY');
    }
    if (op.state === 'PREPARED' || op.state === 'DISPATCHED') {
      const guest = await this.journal.transact(
        bearer,
        async (tx, owner) =>
          (await new PgUsersRepository(this.journal.scope).findById(tx, owner))
            ?.isGuest !== false,
      );
      await this.budget.context.run(
        { owner: op.tenant + ':' + op.owner_id, ip: 'isolated-wp2', guest },
        () =>
          this.budget.run('pronunciation', async () => {
            if (op.state === 'PREPARED') {
              const claimed = await this.journal.claim(bearer, op.id);
              if (!claimed.claimed) return this.journal.pending();
              op = claimed.operation;
            }
            await this.journal.authority.createInferenceEffect(
              intent(),
              () => this.executeNative(op, audio, file.mimetype, false),
              persist,
            );
          }),
      );
    }
    if (op.state !== 'RESULT' && op.state !== 'COMPLETE')
      return this.journal.pending();
    const outcome = op.result as Outcome;
    this.validate(op, outcome.receipt);
    if (op.state !== 'COMPLETE')
      await this.journal.transact(bearer, (tx, owner) =>
        this.journal.record(tx, owner, op, 'COMPLETE'),
      );
    const a = outcome.assessment as { rejected?: string; status?: number };
    if (a.rejected) throw new HttpException({ code: a.rejected }, a.status!);
    return outcome.assessment;
  }
}
