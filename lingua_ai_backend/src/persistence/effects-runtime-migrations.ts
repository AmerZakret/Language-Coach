// Explicit inactive successor only; never a startup migration or adoption tool.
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
  loadInactiveRuntime,
  verifyInactiveRuntime,
} from './inactive-runtime-migrations';
import { verifyGenerationHistory } from './generation-migrations';
import { loadMediaExclusion } from './media-exclusion-schema';

export function loadEffectsRuntime() {
  try {
    const d = resolve(
      applicationMigrationDirectory(),
      '../coordination-generation/inactive-effects',
    );
    const names = ['0001_effects.sql', 'manifest.json'];
    if (
      lstatSync(d).isSymbolicLink() ||
      JSON.stringify(readdirSync(d).sort()) !== JSON.stringify(names)
    )
      throw Error();
    const bytes = names.map((n) => {
      const p = resolve(d, n);
      if (!lstatSync(p).isFile() || lstatSync(p).isSymbolicLink())
        throw Error();
      const b = readFileSync(p);
      if (
        b.includes(13) ||
        b.includes(0) ||
        b.toString('utf8').startsWith('\ufeff') ||
        !Buffer.from(b.toString('utf8')).equals(b)
      )
        throw Error();
      return b;
    });
    const manifest = JSON.parse(bytes[1].toString('utf8')) as {
      format: string;
      sqlSha256: string;
      catalogSha256: string;
      predecessorSha256: string;
      baseCatalogSha256: string;
    };
    const previous = loadInactiveRuntime();
    if (
      Object.keys(manifest).length !== 5 ||
      manifest.format !== 'LC-INACTIVE-WP2-1' ||
      manifest.sqlSha256 !== sha256(bytes[0]) ||
      !/^[a-f0-9]{64}$/.test(manifest.catalogSha256) ||
      manifest.predecessorSha256 !== previous.digest ||
      manifest.baseCatalogSha256 !== previous.manifest.catalogSha256
    )
      throw Error();
    return Object.freeze({
      manifest: Object.freeze(manifest),
      digest: sha256(bytes[1]),
      sql: bytes[0].toString('utf8'),
    });
  } catch {
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
}
export async function verifyEffectsRuntime(
  c: ClientBase,
  cfg: ApplicationPgConfig,
) {
  await verifyApplicationTarget(c, cfg);
  const loaded = loadEffectsRuntime();
  if (
    (await coordinationCatalogDigest(c, 'application')) !==
    loaded.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyGenerationHistory(c, 'application', cfg);
  for (const [table, expected] of [
    ['inactive_runtime_migrations', loadInactiveRuntime()],
    ['inactive_effect_migrations', loaded],
  ] as const) {
    const r = await c.query<{
      sql_sha256: string;
      manifest_sha256: string;
      predecessor_sha256: string;
    }>(
      `SELECT sql_sha256,manifest_sha256,predecessor_sha256 FROM lc_meta.${table}`,
    );
    if (
      r.rowCount !== 1 ||
      r.rows[0].sql_sha256 !== expected.manifest.sqlSha256 ||
      r.rows[0].manifest_sha256 !== expected.digest ||
      r.rows[0].predecessor_sha256 !== expected.manifest.predecessorSha256
    )
      throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
  const media = loadMediaExclusion(),
    r = await c.query<{ sql_sha256: string; manifest_sha256: string }>(
      'SELECT sql_sha256,manifest_sha256 FROM lc_meta.media_exclusion_migrations',
    );
  if (
    r.rowCount !== 1 ||
    r.rows[0].sql_sha256 !== media.manifest.sqlSha256 ||
    r.rows[0].manifest_sha256 !== media.digest
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
}
export async function migrateEffectsRuntime(
  c: ClientBase,
  input: ApplicationPgConfig,
  confirmation?: 'isolated-wp2-only',
) {
  const cfg = checkedApplicationPgConfig(input);
  if (
    confirmation !== 'isolated-wp2-only' ||
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.NODE_ENV === 'production' ||
    cfg.role !== 'lc_app_migrator'
  )
    throw new ApplicationPgError('DISABLED');
  await verifyApplicationTarget(c, cfg);
  const loaded = loadEffectsRuntime();
  let committing = false;
  await c.query('BEGIN');
  try {
    await c.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('transaction_timeout','15s',true),set_config('statement_timeout','5s',true)",
    );
    await c.query('SELECT pg_advisory_xact_lock(110014,18)');
    await c.query('SET LOCAL ROLE lc_app_owner');
    const digest = await coordinationCatalogDigest(c, 'application');
    if (digest === loaded.manifest.catalogSha256) {
      await verifyEffectsRuntime(c, cfg);
      await c.query('ROLLBACK');
      return;
    }
    if (digest !== loaded.manifest.baseCatalogSha256)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    await verifyInactiveRuntime(c, cfg);
    const closed = await c.query<{ write_state: string }>(
      "SELECT write_state FROM lc_app.application_timeline_control WHERE singleton='global'",
    );
    const sessions = await c.query<{ n: string }>(
      'SELECT count(*)::text n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename=ANY($1::text[])',
      [
        [
          'lc_app_runtime',
          'lc_app_reference',
          'lc_app_operator',
          'lc_app_probe',
          'lc_app_audit',
        ],
      ],
    );
    if (closed.rows[0]?.write_state !== 'CLOSED' || sessions.rows[0]?.n !== '0')
      throw new ApplicationPgError('DISABLED');
    await c.query(loaded.sql);
    await c.query(
      'INSERT INTO lc_meta.inactive_effect_migrations VALUES(true,$1,$2,$3)',
      [
        loaded.manifest.sqlSha256,
        loaded.digest,
        loaded.manifest.predecessorSha256,
      ],
    );
    await verifyEffectsRuntime(c, cfg);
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
