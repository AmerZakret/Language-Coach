import { ApplicationDatabase } from '../persistence/application-database';
import { pgError } from '../persistence/pg-errors';
import {
  inspectApplicationReadiness,
  offlineApplicationReadiness,
} from '../persistence/application-readiness';

async function main() {
  if (
    process.argv.length !== 3 ||
    !['--offline', '--synthetic-catalog'].includes(process.argv[2])
  )
    throw Error('INVALID_ARGUMENTS');
  if (process.argv[2] === '--offline') {
    console.log(JSON.stringify(offlineApplicationReadiness()));
    return;
  }
  const database = new ApplicationDatabase();
  try {
    console.log(JSON.stringify(await inspectApplicationReadiness(database)));
  } finally {
    await database.close();
  }
}
if (require.main === module)
  void main().catch((error: unknown) => {
    console.error(
      JSON.stringify({ status: 'FAIL', category: pgError(error).category }),
    );
    process.exitCode = 1;
  });
