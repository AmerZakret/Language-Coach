import { Client, types, type ClientBase } from 'pg';
import {
  closeSync,
  constants,
  fstatSync,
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
import { canonical, digest, limit, reject } from './rehearsal-contract';
import {
  rowsForImport,
  rowDigest,
  type Conversion,
  type ImportRow,
} from './synthetic-converter';

export interface Reconciliation {
  complete: true;
  installAuthorized: false;
  importBindingAuthorized: false;
  deletionAuthorized: false;
  identity: string;
  tables: Record<string, { count: number; sha256: string }>;
}
function normalize(
  table: string,
  row: Record<string, unknown>,
  jsonValues: [string, string][],
): ImportRow {
  const fields =
    Object.values(migrationFields).find((d) => d.table === table)?.fields ?? [];
  const values: ImportRow['values'] = {};
  for (const [k, v] of Object.entries(row)) {
    const f = fields.find((x) => x.column === k);
    if (v === null) values[k] = null;
    else if (f?.kind === 'json' || k === 'legacy_meta') {
      if (typeof v !== 'string') reject('DESTINATION_VALUE');
      const normalized = canonical(JSON.parse(v));
      jsonValues.push([v, normalized]);
      values[k] = normalized;
    } else if (f?.kind === 'date') {
      if (!(v instanceof Date) || !Number.isFinite(v.valueOf()))
        reject('DESTINATION_DATE');
      values[k] = v.toISOString();
    } else if (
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
    const result = await client.query<Record<string, unknown>>({
      text: `SELECT * FROM lc_app.${table} LIMIT 10001`,
      types: {
        getTypeParser(oid, format): (value: string) => unknown {
          if (oid === types.builtins.JSONB) return (text) => text;
          return types.getTypeParser(oid, format) as (value: string) => unknown;
        },
      },
    });
    const jsonValues: [string, string][] = [];
    const sha256 = rowDigest(
      result.rows.map((row) => normalize(table, row, jsonValues)),
    );
    // The JS projection must be lossless under native JSONB equality. In
    // particular, JSON.parse can round a changed large PostgreSQL numeric to
    // the exact same JS number present in the source BSON.
    if (jsonValues.length) {
      const pairs = JSON.stringify(jsonValues);
      if (Buffer.byteLength(pairs) > limit.bytes * 2) reject('LIMIT');
      const {
        rows: [precision],
      } = await client.query<{ changed: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM jsonb_array_elements($1::jsonb) AS p(v) WHERE (v->>0)::jsonb IS DISTINCT FROM (v->>1)::jsonb) AS changed',
        [pairs],
      );
      if (precision.changed) reject('RECONCILIATION');
    }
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
  return {
    complete: true,
    installAuthorized: false,
    importBindingAuthorized: false,
    deletionAuthorized: false,
    identity: plan.identity,
    tables,
  };
}
// The retained directory is trusted fixture storage outside the application
// snapshot. Every coordinator for a candidate must use the same directory.
function readEvidence(
  path: string,
  expected: readonly string[],
): string | null {
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return reject('WITNESS_CONFLICT');
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384)
      reject('WITNESS_CONFLICT');
    const payload = readFileSync(fd, 'utf8');
    if (!expected.includes(payload)) reject('WITNESS_CONFLICT');
    return payload;
  } finally {
    closeSync(fd);
  }
}

