import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import ts from 'typescript';
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig } from './pg-config';
import { ApplicationPgError } from './pg-errors';
import { assertCatalogSemanticParity } from './lesson-order.test-support';
import { testOnlyPgHttpAdapters } from './users-lessons-http.test-support';
import type { createDisposableUsersLessons } from './users-lessons.repositories';

describe('B1 independent review invariants', () => {
  it('Mongo application composition reaches Mongo services and excludes PG business composition', () => {
    const backend = resolve(__dirname, '../..'),
      src = resolve(backend, 'src');
    const config = JSON.parse(
      readFileSync(resolve(backend, 'tsconfig.json'), 'utf8'),
    ) as Record<string, unknown>;
    const options = ts.parseJsonConfigFileContent(
      config,
      ts.sys,
      backend,
    ).options;
    const reachable = new Set<string>();
    const visit = (file: string) => {
      if (reachable.has(file)) return;
      reachable.add(file);
      for (const dependency of ts.preProcessFile(
        readFileSync(file, 'utf8'),
        true,
        true,
      ).importedFiles) {
        const target = ts.resolveModuleName(
          dependency.fileName,
          file,
          options,
          ts.sys,
        ).resolvedModule?.resolvedFileName;
        if (
          target &&
          resolve(target).startsWith(src + sep) &&
          target.endsWith('.ts')
        )
          visit(resolve(target));
      }
    };
    // main.ts selects one of the two compositions before bootstrapping Nest.
    visit(resolve(src, 'app.module.ts'));
    for (const file of [
      'users/users.service.ts',
      'lessons/lessons.service.ts',
      'auth/auth.service.ts',
      'users/schemas/user.schema.ts',
    ])
      expect(reachable.has(resolve(src, file))).toBe(true);
    for (const file of [
      'persistence/users-lessons.repositories.ts',
      'persistence/users.repository.ts',
      'persistence/lessons.repository.ts',
      'persistence/application-database.ts',
      'persistence/application-migrations.ts',
      'persistence/users-lessons-http.test-support.ts',
      'persistence/fresh-local.module.ts',
      'persistence/effect-journal.ts',
      'persistence/r2-effect-journal.ts',
    ])
      expect(reachable.has(resolve(src, file))).toBe(false);
  });
  it('disabled foundation construction creates no connection and health never starts migrations', async () => {
    const db = new ApplicationDatabase(applicationPgConfig({}));
    expect(await db.health()).toBe(false);
    expect(db.metrics()).toMatchObject({
      enabled: false,
      total: 0,
      leased: 0,
      version: null,
    });
    await db.close();
  });
  it('semantic order checks permit only equal-key permutations and still check complete record values', () => {
    const a = { id: 'a', level: 'Beginner', order: 1, title: 'A' },
      b = { id: 'b', level: 'Beginner', order: 1, title: 'B' },
      c = { id: 'c', level: 'Elementary', order: 0, title: 'C' };
    expect(() =>
      assertCatalogSemanticParity([b, a, c], [a, b, c]),
    ).not.toThrow();
    expect(() => assertCatalogSemanticParity([c, a, b], [a, b, c])).toThrow();
    expect(() =>
      assertCatalogSemanticParity([{ ...a, title: 'Wrong' }, b, c], [a, b, c]),
    ).toThrow();
  });
  it.each([
    [new ApplicationPgError('CHECK'), 400],
    [new ApplicationPgError('UNIQUE', '23505'), 409],
    [new ApplicationPgError('CONNECTION'), 503],
    [new ApplicationPgError('UNKNOWN_COMMIT'), 503],
    [new ApplicationPgError('DATABASE'), 503],
    [new Error('synthetic-private-detail'), 503],
  ] as const)(
    'test HTTP adapter sanitizes errors and never retries %#',
    async (error, status) => {
      const run = jest.fn(() => Promise.reject(error));
      const fake = {
        transactions: { run },
        users: {},
        lessons: {},
      } as unknown as ReturnType<typeof createDisposableUsersLessons>;
      let failure: unknown;
      try {
        await testOnlyPgHttpAdapters(fake).users.create(
          'Synthetic',
          'synthetic@example.invalid',
          'synthetic-opaque',
        );
      } catch (caught) {
        failure = caught;
      }
      const http = failure as { getStatus(): number; getResponse(): unknown };
      expect(http.getStatus()).toBe(status);
      expect(JSON.stringify(http.getResponse())).not.toContain(
        'synthetic-private-detail',
      );
      expect(run).toHaveBeenCalledTimes(1);
    },
  );
});
