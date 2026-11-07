import { invalid } from './domain-row-mapping';
import type { DisposableRepositoryScope } from './repository-scope';
import {
  PgMutationReceiptsRepository,
  type MutationReceiptsRepository,
} from './mutation-receipts.repository';
export {
  MutationPersistenceError as ChatPersistenceError,
  mutationFailure as chatFailure,
  mutationOperationId as chatOperationId,
  mutationAdmission as chatAdmission,
  mutationRequestHash as chatRequestHash,
  assertMutationReceipt as assertChatReceipt,
  type MutationTestAdmission as ChatTestAdmission,
} from './mutation-receipts.repository';
export type ChatOperationType = 'ai-send' | 'ai-clear';
export type ChatReceiptsRepository =
  MutationReceiptsRepository<ChatOperationType>;
export function chatOperationType(value: unknown): ChatOperationType {
  if (value !== 'ai-send' && value !== 'ai-clear') return invalid();
  return value;
}
// Keep B4's API closed to Community types while reusing complete receipt SQL.
export class PgChatReceiptsRepository extends PgMutationReceiptsRepository<ChatOperationType> {
  constructor(scope: DisposableRepositoryScope) {
    super(scope, ['ai-send', 'ai-clear']);
  }
}
