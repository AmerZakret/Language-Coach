import { randomUUID } from 'node:crypto';
import { applicationPgConfig } from './pg-config';

const url = new URL('postgresql://127.0.0.1/lc_app_local_development');
url.username = 'lc_app_runtime';
url.password = randomUUID();
const fresh = {
  NODE_ENV: 'development',
  APPLICATION_PG_MODE: 'local-fresh',
  APPLICATION_DATABASE_URL: url.toString(),
  APPLICATION_PG_ENVIRONMENT: 'local-development',
  APPLICATION_PG_STORAGE_IDENTITY: 'local-development-app',
  APPLICATION_PG_INSTANCE_ID: randomUUID(),
};

it('accepts the explicit fresh PostgreSQL profile and redacts its URI', () => {
  const config = applicationPgConfig(fresh);
  expect(config).toMatchObject({
    enabled: true,
    profile: 'local-fresh',
    database: 'lc_app_local_development',
    role: 'lc_app_runtime',
  });
  expect(JSON.stringify(config)).not.toContain(url.password);
});

it.each([
  { NODE_ENV: 'production' },
  { NODE_ENV: undefined },
  { APPLICATION_PG_DISPOSABLE: 'true' },
  { APPLICATION_PG_ENVIRONMENT: 'synthetic-m3a' },
  {
    APPLICATION_DATABASE_URL: url
      .toString()
      .replace('127.0.0.1', 'app-postgres'),
  },
  {
    APPLICATION_DATABASE_URL: url
      .toString()
      .replace('lc_app_runtime', 'lc_app_operator'),
  },
  {
    APPLICATION_DATABASE_URL: url
      .toString()
      .replace('lc_app_local_development', 'lc_app_m3a'),
  },
])(
  'rejects a fresh profile outside the development boundary (%#)',
  (override) => {
    expect(() => applicationPgConfig({ ...fresh, ...override })).toThrow(
      'APPLICATION_PG_CONFIGURATION',
    );
  },
);
