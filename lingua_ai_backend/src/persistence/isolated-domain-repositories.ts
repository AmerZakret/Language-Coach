import {
  type IsolatedWriteTransactions,
  type IsolatedWriteTx,
} from './isolated-write-transaction';
import {
  assertIsolatedRepositoryScope,
  type DisposableRepositoryScope,
} from './repository-scope';
import { PgFlashcardsRepository } from './flashcards.repositories';
import { operationKey } from './flashcard-operations.repository';
import { PgChatRepository } from './chat.repositories';
import {
  PgCommunityRepository,
  type CommunityMutation,
} from './community.repositories';
import { SyntheticCommunityMedia } from './community-media';
import { PgUsersRepository } from './users.repository';
import { dataProperties, invalid } from './domain-row-mapping';
import { mutationOperationId } from './mutation-receipts.repository';
import { ApplicationPgError } from './pg-errors';

export type TextCommunityMutation =
  | { type: 'community-create'; learningLanguage: string; text: string }
  | {
      type: 'community-update';
      id: string;
      expectedRevision: number;
      text?: string;
    }
  | { type: 'community-delete'; id: string; expectedRevision: number }
  | { type: 'community-reaction'; id: string; liked: boolean };

/** Internal composition only. Every exposed mutation uses the same fenced
 * client/principal/timeline; no provider, prepared image or raw receipt writer. */
export function isolatedDatabaseDomains(
  transactions: IsolatedWriteTransactions,
  scope: DisposableRepositoryScope,
) {
  assertIsolatedRepositoryScope(scope, transactions);
  const unsupported = (): never => {
    throw new ApplicationPgError('DISABLED');
  };
  const cards = new PgFlashcardsRepository(scope, {
    generateContext: unsupported,
  });
  const chat = new PgChatRepository(scope, { generateReply: unsupported });
  const community = new PgCommunityRepository(
    scope,
    new SyntheticCommunityMedia(),
    () => new Date(),
  );
  const users = new PgUsersRepository(scope);
  const admission = (tx: IsolatedWriteTx, key: string) => ({
    dataTimelineId: transactions.timeline(tx),
    legacyReceipts: false,
    operationId: mutationOperationId(key),
  });
  return Object.freeze({
    reviewFlashcard: (
      tx: IsolatedWriteTx,
      id: string,
      score: number,
      key: string,
    ) =>
      transactions.operation(tx, () =>
        cards.mutate(
          tx,
          transactions.owner(tx),
          { type: 'review-flashcard', id, score },
          { ...admission(tx, key), operationId: operationKey(key) },
        ),
      ),
    deleteFlashcard: (tx: IsolatedWriteTx, id: string, key: string) =>
      transactions.operation(tx, () =>
        cards.mutate(
          tx,
          transactions.owner(tx),
          { type: 'delete-flashcard', id },
          { ...admission(tx, key), operationId: operationKey(key) },
        ),
      ),
    clearChat: (
      tx: IsolatedWriteTx,
      language: string | undefined,
      key: string,
    ) =>
      transactions.operation(tx, () =>
        chat.clear(tx, transactions.owner(tx), language, admission(tx, key)),
      ),
    community: (
      tx: IsolatedWriteTx,
      input: TextCommunityMutation,
      key: string,
    ) =>
      transactions.operation(tx, async () => {
        dataProperties(input, [
          'type',
          'learningLanguage',
          'text',
          'id',
          'expectedRevision',
          'liked',
        ]);
        // Capture primitive DTO values before any await. No caller-supplied owner,
        // author name, timeline, legacy policy, image or removal capability.
        const command = Object.freeze({ ...input });
        const a = admission(tx, key),
          owner = transactions.owner(tx);
        let c: CommunityMutation;
        if (command.type === 'community-create') {
          dataProperties(command, ['type', 'learningLanguage', 'text']);
          const user = await users.findById(tx, owner);
          if (!user) return invalid();
          c = { ...command, authorName: user.name };
        } else c = command;
        return community.mutate(tx, owner, c, a);
      }),
    // Explicit unsupported paths; never synthesize provider/media success.
    createFlashcard: unsupported,
    updateFlashcard: unsupported,
    sendChat: unsupported,
  });
}
