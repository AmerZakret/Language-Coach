// Inactive disposable successor only. No startup migration or production mode.
import { readFileSync, lstatSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ClientBase } from 'pg';
import { ApplicationPgError } from './pg-errors';
import {
  applicationMigrationDirectory,
  sha256,
  verifyApplicationTarget,
} from './pg-schema';
import {
  checkedApplicationPgConfig,
  type ApplicationPgConfig,
} from './pg-config';
import { coordinationCatalogDigest } from './coordination-migrations';
import {
  loadGenerationMigration,
  verifyGenerationHistory,
  verifyGenerationSchema,
} from './generation-migrations';
import { loadMediaExclusion } from './media-exclusion-schema';

function readInactiveRuntime() {
  const directory = resolve(
    applicationMigrationDirectory(),
    '../coordination-generation/inactive-runtime',
  );
  const names = ['0001_runtime.sql', 'manifest.json'];
  if (
    lstatSync(directory).isSymbolicLink() ||
    JSON.stringify(readdirSync(directory).sort()) !== JSON.stringify(names)
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  const buffers = names.map((name) => {
    const file = resolve(directory, name);
    if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink())
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const bytes = readFileSync(file);
    if (
      bytes.includes(13) ||
      bytes.includes(0) ||
      bytes.toString('utf8').startsWith('\ufeff') ||
      !Buffer.from(bytes.toString('utf8')).equals(bytes)
    )
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    return bytes;
  });
  const manifest = JSON.parse(buffers[1].toString('utf8')) as {
    format: string;
    sqlSha256: string;
    catalogSha256: string;
    predecessorSha256: string;
    baseCatalogSha256: string;
  };
  const previous = loadGenerationMigration('application');
  if (
    Object.keys(manifest).length !== 5 ||
    manifest.format !== 'LC-INACTIVE-WP1-1' ||
    manifest.sqlSha256 !== sha256(buffers[0]) ||
    !/^[a-f0-9]{64}$/.test(manifest.catalogSha256) ||
    manifest.predecessorSha256 !== previous.digest ||
    manifest.baseCatalogSha256 !== previous.manifest.catalogSha256 ||
    !buffers[0].toString('utf8').includes(loadMediaExclusion().sql)
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  return Object.freeze({
    manifest: Object.freeze(manifest),
    digest: sha256(buffers[1]),
    sql: buffers[0].toString('utf8'),
  });
}

export function loadInactiveRuntime() {
  try {
    return readInactiveRuntime();
  } catch {
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
}

export async function verifyInactiveRuntime(
  c: ClientBase,
  cfg: ApplicationPgConfig,
) {
  await verifyApplicationTarget(c, cfg);
  const loaded = loadInactiveRuntime();
  if (
    (await coordinationCatalogDigest(c, 'application')) !==
    loaded.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyGenerationHistory(c, 'application', cfg);
  const row = await c.query<{
    sql_sha256: string;
    manifest_sha256: string;
    predecessor_sha256: string;
  }>(
    'SELECT sql_sha256,manifest_sha256,predecessor_sha256 FROM lc_meta.inactive_runtime_migrations',
  );
  const r = row.rows[0];
  if (
    row.rowCount !== 1 ||
    r.sql_sha256 !== loaded.manifest.sqlSha256 ||
    r.manifest_sha256 !== loaded.digest ||
    r.predecessor_sha256 !== loaded.manifest.predecessorSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  const media = loadMediaExclusion();
  const h = await c.query<{ sql_sha256: string; manifest_sha256: string }>(
    'SELECT sql_sha256,manifest_sha256 FROM lc_meta.media_exclusion_migrations',
  );
  if (
    h.rowCount !== 1 ||
    h.rows[0].sql_sha256 !== media.manifest.sqlSha256 ||
    h.rows[0].manifest_sha256 !== media.digest
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
}

export async function migrateInactiveRuntime(
  c: ClientBase,
  input: ApplicationPgConfig,
  confirmation?: 'isolated-wp1-only',
) {
  const cfg = checkedApplicationPgConfig(input);
  if (
    confirmation !== 'isolated-wp1-only' ||
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.NODE_ENV === 'production' ||
    cfg.role !== 'lc_app_migrator'
  )
    throw new ApplicationPgError('DISABLED');
  await verifyApplicationTarget(c, cfg);
  const loaded = loadInactiveRuntime();
  let committing = false;
  await c.query('BEGIN');
  try {
    await c.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('transaction_timeout','15s',true),set_config('statement_timeout','5s',true)",
    );
    await c.query('SELECT pg_advisory_xact_lock(110014,17)');
    await c.query('SET LOCAL ROLE lc_app_owner');
    const digest = await coordinationCatalogDigest(c, 'application');
    if (digest === loaded.manifest.catalogSha256) {
      await verifyInactiveRuntime(c, cfg);
      await c.query('ROLLBACK');
      return;
    }
    if (digest !== loaded.manifest.baseCatalogSha256)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    await verifyGenerationSchema(c, 'application', cfg);
    const state = await c.query<{ write_state: string }>(
      'SELECT write_state FROM lc_app.application_timeline_control',
    );
    const sessions = await c.query<{ n: string }>(
      'SELECT count(*)::text n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename=ANY($1::text[])',
      [
        [
          'lc_app_runtime',
          'lc_app_reference',
          'lc_app_probe',
          'lc_app_operator',
          'lc_app_audit',
        ],
      ],
    );
    if (
      state.rowCount !== 1 ||
      state.rows[0].write_state !== 'CLOSED' ||
      sessions.rows[0].n !== '0'
    )
      throw new ApplicationPgError('DISABLED');
    await c.query(loaded.sql);
    const media = loadMediaExclusion();
    await c.query(
      'INSERT INTO lc_meta.media_exclusion_migrations VALUES(true,$1,$2)',
      [media.manifest.sqlSha256, media.digest],
    );
    await c.query(
      'INSERT INTO lc_meta.inactive_runtime_migrations VALUES(true,$1,$2,$3)',
      [
        loaded.manifest.sqlSha256,
        loaded.digest,
        loaded.manifest.predecessorSha256,
      ],
    );
    await verifyInactiveRuntime(c, cfg);
    committing = true;
    if ((await c.query('COMMIT')).command !== 'COMMIT')
      throw new ApplicationPgError('UNKNOWN_COMMIT');
    committing = false;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    if (committing) throw new ApplicationPgError('UNKNOWN_COMMIT');
    throw e;
  }
}
