import type { ClientBase } from 'pg';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { ApplicationPgError } from './pg-errors';
import { applicationMigrationDirectory, sha256 } from './pg-schema';
import {
  loadResumeMigration,
  verifyResumeHistory,
  verifyResumeSchema,
} from './resume-migrations';
import {
  checkedIsolatedAuthorityConfig,
  coordinationCatalogDigest,
  verifyAuthorityTarget,
  type IsolatedAuthorityConfig,
} from './coordination-migrations';
interface Manifest {
  format: 1;
  store: 'authority';
  id: '0001_recovery_deliveries';
  sha256: string;
  baseCatalogSha256: string;
  catalogSha256: string;
  predecessorSha256: string;
  baseline: 'M4-C-6c0aa09';
}
export function loadRecoveryMigration() {
  try {
    const d = resolve(
        applicationMigrationDirectory(),
        '../coordination-recovery/authority',
      ),
      id = '0001_recovery_deliveries',
      names = [id + '.sql', 'manifest.json'].sort();
    if (
      lstatSync(d).isSymbolicLink() ||
      JSON.stringify(readdirSync(d).sort()) !== JSON.stringify(names)
    )
      throw Error();
    const bytes = names.map((name) => {
      const p = resolve(d, name);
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
      m = JSON.parse(raw.toString('utf8')) as Manifest,
      p = loadResumeMigration('authority');
    if (
      Reflect.ownKeys(m).length !== 8 ||
      m.format !== 1 ||
      m.store !== 'authority' ||
      m.id !== id ||
      m.baseline !== 'M4-C-6c0aa09' ||
      !(
        [
          'sha256',
          'baseCatalogSha256',
          'catalogSha256',
          'predecessorSha256',
        ] as const
      ).every((k) => /^[a-f0-9]{64}$/.test(m[k])) ||
      m.sha256 !== sha256(sql) ||
      m.baseCatalogSha256 !== p.manifest.catalogSha256 ||
      m.predecessorSha256 !== p.digest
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
export async function verifyRecoveryAuthoritySchema(
  client: ClientBase,
  config: IsolatedAuthorityConfig,
  administration = false,
) {
  await verifyAuthorityTarget(client, config, administration);
  const m = loadRecoveryMigration();
  if (
    (await coordinationCatalogDigest(client, 'authority')) !==
    m.manifest.catalogSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
  await verifyRecoveryHistory(client, config);
}
export async function verifyRecoveryHistory(
  client: ClientBase,
  config: IsolatedAuthorityConfig,
) {
  const m = loadRecoveryMigration();
  await verifyResumeHistory(client, 'authority', config);
  const h = await client.query<{
    migration_id: string;
    file_sha256: string;
    manifest_sha256: string;
    predecessor_sha256: string;
  }>(
    'SELECT migration_id,file_sha256,manifest_sha256,predecessor_sha256 FROM timeline_authority.recovery_schema_migrations',
  );
  const r = h.rows[0];
  if (
    h.rowCount !== 1 ||
    r.migration_id !== m.manifest.id ||
    r.file_sha256 !== m.manifest.sha256 ||
    r.manifest_sha256 !== m.digest ||
    r.predecessor_sha256 !== m.manifest.predecessorSha256
  )
    throw new ApplicationPgError('SCHEMA_MISMATCH');
}
export async function migrateIsolatedRecovery(
  client: ClientBase,
  config: IsolatedAuthorityConfig,
  confirmation?: 'synthetic-m4d-recovery-tests',
) {
  if (confirmation !== 'synthetic-m4d-recovery-tests')
    throw new ApplicationPgError('DISABLED');
  checkedIsolatedAuthorityConfig(config);
  await verifyAuthorityTarget(client, config, true);
  const m = loadRecoveryMigration();
  await client.query('BEGIN');
  let committing = false;
  try {
    await client.query(
      "SELECT set_config('lock_timeout','1s',true),set_config('statement_timeout','5s',true),set_config('transaction_timeout','20s',true)",
    );
    await client.query('SELECT pg_advisory_xact_lock(110014,4)');
    if (loadRecoveryMigration().digest !== m.digest)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    const seal = await coordinationCatalogDigest(client, 'authority');
    if (seal === m.manifest.catalogSha256) {
      await verifyRecoveryAuthoritySchema(client, config, true);
      await client.query('ROLLBACK');
      return;
    }
    if (seal !== m.manifest.baseCatalogSha256)
      throw new ApplicationPgError('SCHEMA_MISMATCH');
    await verifyResumeSchema(client, 'authority', config, true);
    const s = await client.query<{
      mode: string;
      pending_effect_count: string;
      consumers: string;
    }>(
      "SELECT mode,pending_effect_count,(SELECT count(*)::text FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename IN('timeline_reader','timeline_operator')) AS consumers FROM timeline_authority.coordination_state",
    );
    if (
      s.rowCount !== 1 ||
      s.rows[0].mode !== 'CLOSED' ||
      s.rows[0].pending_effect_count !== '0' ||
      s.rows[0].consumers !== '0'
    )
      throw new ApplicationPgError('DISABLED');
    await client.query(m.sql);
    await client.query(
      'INSERT INTO timeline_authority.recovery_schema_migrations(migration_id,file_sha256,manifest_sha256,predecessor_sha256,actor) VALUES($1,$2,$3,$4,session_user)',
      [
        m.manifest.id,
        m.manifest.sha256,
        m.digest,
        m.manifest.predecessorSha256,
      ],
    );
    await verifyRecoveryAuthoritySchema(client, config, true);
    committing = true;
    if ((await client.query('COMMIT')).command !== 'COMMIT')
      throw new ApplicationPgError('ABORTED');
    committing = false;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (committing) throw new ApplicationPgError('UNKNOWN_COMMIT');
    throw error;
  }
}
