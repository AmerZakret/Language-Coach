import type { ClientBase } from 'pg';
import { verifyRecoveryAuthoritySchema } from './recovery-migrations';
import { verifyGenerationSchema } from './generation-migrations';
import { verifyMediaExclusionSchema } from './media-exclusion-schema';
import { verifyInactiveRuntime } from './inactive-runtime-migrations';
import { verifyEffectsRuntime } from './effects-runtime-migrations';
import { verifyEffectsAuthority } from './effects-authority-migrations';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  checkedApplicationPgConfig,
  type ApplicationPgConfig,
} from './pg-config';
import { ApplicationPgError } from './pg-errors';
import {
  applicationMigrationDirectory,
  sha256,
  verifyApplicationTarget,
} from './pg-schema';
import {
  checkedIsolatedAuthorityConfig,
  coordinationCatalogDigest,
  loadCoordinationMigration,
  verifyAuthorityTarget,
  verifyCoordinationHistory,
  verifyCoordinationSchema,
  type CoordinationStore,
  type IsolatedAuthorityConfig,
} from './coordination-migrations';

export type CoordinationProfile =
  | 'wp2-runtime'
  | 'wp1-runtime'
  | 'm4b'
  | 'm4c-resume'
  | 'm4d-recovery'
  | 'm4e-generation'
  | 'm6e-media';
