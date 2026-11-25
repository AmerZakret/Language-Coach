// Opt-in LOCAL synthetic process entry. Excluded from production packaging.
// Never import AppModule, ConfigModule.forRoot, dotenv or any Mongo connection.
import 'reflect-metadata';
import { chownSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import {
  createCoordinationFixture,
  M4B_TIMELINE,
} from './coordination-test-support';
import { applicationPgConfig } from './pg-config';
import { ApplicationDatabase } from './application-database';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { IsolatedAuthority } from './isolated-authority';
import { createInactiveContractProviders } from './inactive-contract-providers';
import { inactiveContractHttp } from './inactive-contract-http.test-support';

const stateFile = '/staging/runtime.json';
interface State {
  format: 'LC-LOCAL-M6D-1';
  appName: string;
  authorityName: string;
  instance: string;
  jwt: string;
  password: string;
}
export function stagingState(): State {
  if (
    process.env.LC_LOCAL_STAGING !== 'disposable-m6d-only' ||
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.MONGODB_URI ||
    process.env.APPLICATION_DATABASE_URL ||
    process.env.NODE_ENV === 'production'
  )
    throw Error('LOCAL_STAGING_ONLY');
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as State;
  if (
    state.format !== 'LC-LOCAL-M6D-1' ||
    !/^lc_app_test_[a-f0-9]{32}$/.test(state.appName) ||
    !/^lc_authority_test_[a-f0-9]{32}$/.test(state.authorityName) ||
    !/^[a-f0-9]{128}$/.test(state.jwt) ||
    !/^[a-f0-9]{64}$/.test(state.password)
  )
    throw Error('STAGING_IDENTITY_REFUSED');
  return Object.freeze(state);
}
export function stagingResources() {
  const state = stagingState();
  const database = (role: 'runtime' | 'operator') => {
    const uri = new URL('postgresql://app-postgres/' + state.appName);
    uri.username = 'lc_app_' + role;
    uri.password = process.env['M3A_' + role.toUpperCase() + '_PASSWORD'] ?? '';
    return new ApplicationDatabase(
      applicationPgConfig({
        APPLICATION_PG_MODE: 'foundation-test',
        APPLICATION_PG_DISPOSABLE: 'true',
        APPLICATION_DATABASE_URL: uri.toString(),
        APPLICATION_PG_ENVIRONMENT: 'synthetic-m3a',
        APPLICATION_PG_STORAGE_IDENTITY: 'synthetic-m3a-app',
        APPLICATION_PG_INSTANCE_ID: state.instance,
        APPLICATION_PG_POOL_MAX: role === 'operator' ? '1' : '2',
      }),
    );
  };
  const uri = new URL('postgresql://authority-postgres/' + state.authorityName);
  uri.username = 'timeline_reader';
  uri.password = process.env.M3A_PROBE_PASSWORD ?? '';
  return {
    state,
    database,
    authority: new IsolatedAuthority(
      isolatedAuthorityConfig(uri.toString(), 'synthetic-m4b-tests'),
      'synthetic-m4b-tests',
    ),
  };
}
async function main() {
  if (
    process.env.LC_LOCAL_STAGING !== 'disposable-m6d-only' ||
    process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
    process.env.MONGODB_URI ||
    process.env.APPLICATION_DATABASE_URL ||
    process.env.NODE_ENV === 'production'
  )
    throw Error('LOCAL_STAGING_ONLY');
  if (process.argv[2] === 'initialize') {
    if (existsSync(stateFile)) throw Error('STAGING_STATE_ALREADY_EXISTS');
    const f = await createCoordinationFixture(undefined, undefined, 'staging');
    try {
      const password = randomBytes(32).toString('hex');
      await f.appRoot.query('UPDATE lc_app.users SET password_hash=$1', [
        await bcrypt.hash(password, 10),
      ]);
      writeFileSync(
        stateFile,
        JSON.stringify({
          format: 'LC-LOCAL-M6D-1',
          appName: f.appName,
          authorityName: f.authorityName,
          instance: f.appIdentity.databaseInstanceId,
          jwt: randomBytes(64).toString('hex'),
          password,
        }),
        { flag: 'wx', mode: 0o640 },
      );
      f.retainStaging();
      chownSync(stateFile, 1000, 1000);
      chownSync('/evidence', 1000, 1000);
      console.log(
        'Synthetic pre-bound fixture initialized; no INSTALL performed.',
      );
    } finally {
      await f.dispose();
    }
    return;
  }
  if (process.argv[2] !== 'serve') throw Error('STAGING_COMMAND_REFUSED');
  const r = stagingResources(),
    db = r.database('runtime'),
    metadata = r.database('operator');
  const composition = createInactiveContractProviders(
    db,
    r.authority,
    r.state.jwt,
    {
      confirmation: 'synthetic-m4h-tests',
      dataTimelineId: M4B_TIMELINE,
      generation: '1',
    },
    'm4b',
    metadata,
    'synthetic-m6d-inference-only',
  );
  const h = await inactiveContractHttp(composition, r.state.jwt);
  await h.app.listen(3000, '0.0.0.0');
  const stop = async () => {
    await h.app.close();
    await Promise.all([db.close(), metadata.close(), r.authority.close()]);
  };
  process.once('SIGTERM', () => {
    void stop();
  });
  process.once('SIGINT', () => {
    void stop();
  });
  console.log(
    'LOCAL synthetic NestJS staging listening; external providers and deletion disabled.',
  );
}
if (require.main === module)
  void main().catch((e: unknown) => {
    // Do not log connection strings, passwords or private fixture state.
    const failure = e as { category?: string; code?: string; name?: string };
    console.error(
      'LOCAL_STAGING_START_FAILED',
      failure.category ?? failure.code ?? failure.name,
    );
    process.exitCode = 1;
  });
