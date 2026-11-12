import { Client, type ClientBase } from 'pg';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  checkedApplicationPgConfig,
  type ApplicationPgConfig,
} from './pg-config';
import { loadApplicationManifest, verifyApplicationSchema } from './pg-schema';
import { pgError } from './pg-errors';
import { migrationFields } from './rehearsal-fields';
import { canonical, reject } from './rehearsal-contract';
import {
  rowsForImport,
  rowDigest,
  type Conversion,
  type ImportRow,
} from './synthetic-converter';

export interface Reconciliation {
  complete: true;
  identity: string;
  tables: Record<string, { count: number; sha256: string }>;
}
function normalize(table: string, row: Record<string, unknown>): ImportRow {
  const fields =
    Object.values(migrationFields).find((d) => d.table === table)?.fields ?? [];
  const values: ImportRow['values'] = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith('__sql_null_')) continue;
    const f = fields.find((x) => x.column === k);
    if (v === null)
      values[k] =
        f?.kind === 'json' && row['__sql_null_' + k] === false ? 'null' : null;
    else if (f?.kind === 'date') {
      if (!(v instanceof Date) || !Number.isFinite(v.valueOf()))
        reject('DESTINATION_DATE');
      values[k] = v.toISOString();
    } else if (f?.kind === 'json' || k === 'legacy_meta')
      values[k] = canonical(v);
    else if (
      f?.kind === 'uint' ||
      (table === 'community_likes' && k === 'ordinal') ||
      k === 'authority_revision_floor'
    ) {
      if (
        (typeof v !== 'number' && typeof v !== 'string') ||
        !/^\d+$/.test(String(v)) ||
        !Number.isSafeInteger(Number(v))
      )
        reject('DESTINATION_NUMBER');
      values[k] = Number(v);
    } else if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    )
      values[k] = v;
    else reject('DESTINATION_VALUE');
  }
  return { table, values };
}
// Run inside the caller's single transaction. Hash typed projected values, never
// SQL jsonb::text. Source BSON identity remains a separate, immutable digest.
export async function reconcileSynthetic(
  client: ClientBase,
  plan: Conversion,
): Promise<Reconciliation> {
  rowsForImport(plan); // authentic COMPLETE capability required
  const tables: Reconciliation['tables'] = {};
  for (const table of Object.keys(plan.tableCounts)) {
    const jsonFields =
      Object.values(migrationFields)
        .find((d) => d.table === table)
        ?.fields.filter((f) => f.kind === 'json') ?? [];
    const projections = jsonFields
      .map((f) => `,${f.column} IS NULL AS __sql_null_${f.column}`)
      .join('');
    const result = await client.query(
      `SELECT *${projections} FROM lc_app.${table} LIMIT 10001`,
    );
    const sha256 = rowDigest(
      result.rows.map((r) => normalize(table, r as Record<string, unknown>)),
    );
    if (
      result.rows.length !== plan.tableCounts[table] ||
      sha256 !== plan.tableDigests[table]
    )
      reject('RECONCILIATION');
    tables[table] = { count: result.rows.length, sha256 };
  }
  if (
    (
      await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM lc_meta.cutover_receipts',
      )
    ).rows[0].count !== '0'
  )
    reject('CUTOVER_METADATA');
  return { complete: true, identity: plan.identity, tables };
}
export interface ImportOptions {
  confirmation: 'synthetic-m6-isolated-import';
  witnessDirectory: string;
  // Test-only scheduling boundary. Receives no client, SQL or record payload.
  phase?: (phase: 'inserted' | 'before-commit') => Promise<void>;
}
export async function importSynthetic(
  input: ApplicationPgConfig,
  plan: Conversion,
  options: ImportOptions,
): Promise<Reconciliation> {
  const config = checkedApplicationPgConfig(input);
  const rows = rowsForImport(plan);
  if (plan.schema !== loadApplicationManifest().digest) reject('SCHEMA');
  if (
    !config.enabled ||
    config.role !== 'lc_app_migrator' ||
    options.confirmation !== 'synthetic-m6-isolated-import' ||
    !/^lc_app_test_[0-9a-f]{32}$/.test(config.database ?? '') ||
    !isAbsolute(options.witnessDirectory) ||
    !lstatSync(options.witnessDirectory).isDirectory() ||
    lstatSync(options.witnessDirectory).isSymbolicLink()
  )
    reject('IMPORT_CONFIGURATION');
  const witnessPath = join(
    options.witnessDirectory,
    config.identity!.databaseInstanceId + '.json',
  );
  const witness = canonical({
    format: 'LC-SYNTHETIC-IMPORT-WITNESS-1',
    target: config.identity,
    input: plan.identity,
    source: plan.source,
    schema: plan.schema,
    tables: plan.tableDigests,
  });
  const prior = existsSync(witnessPath);
  if (
    prior &&
    (lstatSync(witnessPath).isSymbolicLink() ||
      readFileSync(witnessPath, 'utf8') !== witness)
  )
    reject('WITNESS_CONFLICT');
  const client = new Client({
    connectionString: config.connectionString,
    connectionTimeoutMillis: config.acquireMs,
    query_timeout: 15000,
    statement_timeout: 10000,
    idle_in_transaction_session_timeout: 10000,
    options: '-c search_path=pg_catalog -c timezone=UTC',
    application_name: 'lc-synthetic-m6-import',
  });
  client.on('error', () => undefined);
  let committing = false;
  try {
    await client.connect();
    // Share the existing migrator exclusion, then start a fresh snapshot. A
    // contending importer fails rather than importing against an older snapshot.
    if (
      !(
        await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(110014,1) AS locked',
        )
      ).rows[0].locked
    )
      reject('IMPORT_BUSY');
    await client.query('SET ROLE lc_app_owner');
    await verifyApplicationSchema(client, config);
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await client.query('SET LOCAL ROLE lc_app_owner');
    const access = await client.query(`SELECT r.rolname FROM pg_roles r
      WHERE r.rolname IN ('lc_app_runtime','lc_app_reference','lc_app_probe','lc_app_operator','lc_app_audit')
      AND has_database_privilege(r.oid,current_database(),'CONNECT')`);
    const sessions = await client.query(
      `SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename<>'lc_app_bootstrap'`,
    );
    if (access.rowCount || sessions.rowCount) reject('TARGET_NOT_ISOLATED');
    // Lock every imported relation against competing SQL writers for the whole
    // bounded transaction. No application WriteTx or authority INSTALL occurs.
    await client.query(
      'LOCK TABLE ' +
        Object.keys(plan.tableCounts)
          .sort()
          .map((t) => 'lc_app.' + t)
          .join(',') +
        ',lc_meta.cutover_receipts IN ACCESS EXCLUSIVE MODE',
    );
    await verifyApplicationSchema(client, config);
    let nonempty = false;
    for (const t of Object.keys(plan.tableCounts))
      if ((await client.query(`SELECT 1 FROM lc_app.${t} LIMIT 1`)).rowCount)
        nonempty = true;
    if (nonempty) {
      await reconcileSynthetic(client, plan);
    } else {
      if (prior) reject('ROLLBACK_DETECTED');
      for (const row of rows) {
        const cols = Object.keys(row.values);
        await client.query(
          `INSERT INTO lc_app.${row.table} (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')})`,
          cols.map((k) => row.values[k]),
        );
      }
      await options.phase?.('inserted');
    }
    const result = await reconcileSynthetic(client, plan);
    await options.phase?.('before-commit');
    committing = true;
    if ((await client.query('COMMIT')).command !== 'COMMIT')
      reject('UNKNOWN_IMPORT_COMMIT');
    committing = false;
    // A missing/partial witness after a crash is never taken as proof of abort.
    // An identical retry must reconcile the actual committed destination first.
    if (!prior) {
      let fd: number | undefined;
      try {
        fd = openSync(witnessPath, 'wx', 0o600);
        writeFileSync(fd, witness);
        fsyncSync(fd);
      } catch {
        reject('WITNESS_UNCERTAIN');
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
    return result;
  } catch (e) {
    if (committing) reject('UNKNOWN_IMPORT_COMMIT');
    if (e instanceof Error && /^REHEARSAL_[A-Z_]+$/.test(e.message)) throw e;
    return reject('IMPORT_REJECTED_' + pgError(e).category); // bounded classification, no raw values
  } finally {
    await client.end().catch(() => undefined);
  }
}
