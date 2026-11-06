import { createHash } from 'node:crypto';
import type { FoundationTx } from './application-transaction';
import { ApplicationPgError } from './pg-errors';
import {
  type Field,
  dataProperties,
  invalid,
  mapDomainRow,
  objectIdParameter,
} from './domain-row-mapping';
import {
  type DisposableRepositoryScope,
  repositoryQuery,
} from './repository-scope';
import { newFlashcardId } from './flashcard-mapping';

export const flashcardOperationTypes = [
  'create-flashcard',
  'update-flashcard',
  'delete-flashcard',
  'review-flashcard',
] as const;
export type FlashcardOperationType = (typeof flashcardOperationTypes)[number];
export interface FlashcardTestAdmission {
  dataTimelineId: string;
  legacyReceipts?: boolean;
  operationId?: string;
}
export interface FlashcardOperationRecord {
  _id: string;
  userId: string;
  operationId: string;
  operationType: FlashcardOperationType;
  requestHash: string;
  resourceId: string;
  dataTimelineId?: string | null;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
export class FlashcardPersistenceError extends ApplicationPgError {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super('CHECK');
  }
}
export function cardFailure(code: string, status: number): never {
  throw new FlashcardPersistenceError(code, status);
}
export function operationType(value: unknown): FlashcardOperationType {
  if (!flashcardOperationTypes.includes(value as FlashcardOperationType))
    return invalid();
  return value as FlashcardOperationType;
}
export function operationKey(key: unknown): string {
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key))
    return cardFailure('INVALID_OPERATION_ID', 400);
  return key;
}
export function captureAdmission(value: FlashcardTestAdmission) {
  dataProperties(value, ['dataTimelineId', 'legacyReceipts', 'operationId']);
  const { dataTimelineId, legacyReceipts, operationId } = value;
  if (
    typeof dataTimelineId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      dataTimelineId,
    ) ||
    (legacyReceipts !== undefined && typeof legacyReceipts !== 'boolean')
  )
    return invalid();
  if (operationId !== undefined) operationKey(operationId);
  return Object.freeze({ dataTimelineId, legacyReceipts, operationId });
}
export function assertCardReceipt(
  receipt: FlashcardOperationRecord,
  admission: FlashcardTestAdmission,
  hash: string,
) {
  if (receipt.dataTimelineId === undefined && !admission.legacyReceipts)
    return cardFailure('RECEIPT_TIMELINE_UNVERIFIED', 409);
  if (
    receipt.dataTimelineId !== undefined &&
    receipt.dataTimelineId !== admission.dataTimelineId
  )
    return cardFailure('SERVER_TIMELINE_CHANGED', 409);
  if (receipt.requestHash !== hash)
    return cardFailure('IDEMPOTENCY_CONFLICT', 409);
}
// Input is captured and DTO validated by the composition before hashing. Only
// top-level keys are sorted; aliases, null and omission remain original.
export function flashcardRequestHash(input: Record<string, unknown>) {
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
const fields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['operationId', 'operation_id', 'text'],
  ['operationType', 'operation_type', 'text'],
  ['requestHash', 'request_hash', 'text'],
  ['resourceId', 'resource_id', 'id'],
  ['dataTimelineId', 'data_timeline_id', 'text'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
export interface FlashcardOperationsRepository {
  findReceipt(
    tx: FoundationTx,
    ownerId: string,
    type: FlashcardOperationType,
    key: string,
  ): Promise<FlashcardOperationRecord | null>;
  insertComplete(
    tx: FoundationTx,
    ownerId: string,
    input: {
      operationType: FlashcardOperationType;
      operationId: string;
      requestHash: string;
      resourceId: string;
      dataTimelineId: string;
    },
  ): Promise<FlashcardOperationRecord>;
}
export class PgFlashcardOperationsRepository implements FlashcardOperationsRepository {
  constructor(private readonly scope: DisposableRepositoryScope) {}
  async findReceipt(
    tx: FoundationTx,
    ownerId: string,
    type: FlashcardOperationType,
    key: string,
  ) {
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      'SELECT * FROM lc_app.flashcard_operations WHERE user_id=$1 AND operation_type=$2 AND operation_id=$3',
      [objectIdParameter(ownerId), operationType(type), operationKey(key)],
    );
    return result.rows[0]
      ? (mapDomainRow(
          result.rows[0],
          fields,
        ) as unknown as FlashcardOperationRecord)
      : null;
  }
  async insertComplete(
    tx: FoundationTx,
    ownerId: string,
    input: {
      operationType: FlashcardOperationType;
      operationId: string;
      requestHash: string;
      resourceId: string;
      dataTimelineId: string;
    },
  ) {
    dataProperties(input, [
      'operationType',
      'operationId',
      'requestHash',
      'resourceId',
      'dataTimelineId',
    ]);
    const owner = objectIdParameter(ownerId),
      type = operationType(input.operationType),
      key = operationKey(input.operationId),
      resource = objectIdParameter(input.resourceId);
    const { requestHash } = input;
    const admission = captureAdmission({
      dataTimelineId: input.dataTimelineId,
    });
    if (typeof requestHash !== 'string' || !/^[0-9a-f]{64}$/.test(requestHash))
      return invalid();
    // Same app-PG owner-first order as all domain mutations. No provisional
    // receipt or resource rewrite: complete immutable evidence inserts once.
    await repositoryQuery(
      this.scope,
      tx,
      'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
      [owner],
    );
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      `INSERT INTO lc_app.flashcard_operations(id,user_id,operation_type,operation_id,request_hash,resource_id,data_timeline_id)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        newFlashcardId(),
        owner,
        type,
        key,
        requestHash,
        resource,
        admission.dataTimelineId,
      ],
    );
    return mapDomainRow(
      result.rows[0],
      fields,
    ) as unknown as FlashcardOperationRecord;
  }
}
