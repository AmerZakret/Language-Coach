import { createHash } from 'node:crypto';
import type { FoundationTx } from './application-transaction';
import { ApplicationPgError } from './pg-errors';
import { IDENTITY_V4 } from './pg-config';
import {
  dataProperties,
  invalid,
  objectIdParameter,
} from './domain-row-mapping';
import { mapPayloadJson } from './pg-row-mapping';
import {
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';
import {
  chatReceiptRow,
  nextChatId,
  type ChatReceiptRecord,
} from './chat-mapping';

export type ChatOperationType = 'ai-send' | 'ai-clear';
export interface ChatTestAdmission {
  dataTimelineId: string;
  legacyReceipts?: boolean;
  operationId: string;
}
export class ChatPersistenceError extends ApplicationPgError {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super('CHECK');
  }
}
export function chatFailure(code: string, status: number): never {
  throw new ChatPersistenceError(code, status);
}
export function chatOperationType(value: unknown): ChatOperationType {
  if (value !== 'ai-send' && value !== 'ai-clear') return invalid();
  return value;
}
export function chatOperationId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value))
    return chatFailure('INVALID_OPERATION_ID', 400);
  return value;
}
export function chatAdmission(value: ChatTestAdmission) {
  dataProperties(value, ['dataTimelineId', 'legacyReceipts', 'operationId']);
  const { dataTimelineId, legacyReceipts } = value;
  if (
    typeof dataTimelineId !== 'string' ||
    !IDENTITY_V4.test(dataTimelineId) ||
    (legacyReceipts !== undefined && typeof legacyReceipts !== 'boolean')
  )
    return invalid();
  return Object.freeze({
    dataTimelineId,
    legacyReceipts,
    operationId: chatOperationId(value.operationId),
  });
}
export function chatRequestHash(input: Record<string, unknown>) {
  return createHash('sha256')
    .update(
      JSON.stringify(
        Object.fromEntries(
          Object.entries(input).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        ),
      ),
    )
    .digest('hex');
}
export function assertChatReceipt(
  receipt: ChatReceiptRecord,
  admission: ChatTestAdmission,
  hash: string,
) {
  if (receipt.dataTimelineId === undefined && !admission.legacyReceipts)
    return chatFailure('RECEIPT_TIMELINE_UNVERIFIED', 409);
  if (
    receipt.dataTimelineId !== undefined &&
    receipt.dataTimelineId !== admission.dataTimelineId
  )
    return chatFailure('SERVER_TIMELINE_CHANGED', 409);
  if (receipt.requestHash !== hash)
    return chatFailure('IDEMPOTENCY_CONFLICT', 409);
  // A missing result cannot prove a completed mutation. Never acknowledge a no-op.
  if (receipt.result === undefined) return invalid();
}
export interface ChatReceiptsRepository {
  findReceipt(
    tx: FoundationTx,
    ownerId: string,
    type: ChatOperationType,
    key: string,
  ): Promise<ChatReceiptRecord | null>;
  insertComplete(
    tx: FoundationTx,
    ownerId: string,
    input: {
      operationType: ChatOperationType;
      operationId: string;
      requestHash: string;
      dataTimelineId: string;
      result: unknown;
    },
  ): Promise<ChatReceiptRecord>;
}
export class PgChatReceiptsRepository implements ChatReceiptsRepository {
  constructor(private readonly scope: DisposableRepositoryScope) {}
  async findReceipt(
    tx: FoundationTx,
    ownerId: string,
    type: ChatOperationType,
    key: string,
  ) {
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      'SELECT * FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_type=$2 AND operation_id=$3',
      [
        objectIdParameter(ownerId),
        chatOperationType(type),
        chatOperationId(key),
      ],
    );
    return result.rows[0] ? chatReceiptRow(result.rows[0]) : null;
  }
  async insertComplete(
    tx: FoundationTx,
    ownerId: string,
    input: {
      operationType: ChatOperationType;
      operationId: string;
      requestHash: string;
      dataTimelineId: string;
      result: unknown;
    },
  ) {
    dataProperties(input, [
      'operationType',
      'operationId',
      'requestHash',
      'dataTimelineId',
      'result',
    ]);
    const owner = objectIdParameter(ownerId),
      type = chatOperationType(input.operationType);
    const admission = chatAdmission({
      operationId: input.operationId,
      dataTimelineId: input.dataTimelineId,
    });
    const hash = input.requestHash,
      payload = JSON.stringify(mapPayloadJson(input.result));
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
      return invalid();
    await repositoryQuery(
      this.scope,
      tx,
      'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
      [owner],
    );
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `INSERT INTO lc_app.mutation_receipts(id,user_id,operation_type,operation_id,request_hash,data_timeline_id,result)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        nextChatId(),
        owner,
        type,
        admission.operationId,
        hash,
        admission.dataTimelineId,
        payload,
      ],
    );
    return chatReceiptRow(result.rows[0]);
  }
}