function retainEvidence(directory: string, path: string, payload: string) {
  try {
    const fd = openSync(path, 'wx', 0o600);
    try {
      writeFileSync(fd, payload);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const dir = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } catch {
    reject('WITNESS_UNCERTAIN');
  }
}

export interface ImportOptions {
  confirmation: 'synthetic-m6-isolated-import';
  witnessDirectory: string;
  // Test-only scheduling boundary. Receives no client, SQL or record payload.
  phase?: (
    phase: 'inserted' | 'before-commit' | 'commit-pending' | 'commit-observed',
  ) => Promise<void>;
}
export async function importSynthetic(
  input: ApplicationPgConfig,
  plan: Conversion,
  options: ImportOptions,
): Promise<Reconciliation> {
  const config = checkedApplicationPgConfig(input);
  const rows = rowsForImport(plan);
  const { confirmation, witnessDirectory, phase } = options;
  if (plan.schema !== loadApplicationManifest().digest) reject('SCHEMA');
  if (
    !config.enabled ||
    config.role !== 'lc_app_migrator' ||
    confirmation !== 'synthetic-m6-isolated-import' ||
    !/^lc_app_test_[0-9a-f]{32}$/.test(config.database ?? '') ||
    !isAbsolute(witnessDirectory) ||
    !lstatSync(witnessDirectory).isDirectory() ||
    lstatSync(witnessDirectory).isSymbolicLink()
  )
    reject('IMPORT_CONFIGURATION');
  const witnessPath = join(
    witnessDirectory,
    config.identity!.databaseInstanceId + '.json',
  );
  const artifact = {
    target: config.identity,
    input: plan.identity,
    source: plan.source,
    schema: plan.schema,
    tables: plan.tableDigests,
  };
  const legacy = canonical({
    format: 'LC-SYNTHETIC-IMPORT-WITNESS-1',
    ...artifact,
  });
  const intent = canonical({
    format: 'LC-SYNTHETIC-IMPORT-INTENT-2',
    ...artifact,
  });
  const marker = 'LC-SYNTHETIC-IMPORT-2:' + digest(intent);
  const completed = canonical({
    format: 'LC-SYNTHETIC-IMPORT-WITNESS-2',
    marker,
    ...artifact,
  });
  const intentPath = witnessPath + '.intent';
  const pendingPath = witnessPath + '.commit-pending';
  const client = new Client({
    connectionString: config.connectionString,
    connectionTimeoutMillis: config.acquireMs,
    query_timeout: 15000,
    statement_timeout: 10000,
    idle_in_transaction_session_timeout: 10000,
    options:
      '-c search_path=pg_catalog -c timezone=UTC -c lock_timeout=3000 -c transaction_timeout=20000',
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
    const access = await client.query(`SELECT r.rolname FROM pg_roles r
      WHERE r.rolcanlogin AND NOT r.rolsuper
      AND r.rolname NOT IN ('lc_app_migrator','lc_app_bootstrap')
      AND has_database_privilege(r.oid,current_database(),'CONNECT')`);
    const sessions = await client.query(
      `SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename<>'lc_app_bootstrap'`,
    );
    if (access.rowCount || sessions.rowCount) reject('TARGET_NOT_ISOLATED');
    const prior = readEvidence(witnessPath, [legacy, completed]);
    const prepared = readEvidence(intentPath, [intent]) !== null;
    const pending = readEvidence(pendingPath, [intent]) !== null;
    if (
      (pending && !prepared) ||
      (prior === completed && !pending) ||
      (prior === legacy && prepared)
    )
      reject('WITNESS_CONFLICT');

    // This comment is quarantine provenance, not a cutover receipt. Using
    // sealed metadata keeps it atomic with the rows and leaves the catalog
    // and runtime permissions unchanged.
    const stored = (
      await client.query<{ marker: string | null }>(
        "SELECT obj_description('lc_meta.cutover_receipts'::regclass, 'pg_class') AS marker",
      )
    ).rows[0].marker;
    if (stored !== null && (stored !== marker || !pending))
      reject('WITNESS_CONFLICT');
    if (prior === completed && stored === null) reject('ROLLBACK_DETECTED');
    if (pending && stored === null) reject('UNKNOWN_IMPORT_COMMIT');

    if (stored !== null || prior === legacy) {
      if (
        prior === legacy &&
        !(
          await client.query(
            'SELECT 1 FROM lc_app.application_timeline_control LIMIT 1',
          )
        ).rowCount
      )
        reject('ROLLBACK_DETECTED');
      const result = await reconcileSynthetic(client, plan);
      await client.query('ROLLBACK'); // observation only, no new app mutation
      if (!prior) retainEvidence(witnessDirectory, witnessPath, completed);
      return result;
    }

    for (const table of Object.keys(plan.tableCounts)) {
      if (
        !(await client.query(`SELECT 1 FROM lc_app.${table} LIMIT 1`)).rowCount
      )
        continue;
      await reconcileSynthetic(client, plan);
      reject('UNPROVEN_IMPORT');
    }
    if (!prepared) retainEvidence(witnessDirectory, intentPath, intent);
    for (const row of rows) {
      const cols = Object.keys(row.values);
      await client.query(
        `INSERT INTO lc_app.${row.table} (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')})`,
        cols.map((k) => row.values[k]),
      );
    }
    await phase?.('inserted');
    const result = await reconcileSynthetic(client, plan);
    // marker is built exclusively from a fixed prefix and a hex digest.
    await client.query(
      `COMMENT ON TABLE lc_meta.cutover_receipts IS '${marker}'`,
    );
    await phase?.('before-commit');
    retainEvidence(witnessDirectory, pendingPath, intent);
    committing = true;
    await phase?.('commit-pending');
    if ((await client.query('COMMIT')).command !== 'COMMIT')
      reject('UNKNOWN_IMPORT_COMMIT');
    await phase?.('commit-observed');
    committing = false;
    retainEvidence(witnessDirectory, witnessPath, completed);
    return result;
  } catch (e) {
    if (committing) reject('UNKNOWN_IMPORT_COMMIT');
    if (e instanceof Error && /^REHEARSAL_[A-Z_]+$/.test(e.message)) throw e;
    return reject('IMPORT_REJECTED_' + pgError(e).category); // bounded classification, no raw values
  } finally {
    await client.end().catch(() => undefined);
  }
}
