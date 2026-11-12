// OFFLINE_SYNTHETIC_TOOL. Never imported by runtime startup or services.
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { convertSynthetic } from '../persistence/synthetic-converter';
import { limit, reject } from '../persistence/rehearsal-contract';

export function convertApplicationFixture(args: string[]): number {
  if (args.length !== 10) reject('CLI_ARGUMENTS');
  const names = [
    '--input',
    '--report',
    '--synthetic-id',
    '--timeline',
    '--control-version',
  ];
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    if (!names.includes(args[i]) || options.has(args[i]) || !args[i + 1])
      reject('CLI_ARGUMENTS');
    options.set(args[i], args[i + 1]);
  }
  const source = resolve(options.get('--input')!),
    target = resolve(options.get('--report')!);
  const stat = lstatSync(source);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size > limit.bytes ||
    source === target ||
    !/^(0|[1-9][0-9]*)$/.test(options.get('--control-version')!)
  )
    reject('CLI_INPUT');
  const plan = convertSynthetic(readFileSync(source, 'utf8'), {
    syntheticId: options.get('--synthetic-id')!,
    timelineId: options.get('--timeline')!,
    controlVersion: Number(options.get('--control-version')),
  });
  writeFileSync(target, JSON.stringify(plan, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  return plan.status === 'COMPLETE' ? 0 : 2;
}
if (require.main === module) {
  try {
    process.exitCode = convertApplicationFixture(process.argv.slice(2));
  } catch {
    process.stderr.write('SYNTHETIC_CONVERSION_REFUSED\n');
    process.exitCode = 1;
  }
}
