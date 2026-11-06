import { randomBytes, randomInt } from 'node:crypto';
import { type Field, mapDomainRow } from './domain-row-mapping';

export const chatMessageFields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['targetLanguage', 'target_language', 'text'],
  ['role', 'role', 'text'],
  ['message', 'message', 'text'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
export const chatBarrierFields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['targetLanguage', 'target_language', 'text'],
  ['revision', 'revision', 'counter'],
  ['__v', 'document_version', 'counter'],
] as const satisfies readonly Field[];
export const chatReceiptFields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['operationType', 'operation_type', 'text'],
  ['operationId', 'operation_id', 'text'],
  ['requestHash', 'request_hash', 'text'],
  ['result', 'result', 'json'],
  ['dataTimelineId', 'data_timeline_id', 'text'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
export interface ChatMessageRecord {
  _id: string;
  userId: string;
  targetLanguage: string;
  role: 'user' | 'assistant';
  message: string;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
export interface ChatBarrierRecord {
  _id: string;
  userId: string;
  targetLanguage: string;
  revision?: number | null;
  __v?: number | null;
}
export interface ChatReceiptRecord {
  _id: string;
  userId: string;
  operationType: 'ai-send' | 'ai-clear';
  operationId: string;
  requestHash: string;
  result?: unknown;
  dataTimelineId?: string | null;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
// Same ObjectId layout as B1. The counter preserves source pair order at tied dates.
const processPart = randomBytes(5);
let counter = randomInt(0x1000000);
export function nextChatId() {
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32BE(Math.floor(Date.now() / 1000));
  processPart.copy(bytes, 4);
  bytes.writeUIntBE((counter = (counter + 1) % 0x1000000), 9, 3);
  return bytes.toString('hex');
}
export const chatMessageRow = (row: Record<string, unknown>) =>
  mapDomainRow(row, chatMessageFields) as unknown as ChatMessageRecord;
export const chatBarrierRow = (row: Record<string, unknown>) =>
  mapDomainRow(row, chatBarrierFields) as unknown as ChatBarrierRecord;
export const chatReceiptRow = (row: Record<string, unknown>) =>
  mapDomainRow(row, chatReceiptFields) as unknown as ChatReceiptRecord;
