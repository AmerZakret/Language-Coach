import type { ApplicationDatabase } from './application-database';
import type { FoundationTx } from './application-transaction';
import {
  type Field,
  mapDomainRow,
  objectIdParameter,
} from './domain-row-mapping';
import {
  disposableRepositoryScope,
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';

const fields = [
  ['_id', 'id', 'id'],
  ['type', 'repair_type', 'text'],
  ['userId', 'user_id', 'id'],
  ['status', 'status', 'text'],
  ['auditedAt', 'audited_at_text', 'text'],
  ['appliedAt', 'applied_at', 'date'],
  ['progressEpoch', 'progress_epoch', 'counter'],
  ['progressWriteRevision', 'progress_write_revision', 'counter'],
  ['languageLevelsAbsent', 'language_levels_absent', 'boolean'],
  ['beforeFingerprint', 'before_fingerprint', 'text'],
  ['afterFingerprint', 'after_fingerprint', 'text'],
  ['fields', 'fields', 'json'],
  ['before', 'before_state', 'json'],
  ['after', 'after_state', 'json'],
  ['rolledBackAt', 'rolled_back_at', 'date'],
] as const satisfies readonly Field[];
export type ProgressAuditEvidence = Record<string, unknown>;
export interface ProgressAuditRepairsRepository {
  findById(
    tx: FoundationTx,
    ownerId: string,
    receiptId: string,
  ): Promise<ProgressAuditEvidence | null>;
}
// The reviewed schema grants audit SELECT only, and runtime no access at all.
// No apply/rollback writer is exposed: Mongo rollback mutates the receipt, which
// conflicts with immutable_repair. T23 explicitly requires separate M4 review.
export class PgProgressAuditRepairsRepository implements ProgressAuditRepairsRepository {
  constructor(private readonly scope: DisposableRepositoryScope) {}
  async findById(tx: FoundationTx, ownerId: string, receiptId: string) {
    const result = await repositoryQuery(
      this.scope,
      tx,
      'SELECT * FROM lc_app.progress_audit_repairs WHERE user_id=$1 AND id=$2',
      [objectIdParameter(ownerId), objectIdParameter(receiptId)],
    );
    return result.rows[0] ? mapDomainRow(result.rows[0], fields) : null;
  }
}
export function createDisposableProgressAuditReader(
  database: ApplicationDatabase,
  confirmation?: 'synthetic-progress-audit-read-tests',
) {
  const { scope, transactions } = disposableRepositoryScope(
    database,
    confirmation,
  );
  return Object.freeze({
    transactions,
    repairs: new PgProgressAuditRepairsRepository(scope),
  });
}
