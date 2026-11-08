/** Synthetic native-store transport only. Never used for INSTALL or binding.
 * The host harness runs pg_dump/psql in newly owned PostgreSQL containers.
 * This inspector sends no row payload to the host and never mutates app data. */
import type { ClientBase } from 'pg';
import { isDeepStrictEqual } from 'node:util';
import { loadGenerationMigration } from './generation-migrations';
import { coordinationCatalogDigest } from './coordination-migrations';
import { IDENTITY_V4 } from './pg-config';
import { ApplicationPgError } from './pg-errors';

export interface QuarantineInventory {
  catalogSha256: string;
  tables: { name: string; count: string; sha256: string }[];
}
async function inventory(c: ClientBase): Promise<QuarantineInventory> {
  if (process.env.APPLICATION_PG_DISPOSABLE !== 'true')
    throw new ApplicationPgError('DISABLED');
  // Catalog includes validated FK/unique/check constraints, owners, ACLs,
  // functions and immutable evidence triggers. No executable artifact accepted.
  const catalogSha256 = await coordinationCatalogDigest(c, 'application');
  if (
    catalogSha256 !==
    loadGenerationMigration('application').manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  const names = await c.query<{ name: string }>(
    `SELECT n.nspname||'.'||r.relname AS name FROM pg_class r JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname IN('lc_app','lc_meta') AND r.relkind='r' ORDER BY (n.nspname||'.'||r.relname) COLLATE "C"`,
  );
  const tables: QuarantineInventory['tables'] = [];
  let total = 0;
  for (const { name } of names.rows) {
    if (!/^lc_(app|meta)\.[a-z_]+$/.test(name))
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const r = await c.query<{ count: string; bytes: string }>(
      `SELECT count(*)::text AS count,coalesce(sum(octet_length(to_jsonb(t)::text)),0)::text AS bytes FROM (SELECT * FROM ${name} LIMIT 10001) t`,
    );
    const row = r.rows[0];
    total += Number(row.bytes);
    if (Number(row.count) > 10000 || total > 4 * 1024 * 1024)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const digest = await c.query<{ sha256: string }>(
      `SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text COLLATE "C"),''),'UTF8')),'hex') AS sha256 FROM ${name} t`,
    );
    tables.push({ name, count: row.count, sha256: digest.rows[0].sha256 });
  }
  return { catalogSha256, tables };
}
export async function inspectQuarantineInventory(c: ClientBase) {
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await c.query("SET LOCAL statement_timeout='5s'");
    await c.query("SET LOCAL transaction_timeout='15s'");
    const result = await inventory(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/** A separate candidate database is never a supported application target. */
export async function verifyQuarantineCandidate(
  c: ClientBase,
  database: string,
  runId: string,
  expected: QuarantineInventory,
) {
  if (
    !IDENTITY_V4.test(runId) ||
    !/^lc_import_test_[a-f0-9]{32}$/.test(database)
  )
    throw new ApplicationPgError('CONFIGURATION');
  const r = await c.query<{
    database: string;
    owner: string;
    marker: string;
    limit: number;
    safe: boolean;
  }>(`SELECT current_database() AS database,pg_get_userbyid(d.datdba) AS owner,shobj_description(d.oid,'pg_database') AS marker,d.datconnlimit AS limit,
    NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname IN('lc_app_runtime','lc_app_operator','lc_app_reference','lc_app_probe','lc_app_audit','lc_app_migrator') AND has_database_privilege(r.oid,d.oid,'CONNECT')) AS safe FROM pg_database d WHERE d.datname=current_database()`);
  const row = r.rows[0];
  if (
    !row ||
    row.database !== database ||
    row.owner !== 'lc_app_bootstrap' ||
    row.limit !== 0 ||
    !row.safe ||
    row.marker !== `language-coach-m4f-quarantine:${runId}`
  )
    throw new ApplicationPgError('IDENTITY');
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await c.query("SET LOCAL statement_timeout='5s'");
    await c.query("SET LOCAL transaction_timeout='15s'");
    const actual = await inventory(c);
    if (!isDeepStrictEqual(actual, expected))
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const control = await c.query<{ write_state: string }>(
      'SELECT write_state FROM lc_app.application_timeline_control',
    );
    if (control.rowCount !== 1 || control.rows[0].write_state !== 'CLOSED')
      throw new ApplicationPgError('IDENTITY');
    await c.query('COMMIT');
    return Object.freeze({
      status: 'QUARANTINE_COPY_VERIFIED' as const,
      installAuthorized: false as const,
      importBindingAuthorized: false as const,
      tableCount: actual.tables.length,
      rowCount: actual.tables.reduce((n, t) => n + Number(t.count), 0),
    });
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
