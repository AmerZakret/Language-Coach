// OPERATOR_TOOL: no reference snapshot or legacy journal authorizes deletion.
// Refuse before reading a plan, credentials, configuration or opening a client.
import { denyMediaDeletion } from '../community/media-deletion';

export function main(args = process.argv.slice(2)): Promise<never> {
  if (args.length !== 2 || args[0] !== '--plan')
    return Promise.reject(new Error('EXPLICIT_OBJECT_EFFECT_PLAN_REQUIRED'));
  return Promise.resolve().then(() => denyMediaDeletion());
}
if (require.main === module)
  main().catch(() => {
    console.error(
      'MEDIA_DELETION_DISABLED; evidence and object versions retained.',
    );
    process.exitCode = 1;
  });
