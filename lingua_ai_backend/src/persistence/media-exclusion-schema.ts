// Explicit disposable extension. No CLI, production migration or INSTALL path.
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientBase } from 'pg';
import { ApplicationPgError } from './pg-errors';
import {
  checkedApplicationPgConfig,
  type ApplicationPgConfig,
} from './pg-config';
import { sha256, verifyApplicationTarget } from './pg-schema';
import {
  coordinationCatalogDigest,
  loadCoordinationMigration,
  verifyCoordinationHistory,
  verifyCoordinationSchema,
} from './coordination-migrations';

export function loadMediaExclusion() {
  const file = (name: string) => {
    const p = join(__dirname, name);
    if (!lstatSync(p).isFile() || lstatSync(p).isSymbolicLink())
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    return readFileSync(p);
  };
  const raw = file('media-exclusion.manifest.json');
  const manifest = JSON.parse(raw.toString('utf8')) as {
    format: string;
    sqlSha256: string;
    catalogSha256: string;
  };
  const sql = file('media-exclusion.fixture.sql');
  if (
    manifest.format !== 'LC-M6E-INACTIVE-MEDIA-1' ||
    Object.keys(manifest).sort().join() !== 'catalogSha256,format,sqlSha256' ||
    !/^[a-f0-9]{64}$/.test(manifest.catalogSha256) ||
    manifest.sqlSha256 !== sha256(sql) ||
    sql.includes(13) ||
    sql.includes(0)
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  return Object.freeze({
    manifest: Object.freeze(manifest),
    digest: sha256(raw),
    sql: sql.toString('utf8'),
  });
}
export async function verifyMediaExclusionSchema(
  client: ClientBase,
  config: ApplicationPgConfig,
) {
  await verifyApplicationTarget(client, config);
  const loaded = loadMediaExclusion();
  if (
    (await coordinationCatalogDigest(client, 'application')) !==
    loaded.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyCoordinationHistory(client, 'application', config);
  const h = await client.query<{ sql_sha256: string; manifest_sha256: string }>(
    'SELECT sql_sha256,manifest_sha256 FROM lc_meta.media_exclusion_migrations',
  );
  if (
    h.rowCount !== 1 ||
    h.rows[0].sql_sha256 !== loaded.manifest.sqlSha256 ||
    h.rows[0].manifest_sha256 !== loaded.digest
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
}
export async function migrateMediaExclusion(
  client: ClientBase,
  config: ApplicationPgConfig,
  confirmation?: 'synthetic-m6e-media-only',
) {
  config = checkedApplicationPgConfig(config);
  if (
    confirmation !== 'synthetic-m6e-media-only' ||
    config.role !== 'lc_app_migrator' ||
    process.env.APPLICATION_PG_DISPOSABLE !== 'true'
  )
    throw new ApplicationPgError('DISABLED');
  await verifyApplicationTarget(client, config);
  const loaded = loadMediaExclusion();
  let committing = false;
  await client.query('BEGIN');
  try {
    await client.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('statement_timeout','5s',true),set_config('transaction_timeout','15s',true)",
    );
    await client.query('SELECT pg_advisory_xact_lock(110014,16)');
    await client.query('SET LOCAL ROLE lc_app_owner');
    const seal = await coordinationCatalogDigest(client, 'application');
    if (seal === loaded.manifest.catalogSha256) {
      await verifyMediaExclusionSchema(client, config);
      await client.query('ROLLBACK');
      return;
    }
    if (
      seal !== loadCoordinationMigration('application').manifest.catalogSha256
    )
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    await verifyCoordinationSchema(client, 'application', config);
    const active = await client.query<{ n: string }>(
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
    const state = await client.query<{ write_state: string }>(
      'SELECT write_state FROM lc_app.application_timeline_control',
    );
    if (
      active.rows[0].n !== '0' ||
      state.rows.some((r) => r.write_state !== 'CLOSED')
    )
      throw new ApplicationPgError('DISABLED');
    await client.query(loaded.sql);
    await client.query(
      'INSERT INTO lc_meta.media_exclusion_migrations VALUES(true,$1,$2)',
      [loaded.manifest.sqlSha256, loaded.digest],
    );
    await verifyMediaExclusionSchema(client, config);
    committing = true;
    const result = await client.query('COMMIT');
    committing = false;
    if (result.command !== 'COMMIT') throw new ApplicationPgError('ABORTED');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (committing) throw new ApplicationPgError('UNKNOWN_COMMIT');
    throw e;
  }
}
