import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertApplicationFixture } from './application-convert-cli';
import type { Conversion } from '../persistence/synthetic-converter';
import { sourceBundle } from '../persistence/rehearsal-contract';
import {
  rehearsalPin,
  syntheticBson,
  syntheticDocuments,
} from '../persistence/rehearsal-fixture.test-support';

describe('offline synthetic converter CLI', () => {
  function fixture(unsupported = false) {
    const dir = mkdtempSync(join(tmpdir(), 'lc-m6-offline-')),
      input = join(dir, 'source.json'),
      report = join(dir, 'report.json');
    const docs = syntheticDocuments();
    if (unsupported) docs.users[0].unsupported = true;
    const bytes = sourceBundle(syntheticBson(docs), rehearsalPin);
    writeFileSync(input, bytes);
    const args = [
      '--input',
      input,
      '--report',
      report,
      '--synthetic-id',
      rehearsalPin.syntheticId,
      '--timeline',
      rehearsalPin.timelineId,
      '--control-version',
      String(rehearsalPin.controlVersion),
    ];
    return { input, report, bytes, args };
  }
  test('writes only safe reconciliation metadata, preserves input bytes and refuses overwrite', () => {
    const f = fixture();
    expect(convertApplicationFixture(f.args)).toBe(0);
    expect(
      (JSON.parse(readFileSync(f.report, 'utf8')) as Conversion).status,
    ).toBe('COMPLETE');
    expect(readFileSync(f.input, 'utf8')).toBe(f.bytes);
    expect(() => convertApplicationFixture(f.args)).toThrow();
    expect(readFileSync(f.report, 'utf8')).not.toContain('passwordHash');
  });
  test('quarantined conversion has a complete report and non-success exit code', () => {
    const f = fixture(true);
    expect(convertApplicationFixture(f.args)).toBe(2);
    expect(
      (JSON.parse(readFileSync(f.report, 'utf8')) as Conversion).quarantine
        .length,
    ).toBeGreaterThan(0);
  });
  test('rejects duplicate arguments and refuses to overwrite the source', () => {
    const f = fixture(),
      args = [...f.args];
    args[2] = '--input';
    expect(() => convertApplicationFixture(args)).toThrow('CLI_ARGUMENTS');
    const same = [...f.args];
    same[3] = f.input;
    expect(() => convertApplicationFixture(same)).toThrow('CLI_INPUT');
    expect(readFileSync(f.input, 'utf8')).toBe(f.bytes);
  });
});
