import type { ClientBase } from 'pg';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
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
import {
  coordinationCatalogDigest,
  verifyAuthorityTarget,
  checkedIsolatedAuthorityConfig,
  type IsolatedAuthorityConfig,
} from './coordination-migrations';
import {
  loadResumeMigration,
  verifyResumeHistory,
  verifyResumeSchema,
} from './resume-migrations';
import {
  loadRecoveryMigration,
  verifyRecoveryHistory,
  verifyRecoveryAuthoritySchema,
} from './recovery-migrations';
import { verifyWitnessTarget, type WitnessConfig } from './isolated-high-water';
export type GenerationStore = 'application' | 'authority' | 'witness';
const ids = {
  application: '0001_seal_source',
  authority: '0001_seal_intents',
  witness: '0001_checkpoint_floor',
} as const;
interface Manifest {
  format: 1;
  store: GenerationStore;
  id: string;
  sha256: string;
  baseCatalogSha256: string;
  catalogSha256: string;
  predecessorSha256: string;
  baseline: 'M4-D-853ad7a';
}
export function loadGenerationMigration(store: GenerationStore) {
  try {
    if (!Object.hasOwn(ids, store)) throw Error();
    const parent = resolve(
        applicationMigrationDirectory(),
        '../coordination-generation',
      ),
      d = resolve(parent, store),
      id = ids[store],
      names = [id + '.sql', 'manifest.json'].sort();
    if (
      [parent, d].some((p) => lstatSync(p).isSymbolicLink()) ||
      JSON.stringify(readdirSync(d).sort()) !== JSON.stringify(names)
    )
      throw Error();
    const bytes = names.map((n) => {
      const p = resolve(d, n);
      if (lstatSync(p).isSymbolicLink() || !lstatSync(p).isFile())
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
    const raw = bytes[names.indexOf('manifest.json')],
      sql = bytes[names.indexOf(id + '.sql')],
      m = JSON.parse(raw.toString('utf8')) as Manifest;
    const previous =
      store === 'application'
        ? loadResumeMigration('application')
        : store === 'authority'
          ? loadRecoveryMigration()
          : undefined;
    if (
      Object.keys(m).length !== 8 ||
      m.format !== 1 ||
      m.store !== store ||
      m.id !== id ||
      m.baseline !== 'M4-D-853ad7a' ||
      !(
        [
          'sha256',
          'baseCatalogSha256',
          'catalogSha256',
          'predecessorSha256',
        ] as const
      ).every((k) => /^[a-f0-9]{64}$/.test(m[k])) ||
      m.sha256 !== sha256(sql) ||
      m.predecessorSha256 !== (previous?.digest ?? '0'.repeat(64)) ||
      (previous && m.baseCatalogSha256 !== previous.manifest.catalogSha256)
    )
      throw Error();
    return Object.freeze({
      manifest: Object.freeze(m),
      digest: sha256(raw),
      sql: sql.toString('utf8'),
    });
  } catch {
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
}
type Config = ApplicationPgConfig | IsolatedAuthorityConfig | WitnessConfig;
async function target(
  c: ClientBase,
  s: GenerationStore,
  cfg: Config,
  admin = false,
) {
  if (s === 'application')
    await verifyApplicationTarget(c, cfg as ApplicationPgConfig);
  else if (s === 'authority')
    await verifyAuthorityTarget(c, cfg as IsolatedAuthorityConfig, admin);
  else await verifyWitnessTarget(c, cfg as WitnessConfig, admin);
}
export async function verifyGenerationSchema(
  c: ClientBase,
  s: GenerationStore,
  cfg: Config,
  admin = false,
) {
  await target(c, s, cfg, admin);
  const m = loadGenerationMigration(s);
  if (
    (await coordinationCatalogDigest(
      c,
      s === 'application' ? 'application' : 'authority',
    )) !== m.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyGenerationHistory(c, s, cfg);
}
export async function verifyGenerationHistory(
  c: ClientBase,
  s: GenerationStore,
  cfg: Config,
) {
  const m = loadGenerationMigration(s);
  if (s === 'application')
    await verifyResumeHistory(c, 'application', cfg as ApplicationPgConfig);
  else if (s === 'authority')
    await verifyRecoveryHistory(c, cfg as IsolatedAuthorityConfig);
  const table =
    s === 'application'
      ? 'lc_meta.generation_migrations'
      : 'timeline_authority.generation_migrations';
  const h = await c.query<{
      migration_id: string;
      file_sha256: string;
      manifest_sha256: string;
      predecessor_sha256: string;
    }>(
      `SELECT migration_id,file_sha256,manifest_sha256,predecessor_sha256 FROM ${table}`,
    ),
    r = h.rows[0];
  if (
    h.rowCount !== 1 ||
    r.migration_id !== m.manifest.id ||
    r.file_sha256 !== m.manifest.sha256 ||
    r.manifest_sha256 !== m.digest ||
    r.predecessor_sha256 !== m.manifest.predecessorSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
}
export async function migrateIsolatedGeneration(
  c: ClientBase,
  s: GenerationStore,
  cfg: Config,
  confirmation?: 'synthetic-m4e-generation-tests',
) {
  if (confirmation !== 'synthetic-m4e-generation-tests')
    throw new ApplicationPgError('DISABLED');
  if (
    s === 'application' &&
    checkedApplicationPgConfig(cfg as ApplicationPgConfig).role !==
      'lc_app_migrator'
  )
    throw new ApplicationPgError('CONFIGURATION');
  if (s === 'authority')
    checkedIsolatedAuthorityConfig(cfg as IsolatedAuthorityConfig);
  await target(c, s, cfg, s !== 'application');
  const m = loadGenerationMigration(s);
  await c.query('BEGIN');
  let committing = false;
  try {
    await c.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('statement_timeout','5s',true),set_config('transaction_timeout','20s',true)",
    );
    await c.query('SELECT pg_advisory_xact_lock(110014,5)');
    if (loadGenerationMigration(s).digest !== m.digest)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const seal = await coordinationCatalogDigest(
      c,
      s === 'application' ? 'application' : 'authority',
    );
    if (s === 'application') await c.query('SET LOCAL ROLE lc_app_owner');
    if (seal === m.manifest.catalogSha256) {
      await verifyGenerationSchema(c, s, cfg, s !== 'application');
      await c.query('ROLLBACK');
      return;
    }
    if (seal !== m.manifest.baseCatalogSha256)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    if (s === 'application')
      await verifyResumeSchema(c, 'application', cfg as ApplicationPgConfig);
    else if (s === 'authority')
      await verifyRecoveryAuthoritySchema(
        c,
        cfg as IsolatedAuthorityConfig,
        true,
      );
    const consumers = await c.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename=ANY($1::text[])',
      [
        s === 'application'
          ? [
              'lc_app_runtime',
              'lc_app_operator',
              'lc_app_reference',
              'lc_app_probe',
              'lc_app_audit',
            ]
          : ['timeline_reader', 'timeline_operator'],
      ],
    );
    if (consumers.rows[0].n !== '0') throw new ApplicationPgError('DISABLED');
    if (s === 'application') {
      const r = await c.query<{ write_state: string }>(
        'SELECT write_state FROM lc_app.application_timeline_control',
      );
      if (r.rowCount !== 1 || r.rows[0].write_state !== 'CLOSED')
        throw new ApplicationPgError('DISABLED');
    } else if (s === 'authority') {
      const r = await c.query<{
        mode: string;
        pending_intent_count: string;
        pending_effect_count: string;
      }>(
        'SELECT mode,pending_intent_count,pending_effect_count FROM timeline_authority.coordination_state',
      );
      if (
        r.rowCount !== 1 ||
        r.rows[0].mode !== 'CLOSED' ||
        r.rows[0].pending_intent_count !== '0' ||
        r.rows[0].pending_effect_count !== '0'
      )
        throw new ApplicationPgError('DISABLED');
    }
    await c.query(m.sql);
    const table =
      s === 'application'
        ? 'lc_meta.generation_migrations'
        : 'timeline_authority.generation_migrations';
    await c.query(
      `INSERT INTO ${table}(migration_id,file_sha256,manifest_sha256,predecessor_sha256,actor) VALUES($1,$2,$3,$4,session_user)`,
      [
        m.manifest.id,
        m.manifest.sha256,
        m.digest,
        m.manifest.predecessorSha256,
      ],
    );
    await verifyGenerationSchema(c, s, cfg, s !== 'application');
    committing = true;
    if ((await c.query('COMMIT')).command !== 'COMMIT')
      throw new ApplicationPgError('ABORTED');
    committing = false;
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    if (committing) throw new ApplicationPgError('UNKNOWN_COMMIT');
    throw error;
  }
}
