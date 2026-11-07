import type { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { loadApplicationManifest, verifyApplicationSchema } from './pg-schema';

const common = 'document_version created_at updated_at legacy_meta';
// Reviewed mapping inventory, independent of SQL parsing. All declared columns
// are accounted for, including projections/presence/operational metadata.
const definitions = [
  [
    'lc_app.users',
    'users',
    'users.repository.ts',
    `id name email password_hash is_guest stored_level total_xp progress_epoch progress_write_revision streak target_language xp_per_language level_per_language ${common}`,
  ],
  [
    'lc_app.lessons',
    'lessons',
    'lessons.repository.ts',
    `id lesson_id target_language language_key title description category difficulty level sort_order duration xp_reward questions ${common}`,
  ],
  [
    'lc_app.progresses',
    'progresses',
    'progress.repositories.ts',
    `id user_id lesson_id status score target_language language_key awarded_xp progress_epoch ${common}`,
  ],
  [
    'lc_app.progress_resets',
    'progressresets',
    'progress.repositories.ts',
    `id user_id operation_id expected_epoch progress_epoch data_timeline_id ${common}`,
  ],
  [
    'lc_app.flashcards',
    'flashcards',
    'flashcards.repositories.ts',
    `id user_id target_word turkish_translation target_language language_key native_language native_translation example_sentence note review_interval easiness_factor next_review_date review_count history ai_context ${common}`,
  ],
  [
    'lc_app.flashcard_operations',
    'flashcardoperations',
    'flashcard-operations.repository.ts',
    `id user_id operation_id operation_type request_hash resource_id data_timeline_id ${common}`,
  ],
  [
    'lc_app.community_posts',
    'communityposts',
    'community.repositories.ts',
    `id user_id stored_user_name learning_language language_key body_text image_url revision ${common}`,
  ],
  [
    'lc_app.community_likes',
    'communityposts.likes',
    'community.repositories.ts',
    'post_id user_id ordinal',
  ],
  [
    'lc_app.mutation_receipts',
    'mutationreceipts',
    'mutation-receipts.repository.ts',
    `id user_id operation_type operation_id request_hash result data_timeline_id ${common}`,
  ],
  [
    'lc_app.chat_messages',
    'chatmessages',
    'chat.repositories.ts',
    `id user_id target_language language_key role message ${common}`,
  ],
  [
    'lc_app.chat_barriers',
    'chatbarriers',
    'chat.repositories.ts',
    'id user_id target_language revision document_version legacy_meta',
  ],
  [
    'lc_app.application_timeline_control',
    'timelinecontrol',
    null,
    'singleton data_timeline_id write_state control_version fence_version created_at updated_at last_event_id source_timeline_id authority_revision_floor last_intent_id',
  ],
  [
    'lc_app.application_timeline_events',
    'timelinecontrolevents',
    null,
    'event_id request action target_timeline_id previous_timeline_id result_version result_state recorded_at intent_id authority_revision legacy_meta',
  ],
  [
    'lc_app.progress_audit_repairs',
    'progressauditrepairs',
    'progress-audit-repairs.repository.ts',
    'id repair_type user_id status audited_at_text applied_at progress_epoch progress_write_revision language_levels_absent before_fingerprint after_fingerprint fields before_state after_state rolled_back_at legacy_meta',
  ],
  [
    'lc_meta.database_identity',
    null,
    'pg-schema.ts',
    'singleton environment storage_identity database_instance_id created_at',
  ],
  [
    'lc_meta.schema_migrations',
    null,
    'application-migrations.ts',
    'migration_id ordinal file_sha256 manifest_sha256 applied_at applied_by runner_version',
  ],
  [
    'lc_meta.cutover_receipts',
    null,
    null,
    'event_id intent_id source_engine source_backup_sha256 source_inventory_sha256 target_inventory_sha256 schema_manifest_sha256 object_inventory_sha256 target_storage_identity authority_environment authority_storage_identity target_timeline_id authority_generation app_control_version reference recorded_at actor',
  ],
] as const;
export const applicationMappingCoverage = Object.freeze(
  definitions.map(([table, source, repository, columns]) =>
    Object.freeze({
      table,
      source,
      repository,
      columns: Object.freeze(columns.split(' ').sort()),
    }),
  ),
);
export const unsupportedApplicationOperations = Object.freeze([
  'production-routing-and-WriteTx',
  'authority-intents-and-coordination',
  'production-control-transitions',
  'catalog-writes-and-backup-conversion',
  'audit-apply-and-rollback',
  'cutover-receipt-adoption',
  'real-media-intent-reconciliation-and-cleanup',
]);
export const compatibilityDecisions = Object.freeze([
  'lesson-flashcard-feed-natural-and-tied-order-requires-cutover-approval',
  'likes-membership-parity-only-source-set-order-differs-from-PG-ordinals',
  'malformed-typed-owners-orphan-references-and-duplicate-likes-block-import',
  'legacy-receipt-provenance-never-fabricated',
  'SRS-retains-JavaScript-timezone-and-calendar-semantics',
  'read-time-defaults-preserve-absent-versus-null',
]);

/** No connections, data reads, file writes or inferred readiness for cutover. */
export function offlineApplicationReadiness(directory?: string) {
  const loaded = loadApplicationManifest(directory);
  const sql = Object.values(loaded.statements).join('\n');
  const tables = [
    ...sql.matchAll(
      /CREATE TABLE (lc_(?:app|meta)\.[a-z_]+) \(([\s\S]*?)\n\);/g,
    ),
  ];
  if (tables.length !== applicationMappingCoverage.length)
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  for (const mapping of applicationMappingCoverage) {
    const table = tables.find((match) => match[1] === mapping.table);
    const columns = [
      ...(table?.[2] ?? '').matchAll(
        /(?:^|,)\s*([a-z][a-z0-9_]*)\s+(?:lc_app\.[a-z_]+|text|boolean|jsonb|timestamptz\(3\)|integer|uuid)/gm,
      ),
    ]
      .map((match) => match[1])
      .sort();
    if (JSON.stringify(columns) !== JSON.stringify(mapping.columns))
      throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
  return Object.freeze({
    format: 1,
    mode: 'offline-manifest-and-mapping',
    productionReady: false,
    manifestSha256: loaded.digest,
    catalogSha256: loaded.manifest.entries.at(-1)!.catalogSha256,
    migrations: loaded.manifest.entries.map((entry) => entry.id),
    mappings: applicationMappingCoverage,
    unsupported: unsupportedApplicationOperations,
    cutoverDecisions: compatibilityDecisions,
  });
}

/** Synthetic-only config, bounded read-only repeatable snapshot; no row payloads. */
export async function inspectApplicationReadiness(
  database: ApplicationDatabase,
) {
  const offline = offlineApplicationReadiness();
  return database.withClient(async (client) => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      await verifyApplicationSchema(client, database.config);
      const inventory = await client.query<{
        tables: number;
        indexes: number;
        triggers: number;
        domains: number;
      }>(`SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('lc_app','lc_meta') AND c.relkind='r') AS tables,
        (SELECT count(*)::int FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('lc_app','lc_meta')) AS indexes,
        (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('lc_app','lc_meta') AND NOT t.tgisinternal) AS triggers,
        (SELECT count(*)::int FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname IN ('lc_app','lc_meta') AND t.typtype='d') AS domains`);
      const counts = inventory.rows[0];
      if (
        counts.tables !== 17 ||
        counts.indexes !== 40 ||
        counts.triggers !== 7 ||
        counts.domains !== 8
      )
        throw new ApplicationPgError('SCHEMA_MISMATCH');
      await client.query('COMMIT');
      return Object.freeze({
        ...offline,
        mode: 'synthetic-read-only-catalog',
        catalogVerified: true,
        counts,
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => database.discard(client));
      throw error;
    }
  });
}
