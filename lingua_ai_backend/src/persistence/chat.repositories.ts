import { maxLength } from 'class-validator';
import type { ApplicationDatabase } from './application-database';
import type { FoundationTx } from './application-transaction';
import {
  dataProperties,
  invalid,
  legacyMetadata,
  objectIdParameter,
  present,
} from './domain-row-mapping';
import {
  decodePayloadText,
  encodePayloadText,
  mapPayloadJson,
} from './pg-row-mapping';
import {
  disposableRepositoryScope,
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';
import {
  chatBarrierFields,
  chatBarrierRow,
  chatMessageRow,
  nextChatId,
  type ChatBarrierRecord,
  type ChatMessageRecord,
} from './chat-mapping';
import {
  assertChatReceipt,
  chatAdmission,
  chatFailure,
  chatRequestHash,
  PgChatReceiptsRepository,
  type ChatTestAdmission,
} from './chat-receipts.repository';
import {
  targetLanguageQuery,
  tryTargetLanguage,
} from '../common/target-language';

export interface ChatSendInput {
  message: string;
  language: 'en' | 'tr';
  targetLanguage?: string;
}
export interface SyntheticChatEffects {
  generateReply(
    this: void,
    message: string,
    language: 'en' | 'tr',
    targetLanguage: string,
  ): Promise<unknown>;
  now?: () => Date;
}
export interface ChatRepository {
  getHistory(
    tx: FoundationTx,
    ownerId: string,
    targetLanguage?: string,
  ): Promise<ChatMessageRecord[]>;
  getBarrier(
    tx: FoundationTx,
    ownerId: string,
    targetLanguage?: string,
  ): Promise<ChatBarrierRecord | null>;
  send(
    tx: FoundationTx,
    ownerId: string,
    input: ChatSendInput,
    admission: ChatTestAdmission,
  ): Promise<unknown>;
  clear(
    tx: FoundationTx,
    ownerId: string,
    targetLanguage: string | undefined,
    admission: ChatTestAdmission,
  ): Promise<unknown>;
}
function languageCode(value: unknown) {
  const code = tryTargetLanguage(value === undefined ? 'en' : value);
  if (!code) return invalid();
  return code;
}
export class PgChatRepository implements ChatRepository {
  private readonly receipts: PgChatReceiptsRepository;
  constructor(
    private readonly scope: DisposableRepositoryScope,
    private readonly effects: SyntheticChatEffects,
  ) {
    this.receipts = new PgChatReceiptsRepository(scope);
  }
  private now() {
    const now = this.effects.now?.() ?? new Date();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
      return invalid();
    return new Date(now);
  }
  private async owner(tx: FoundationTx, ownerId: string, lock = false) {
    if (typeof ownerId !== 'string' || !/^[0-9a-f]{24}$/i.test(ownerId))
      return chatFailure('AUTHENTICATED_USER_NOT_FOUND', 404);
    const id = objectIdParameter(ownerId);
    const result = await repositoryQuery(
      this.scope,
      tx,
      lock
        ? 'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE'
        : 'SELECT id FROM lc_app.users WHERE id=$1',
      [id],
    );
    if (!result.rowCount)
      return chatFailure('AUTHENTICATED_USER_NOT_FOUND', 404);
    return id;
  }
  async getHistory(tx: FoundationTx, ownerId: string, targetLanguage?: string) {
    const code = languageCode(targetLanguage),
      owner = await this.owner(tx, ownerId);
    // Filter decoded raw aliases before the limit. Unverified language_key cannot
    // authorize inclusion. NULLS LAST matches Mongo descending date/null order.
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      'SELECT * FROM lc_app.chat_messages WHERE user_id=$1 ORDER BY created_at DESC NULLS LAST,id DESC',
      [owner],
    );
    return result.rows
      .map(chatMessageRow)
      .filter((row) => targetLanguageQuery(code).test(row.targetLanguage))
      .slice(0, 50)
      .reverse()
      .map((row) => ({
        ...row,
        targetLanguage:
          tryTargetLanguage(row.targetLanguage) ?? row.targetLanguage,
      }));
  }
  async getBarrier(tx: FoundationTx, ownerId: string, targetLanguage?: string) {
    const code = languageCode(targetLanguage),
      owner = await this.owner(tx, ownerId);
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      'SELECT * FROM lc_app.chat_barriers WHERE user_id=$1 AND target_language=$2',
      [owner, code],
    );
    return result.rows[0] ? chatBarrierRow(result.rows[0]) : null;
  }
  private async advance(tx: FoundationTx, owner: string, code: string) {
    await repositoryQuery(
      this.scope,
      tx,
      `INSERT INTO lc_app.chat_barriers(id,user_id,target_language,revision) VALUES($1,$2,$3,0)
       ON CONFLICT (user_id,target_language) DO NOTHING`,
      [nextChatId(), owner, code],
    );
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      'SELECT * FROM lc_app.chat_barriers WHERE user_id=$1 AND target_language=$2 FOR UPDATE',
      [owner, code],
    );
    if (!result.rows[0]) return invalid();
    const raw = result.rows[0],
      barrier = chatBarrierRow(raw);
    if (barrier.revision === null) return invalid();
    const revision = (barrier.revision ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) return invalid();
    const meta = present(legacyMetadata(raw.legacy_meta, chatBarrierFields), [
      'revision',
    ]);
    await repositoryQuery(
      this.scope,
      tx,
      'UPDATE lc_app.chat_barriers SET revision=$1,legacy_meta=$2 WHERE id=$3 AND user_id=$4',
      [revision, JSON.stringify(meta), barrier._id, owner],
    );
  }
  async send(
    tx: FoundationTx,
    ownerId: string,
    input: ChatSendInput,
    options: ChatTestAdmission,
  ) {
    dataProperties(input, ['message', 'language', 'targetLanguage']);
    const { message, language } = input,
      code = languageCode(input.targetLanguage),
      admission = chatAdmission(options);
    if (
      typeof message !== 'string' ||
      !message.length ||
      !maxLength(message, 500) ||
      !['en', 'tr'].includes(language)
    )
      return invalid();
    // A persistently invalid payload must fail before any provider side effect.
    // The codec rejects ill-formed UTF-16 rather than silently replacing bytes.
    encodePayloadText(message);
    const hash = chatRequestHash({ message, language, targetLanguage: code }),
      owner = await this.owner(tx, ownerId, true);
    const receipt = await this.receipts.findReceipt(
      tx,
      owner,
      'ai-send',
      admission.operationId,
    );
    if (receipt) {
      assertChatReceipt(receipt, admission, hash);
      return receipt.result;
    }
    await this.advance(tx, owner, code);
    const encoded = mapPayloadJson(
      await this.effects.generateReply(message, language, code),
    );
    if (!encoded || typeof encoded !== 'object' || Array.isArray(encoded))
      return invalid();
    const reply = mapPayloadJson(encoded, true) as Record<string, unknown>;
    if (
      typeof reply.reply !== 'string' ||
      !reply.reply.trim() ||
      typeof reply.correction !== 'string'
    )
      return invalid();
    const records: ChatMessageRecord[] = [];
    // Deliberately separate statements: the enclosing caller transaction must
    // roll back the first message if the second write or receipt completion fails.
    for (const [role, text] of [
      ['user', message],
      ['assistant', reply.reply],
    ] as const) {
      const now = this.now();
      const saved = await repositoryQuery<Record<string, unknown>>(
        this.scope,
        tx,
        `INSERT INTO lc_app.chat_messages(id,user_id,target_language,language_key,role,message,created_at,updated_at)
         VALUES($1,$2,$3,$3,$4,$5,$6,$6) RETURNING *`,
        [nextChatId(), owner, code, role, encodePayloadText(text), now],
      );
      records.push(chatMessageRow(saved.rows[0]));
    }
    // Source receipts freeze JSON, including dates and public ObjectIds as strings.
    const result = JSON.parse(
      JSON.stringify({
        userMessage: records[0],
        assistantMessage: records[1],
        reply: reply.reply,
        correction: reply.correction,
        saved: true,
      }),
    ) as unknown;
    return (
      await this.receipts.insertComplete(tx, owner, {
        operationType: 'ai-send',
        operationId: admission.operationId,
        requestHash: hash,
        dataTimelineId: admission.dataTimelineId,
        result,
      })
    ).result;
  }
  async clear(
    tx: FoundationTx,
    ownerId: string,
    targetLanguage: string | undefined,
    options: ChatTestAdmission,
  ) {
    const code = languageCode(targetLanguage),
      admission = chatAdmission(options),
      hash = chatRequestHash({ targetLanguage: code });
    const owner = await this.owner(tx, ownerId, true);
    const receipt = await this.receipts.findReceipt(
      tx,
      owner,
      'ai-clear',
      admission.operationId,
    );
    if (receipt) {
      assertChatReceipt(receipt, admission, hash);
      return receipt.result;
    }
    await this.advance(tx, owner, code);
    const rows = await repositoryQuery<{ id: string; target_language: string }>(
      this.scope,
      tx,
      'SELECT id,target_language FROM lc_app.chat_messages WHERE user_id=$1',
      [owner],
    );
    const ids = rows.rows
      .filter((row) =>
        targetLanguageQuery(code).test(decodePayloadText(row.target_language)),
      )
      .map((row) => row.id);
    const deleted = await repositoryQuery(
      this.scope,
      tx,
      'DELETE FROM lc_app.chat_messages WHERE user_id=$1 AND id=ANY($2::text[])',
      [owner, ids],
    );
    const result = { success: true, deletedCount: deleted.rowCount ?? 0 };
    return (
      await this.receipts.insertComplete(tx, owner, {
        operationType: 'ai-clear',
        operationId: admission.operationId,
        requestHash: hash,
        dataTimelineId: admission.dataTimelineId,
        result,
      })
    ).result;
  }
}
// No Nest provider, HTTP adapter, startup hook or production mode.
export function createDisposableChat(
  database: ApplicationDatabase,
  confirmation: 'synthetic-chat-tests' | undefined,
  effects: SyntheticChatEffects,
) {
  const { scope, transactions } = disposableRepositoryScope(
    database,
    confirmation,
  );
  dataProperties(effects, ['generateReply', 'now']);
  if (
    typeof effects.generateReply !== 'function' ||
    (effects.now !== undefined && typeof effects.now !== 'function')
  )
    return invalid();
  const captured = Object.freeze({
    generateReply: effects.generateReply,
    now: effects.now,
  });
  return Object.freeze({
    transactions,
    chat: new PgChatRepository(scope, captured),
    receipts: new PgChatReceiptsRepository(scope),
  });
}
