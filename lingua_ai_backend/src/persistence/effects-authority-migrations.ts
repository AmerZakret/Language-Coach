import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ClientBase } from 'pg';
import { ApplicationPgError } from './pg-errors';
import { applicationMigrationDirectory, sha256 } from './pg-schema';
import {
  coordinationCatalogDigest,
  verifyAuthorityTarget,
  checkedIsolatedAuthorityConfig,
  type IsolatedAuthorityConfig,
} from './coordination-migrations';
import {
  loadGenerationMigration,
  verifyGenerationSchema,
  verifyGenerationHistory,
} from './generation-migrations';

export function loadEffectsAuthority() {
  try {
    const d = resolve(
        applicationMigrationDirectory(),
        '../coordination-generation/inactive-effects-authority',
      ),
      names = ['0001_upload_authority.sql', 'manifest.json'];
    if (
      lstatSync(d).isSymbolicLink() ||
      JSON.stringify(readdirSync(d).sort()) !== JSON.stringify(names)
    )
      throw Error();
    const b = names.map((n) => {
      const p = resolve(d, n),
        s = lstatSync(p),
        v = readFileSync(p);
      if (
        !s.isFile() ||
        s.isSymbolicLink() ||
        v.includes(13) ||
        v.includes(0) ||
        v.toString('utf8').startsWith('\ufeff') ||
        !Buffer.from(v.toString('utf8')).equals(v)
      )
        throw Error();
      return v;
    });
    const manifest = JSON.parse(b[1].toString('utf8')) as {
        format: string;
        sqlSha256: string;
        catalogSha256: string;
        predecessorSha256: string;
        baseCatalogSha256: string;
      },
      previous = loadGenerationMigration('authority');
    if (
      Object.keys(manifest).length !== 5 ||
      manifest.format !== 'LC-INACTIVE-WP2-AUTHORITY-1' ||
      manifest.sqlSha256 !== sha256(b[0]) ||
      !/^[a-f0-9]{64}$/.test(manifest.catalogSha256) ||
      manifest.predecessorSha256 !== previous.digest ||
      manifest.baseCatalogSha256 !== previous.manifest.catalogSha256
    )
      throw Error();
    return Object.freeze({
      manifest: Object.freeze(manifest),
      digest: sha256(b[1]),
      sql: b[0].toString('utf8'),
    });
  } catch {
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
}
export async function verifyEffectsAuthority(
  c: ClientBase,
  cfg: IsolatedAuthorityConfig,
  admin = false,
) {
  await verifyAuthorityTarget(c, cfg, admin);
  const m = loadEffectsAuthority();
  if (
    (await coordinationCatalogDigest(c, 'authority')) !==
    m.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyGenerationHistory(c, 'authority', cfg);
  const r = await c.query<{
    sql_sha256: string;
    manifest_sha256: string;
    predecessor_sha256: string;
  }>(
    'SELECT sql_sha256,manifest_sha256,predecessor_sha256 FROM timeline_authority.wp2_effect_migrations',
  );
  if (
    r.rowCount !== 1 ||
    r.rows[0].sql_sha256 !== m.manifest.sqlSha256 ||
    r.rows[0].manifest_sha256 !== m.digest ||
    r.rows[0].predecessor_sha256 !== m.manifest.predecessorSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
}
export async function migrateEffectsAuthority(
  c: ClientBase,
  input: IsolatedAuthorityConfig,
  confirmation: 'isolated-wp2-only',
) {
  const cfg = checkedIsolatedAuthorityConfig(input);
  if (
    confirmation !== 'isolated-wp2-only' ||
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.NODE_ENV === 'production'
  )
    throw new ApplicationPgError('DISABLED');
  await verifyAuthorityTarget(c, cfg, true);
  const m = loadEffectsAuthority();
  let committing = false;
  await c.query('BEGIN');
  try {
    await c.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('statement_timeout','5s',true),set_config('transaction_timeout','15s',true)",
    );
    await c.query('SELECT pg_advisory_xact_lock(110013,1)');
    const digest = await coordinationCatalogDigest(c, 'authority');
    if (digest === m.manifest.catalogSha256) {
      await verifyEffectsAuthority(c, cfg, true);
      await c.query('ROLLBACK');
      return;
    }
    if (digest !== m.manifest.baseCatalogSha256)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    await verifyGenerationSchema(c, 'authority', cfg, true);
    const state = await c.query<{ mode: string }>(
        'SELECT mode FROM timeline_authority.state WHERE singleton',
      ),
      sessions = await c.query<{ n: string }>(
        "SELECT count(*)::text n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename IN ('timeline_reader','timeline_operator')",
      );
    if (state.rows[0]?.mode !== 'CLOSED' || sessions.rows[0]?.n !== '0')
      throw new ApplicationPgError('DISABLED');
    await c.query(m.sql);
    await c.query(
      'INSERT INTO timeline_authority.wp2_effect_migrations VALUES(true,$1,$2,$3)',
      [m.manifest.sqlSha256, m.digest, m.manifest.predecessorSha256],
    );
    await verifyEffectsAuthority(c, cfg, true);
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
