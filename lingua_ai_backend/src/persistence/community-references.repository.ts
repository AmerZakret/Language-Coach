import type { ApplicationDatabase } from './application-database';
import type { FoundationTx } from './application-transaction';
import { invalid } from './domain-row-mapping';
import { encodePayloadText } from './pg-row-mapping';
import {
  disposableRepositoryScope,
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';

// A cross-author snapshot read, never a deletion permit or stable-absence proof.
export class PgCommunityReferenceReader {
  constructor(private readonly scope: DisposableRepositoryScope) {}
  async exists(tx: FoundationTx, imageUrl: string): Promise<boolean> {
    if (typeof imageUrl !== 'string' || !imageUrl.length) return invalid();
    const encoded = encodePayloadText(imageUrl);
    const result = await repositoryQuery(
      this.scope,
      tx,
      'SELECT id FROM lc_app.community_posts WHERE image_url=$1 LIMIT 1',
      [encoded],
    );
    return result.rowCount !== 0;
  }
}
export function createDisposableCommunityReferenceReader(
  database: ApplicationDatabase,
  confirmation: 'synthetic-community-reference-tests' | undefined,
) {
  const { scope, transactions } = disposableRepositoryScope(
    database,
    confirmation,
  );
  return Object.freeze({
    transactions,
    references: new PgCommunityReferenceReader(scope),
  });
}