export function checkedCoordinationProfile(value: CoordinationProfile) {
  if (
    ![
      'wp2-runtime',
      'wp1-runtime',
      'm4b',
      'm4c-resume',
      'm4d-recovery',
      'm4e-generation',
      'm6e-media',
    ].includes(value)
  )
    throw new ApplicationPgError('DISABLED');
  return value;
}
export function usesResumeCoordination(profile: CoordinationProfile) {
  checkedCoordinationProfile(profile);
  return [
    'wp2-runtime',
    'm4c-resume',
    'm4d-recovery',
    'm4e-generation',
    'wp1-runtime',
  ].includes(profile);
}
interface ResumeManifest {
  format: 1;
  store: CoordinationStore;
  id: '0001_same_lineage_open';
  sha256: string;
  baseCatalogSha256: string;
  catalogSha256: string;
  predecessorSha256: string;
  baseline: 'M4-B-1faf33e';
}
export function loadResumeMigration(store: CoordinationStore) {
  try {
    if (!['application', 'authority'].includes(store)) throw Error();
    const directory = resolve(
        applicationMigrationDirectory(),
        '../coordination-resume',
        store,
      ),
      id = '0001_same_lineage_open';
    const names = [id + '.sql', 'manifest.json'].sort();
    if (
      lstatSync(directory).isSymbolicLink() ||
      JSON.stringify(readdirSync(directory).sort()) !== JSON.stringify(names)
    )
      throw Error();
    const bytes = names.map((name) => {
      const file = resolve(directory, name);
      if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink())
        throw Error();
      const value = readFileSync(file);
      if (
        value.includes(13) ||
        value.includes(0) ||
        value.toString('utf8').startsWith('\ufeff') ||
        !Buffer.from(value.toString('utf8')).equals(value)
      )
        throw Error();
      return value;
    });
    const sql = bytes[names.indexOf(id + '.sql')],
      raw = bytes[names.indexOf('manifest.json')],
      manifest = JSON.parse(raw.toString('utf8')) as ResumeManifest;
    const predecessor = loadCoordinationMigration(store);
    if (
      manifest.format !== 1 ||
      manifest.store !== store ||
      manifest.id !== id ||
      manifest.baseline !== 'M4-B-1faf33e' ||
      Reflect.ownKeys(manifest).length !== 8 ||
      !(
        [
          'sha256',
          'baseCatalogSha256',
          'catalogSha256',
          'predecessorSha256',
        ] as const
      ).every((key) => /^[0-9a-f]{64}$/.test(manifest[key])) ||
      manifest.sha256 !== sha256(sql) ||
      manifest.baseCatalogSha256 !== predecessor.manifest.catalogSha256 ||
      manifest.predecessorSha256 !== predecessor.digest
    )
      throw Error();
    return Object.freeze({
      manifest: Object.freeze(manifest),
      digest: sha256(raw),
      sql: sql.toString('utf8'),
    });
  } catch {
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  }
}
export async function verifyResumeSchema(
  client: ClientBase,
  store: CoordinationStore,
  config: ApplicationPgConfig | IsolatedAuthorityConfig,
  administration = false,
) {
  if (store === 'application')
    await verifyApplicationTarget(client, config as ApplicationPgConfig);
  else
    await verifyAuthorityTarget(
      client,
      config as IsolatedAuthorityConfig,
      administration,
    );
  const loaded = loadResumeMigration(store);
  if (
    (await coordinationCatalogDigest(client, store)) !==
    loaded.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyResumeHistory(client, store, config);
}
export async function verifyResumeHistory(
  client: ClientBase,
  store: CoordinationStore,
  config: ApplicationPgConfig | IsolatedAuthorityConfig,
) {
  const loaded = loadResumeMigration(store);
  await verifyCoordinationHistory(client, store, config);
  const table =
    store === 'application'
      ? 'lc_meta.resume_migrations'
      : 'timeline_authority.resume_schema_migrations';
  const result = await client.query<{
    migration_id: string;
    file_sha256: string;
    manifest_sha256: string;
    predecessor_sha256: string;
  }>(
    `SELECT migration_id,file_sha256,manifest_sha256,predecessor_sha256 FROM ${table}`,
  );
  const row = result.rows[0];
  if (
    result.rowCount !== 1 ||
    row.migration_id !== loaded.manifest.id ||
    row.file_sha256 !== loaded.manifest.sha256 ||
    row.manifest_sha256 !== loaded.digest ||
    row.predecessor_sha256 !== loaded.manifest.predecessorSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
}
export function verifySelectedCoordinationSchema(
  client: ClientBase,
  store: CoordinationStore,
  config: ApplicationPgConfig | IsolatedAuthorityConfig,
  profile: CoordinationProfile,
) {
  if (checkedCoordinationProfile(profile) === 'wp2-runtime')
    return store === 'application'
      ? verifyEffectsRuntime(client, config as ApplicationPgConfig)
      : verifyEffectsAuthority(client, config as IsolatedAuthorityConfig);
  if (checkedCoordinationProfile(profile) === 'wp1-runtime')
    return store === 'application'
      ? verifyInactiveRuntime(client, config as ApplicationPgConfig)
      : verifyGenerationSchema(client, store, config);
  if (checkedCoordinationProfile(profile) === 'm6e-media')
    return store === 'application'
      ? verifyMediaExclusionSchema(client, config as ApplicationPgConfig)
      : verifyCoordinationSchema(client, store, config);
  if (checkedCoordinationProfile(profile) === 'm4e-generation')
    return verifyGenerationSchema(client, store, config);
  if (
    checkedCoordinationProfile(profile) === 'm4d-recovery' &&
    store === 'authority'
  )
    return verifyRecoveryAuthoritySchema(
      client,
      config as IsolatedAuthorityConfig,
    );
  return checkedCoordinationProfile(profile) === 'm4b'
    ? verifyCoordinationSchema(client, store, config)
    : verifyResumeSchema(client, store, config);
}
/** Explicit new synthetic extension only; no startup/CLI, repair or down path. */
export async function migrateIsolatedResume(
  client: ClientBase,
  store: CoordinationStore,
  config: ApplicationPgConfig | IsolatedAuthorityConfig,
  confirmation?: 'synthetic-m4c-resume-tests',
) {
  if (confirmation !== 'synthetic-m4c-resume-tests')
    throw new ApplicationPgError('DISABLED');
  if (store === 'application') {
    config = checkedApplicationPgConfig(config as ApplicationPgConfig);
    if (config.role !== 'lc_app_migrator')
      throw new ApplicationPgError('CONFIGURATION');
    await verifyApplicationTarget(client, config);
  } else {
    checkedIsolatedAuthorityConfig(config as IsolatedAuthorityConfig);
    await verifyAuthorityTarget(
      client,
      config as IsolatedAuthorityConfig,
      true,
    );
  }
  const loaded = loadResumeMigration(store);
  await client.query('BEGIN');
  let committing = false;
  try {
    await client.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('statement_timeout','5s',true),set_config('transaction_timeout','20s',true)",
    );
    await client.query('SELECT pg_advisory_xact_lock(110014,3)');
    if (loadResumeMigration(store).digest !== loaded.digest)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const seal = await coordinationCatalogDigest(client, store);
    if (store === 'application')
      await client.query('SET LOCAL ROLE lc_app_owner');
    if (seal === loaded.manifest.catalogSha256) {
      await verifyResumeSchema(client, store, config, store === 'authority');
      await client.query('ROLLBACK');
      return;
    }
    if (seal !== loaded.manifest.baseCatalogSha256)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    await verifyCoordinationSchema(
      client,
      store,
      config,
      store === 'authority',
    );
    const sessions = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename=ANY($1::text[])`,
      [
        store === 'application'
          ? [
              'lc_app_runtime',
              'lc_app_reference',
              'lc_app_probe',
              'lc_app_operator',
              'lc_app_audit',
            ]
          : ['timeline_reader', 'timeline_operator'],
      ],
    );
    if (sessions.rows[0].count !== '0')
      throw new ApplicationPgError('DISABLED');
    if (store === 'application') {
      const c = await client.query<{ write_state: string }>(
        'SELECT write_state FROM lc_app.application_timeline_control',
      );
      if (c.rowCount !== 1 || c.rows[0].write_state !== 'CLOSED')
        throw new ApplicationPgError('DISABLED');
    } else {
      const s = await client.query<{
        mode: string;
        pending_intent_count: string;
        pending_effect_count: string;
        valid: boolean;
      }>(
        `SELECT mode,pending_intent_count,pending_effect_count,(ledger_valid AND audit_valid AND binding_audit_valid AND issued_count=generation AND audit_count=revision) AS valid FROM timeline_authority.coordination_state`,
      );
      if (
        s.rowCount !== 1 ||
        s.rows[0].mode !== 'CLOSED' ||
        s.rows[0].pending_intent_count !== '0' ||
        s.rows[0].pending_effect_count !== '0' ||
        !s.rows[0].valid
      )
        throw new ApplicationPgError('DISABLED');
    }
    await client.query(loaded.sql);
    const table =
      store === 'application'
        ? 'lc_meta.resume_migrations'
        : 'timeline_authority.resume_schema_migrations';
    await client.query(
      `INSERT INTO ${table}(migration_id,file_sha256,manifest_sha256,predecessor_sha256,actor) VALUES($1,$2,$3,$4,session_user)`,
      [
        loaded.manifest.id,
        loaded.manifest.sha256,
        loaded.digest,
        loaded.manifest.predecessorSha256,
      ],
    );
    await verifyResumeSchema(client, store, config, store === 'authority');
    committing = true;
    const result = await client.query('COMMIT');
    committing = false;
    if (result.command !== 'COMMIT') throw new ApplicationPgError('ABORTED');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (committing) throw new ApplicationPgError('UNKNOWN_COMMIT');
    throw error;
  }
}
