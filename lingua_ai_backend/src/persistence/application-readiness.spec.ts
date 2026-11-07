import { mkdtempSync, cpSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { applicationMigrationDirectory } from './pg-schema';
import { offlineApplicationReadiness } from './application-readiness';

describe('offline catalog and coverage diagnostics', () => {
  it('accounts for all tables and explicitly reports unsupported operations', () => {
    const report = offlineApplicationReadiness();
    expect(report.mappings).toHaveLength(17);
    expect(report.migrations).toHaveLength(6);
    expect(report.productionReady).toBe(false);
    expect(report.unsupported).toContain('authority-intents-and-coordination');
    expect(
      report.mappings.find(
        (row) => row.table === 'lc_app.progress_audit_repairs',
      )?.repository,
    ).toBe('progress-audit-repairs.repository.ts');
  });
  it('refuses modified manifest bytes rather than blessing schema drift', () => {
    const directory = mkdtempSync(resolve(tmpdir(), 'lc-m4-manifest-'));
    cpSync(applicationMigrationDirectory(), directory, { recursive: true });
    const path = resolve(directory, '0002_users_lessons.sql');
    writeFileSync(path, readFileSync(path, 'utf8') + '\n-- drift\n');
    expect(() => offlineApplicationReadiness(directory)).toThrow(
      'APPLICATION_PG_SCHEMA_MISMATCH',
    );
  });
});
