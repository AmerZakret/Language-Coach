import { createHash } from 'node:crypto';
import type { FoundationTx } from './application-transaction';
import { ApplicationPgError } from './pg-errors';
import { IDENTITY_V4 } from './pg-config';
import {
  dataProperties,
  invalid,
  objectIdParameter,
  mapDomainRow,
} from './domain-row-mapping';
import { mapPayloadJson } from './pg-row-mapping';
import {
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';
import {
  nextChatId,
  chatReceiptFields,
  type ChatReceiptRecord,
} from './chat-mapping';

export type MutationOperationType =
  | 'ai-send'
  | 'ai-clear'
  | 'community-create'
  | 'community-update'
  | 'community-delete'
  | 'community-reaction';
export interface MutationReceiptRecord<
  Operation extends MutationOperationType = MutationOperationType,
> extends Omit<ChatReceiptRecord, 'operationType'> {
  operationType: Operation;
}
export interface MutationTestAdmission {
  dataTimelineId: string;
  legacyReceipts?: boolean;
  operationId: string;
}
export class MutationPersistenceError extends ApplicationPgError {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super('CHECK');
  }
}
export function mutationFailure(code: string, status: number): never {
  throw new MutationPersistenceError(code, status);
}
export function mutationOperationType(value: unknown): MutationOperationType {
  if (
    ![
      'ai-send',
      'ai-clear',
      'community-create',
      'community-update',
      'community-delete',
      'community-reaction',
    ].includes(value as string)
  )
    return invalid();
  return value as MutationOperationType;
}
export function mutationOperationId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value))
    return mutationFailure('INVALID_OPERATION_ID', 400);
  return value;
}
export function mutationAdmission(value: MutationTestAdmission) {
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
    operationId: mutationOperationId(value.operationId),
  });
}
export function mutationRequestHash(input: Record<string, unknown>) {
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
export function assertMutationReceipt(
  receipt: MutationReceiptRecord,
  admission: MutationTestAdmission,
  hash: string,
) {
  if (receipt.dataTimelineId === undefined && !admission.legacyReceipts)
    return mutationFailure('RECEIPT_TIMELINE_UNVERIFIED', 409);
  if (
    receipt.dataTimelineId !== undefined &&
    receipt.dataTimelineId !== admission.dataTimelineId
  )
    return mutationFailure('SERVER_TIMELINE_CHANGED', 409);
  if (receipt.requestHash !== hash)
    return mutationFailure('IDEMPOTENCY_CONFLICT', 409);
  // A missing result cannot prove a completed mutation. Never acknowledge a no-op.
  if (receipt.result === undefined) return invalid();
}
export interface MutationReceiptsRepository<
  Operation extends MutationOperationType,
> {
  findReceipt(
    tx: FoundationTx,
    ownerId: string,
    type: Operation,
    key: string,
  ): Promise<MutationReceiptRecord<Operation> | null>;
  insertComplete(
    tx: FoundationTx,
    ownerId: string,
    input: {
      operationType: Operation;
      operationId: string;
      requestHash: string;
      dataTimelineId: string;
      result: unknown;
    },
  ): Promise<MutationReceiptRecord<Operation>>;
}
export class PgMutationReceiptsRepository<
  Operation extends MutationOperationType,
> implements MutationReceiptsRepository<Operation> {
  private readonly allowed: readonly Operation[];
  constructor(
    private readonly scope: DisposableRepositoryScope,
    allowed: readonly Operation[],
  ) {
    this.allowed = Object.freeze([...allowed]);
  }
  private type(value: unknown): Operation {
    const type = mutationOperationType(value);
    if (!this.allowed.includes(type as Operation)) return invalid();
    return type as Operation;
  }
  private row(row: Record<string, unknown>) {
    const receipt = mapDomainRow(
      row,
      chatReceiptFields,
    ) as unknown as MutationReceiptRecord<Operation>;
    this.type(receipt.operationType);
    return receipt;
  }
  async findReceipt(
    tx: FoundationTx,
    ownerId: string,
    type: Operation,
    key: string,
  ) {
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      'SELECT * FROM lc_app.mutation_receipts WHERE user_id=$1 AND operation_type=$2 AND operation_id=$3',
      [objectIdParameter(ownerId), this.type(type), mutationOperationId(key)],
    );
    return result.rows[0] ? this.row(result.rows[0]) : null;
  }
  async insertComplete(
    tx: FoundationTx,
    ownerId: string,
    input: {
      operationType: Operation;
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
      type = this.type(input.operationType);
    const admission = mutationAdmission({
      operationId: input.operationId,
      dataTimelineId: input.dataTimelineId,
    });
    const hash = input.requestHash,
      payload = JSON.stringify(mapPayloadJson(input.result));
    // pg decodes both JSON null and SQL NULL to JS null. Preserve the explicit
    // result presence so row mapping does not reject a completed null result.
    const metadata = JSON.stringify({
      v: 1,
      absent: [],
      null: payload === 'null' ? ['result'] : [],
      bsonTypes: {},
      defaultProjection: [],
    });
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
      `INSERT INTO lc_app.mutation_receipts(id,user_id,operation_type,operation_id,request_hash,data_timeline_id,result,legacy_meta)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        nextChatId(),
        owner,
        type,
        admission.operationId,
        hash,
        admission.dataTimelineId,
        payload,
        metadata,
      ],
    );
    return this.row(result.rows[0]);
  }
}
