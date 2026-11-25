import { Client } from 'pg';
import { allLessons } from '../src/lessons/data';
import { targetLanguageCode } from '../src/common/target-language';
import { applicationPgConfig } from '../src/persistence/pg-config';
import { ApplicationPgError, pgError } from '../src/persistence/pg-errors';
import { sha256, verifyApplicationSchema } from '../src/persistence/pg-schema';
import {
  encodePayloadText,
  mapPayloadJson,
} from '../src/persistence/pg-row-mapping';

async function seed() {
  const config = applicationPgConfig();
  if (config.profile !== 'local-fresh' || config.role !== 'lc_app_migrator')
    throw new ApplicationPgError('CONFIGURATION');
  const client = new Client({
    connectionString: config.connectionString,
    connectionTimeoutMillis: config.acquireMs,
    statement_timeout: config.statementMs,
    idle_in_transaction_session_timeout: config.idleTransactionMs,
    options: '-c search_path=pg_catalog -c timezone=UTC',
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE lc_app_owner');
    const lock = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_xact_lock(110014,1) AS acquired',
    );
    if (!lock.rows[0].acquired) throw new ApplicationPgError('TIMEOUT');
    await verifyApplicationSchema(client, config);
    let inserted = 0;
    for (const lesson of allLessons) {
      const result = await client.query(
        `INSERT INTO lc_app.lessons
          (id,lesson_id,target_language,language_key,title,description,
           category,difficulty,level,sort_order,duration,xp_reward,questions)
         VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT ON CONSTRAINT lessons_logical_id_uq DO NOTHING`,
        [
          sha256('linguaai-bundled-lesson:' + lesson.id).slice(0, 24),
          encodePayloadText(lesson.id),
          targetLanguageCode(lesson.targetLanguage),
          encodePayloadText(lesson.title),
          encodePayloadText(lesson.description),
          encodePayloadText(lesson.category),
          encodePayloadText(lesson.difficulty),
          encodePayloadText(lesson.level),
          lesson.order,
          lesson.duration,
          lesson.xpReward,
          JSON.stringify(mapPayloadJson(lesson.questions)),
        ],
      );
      inserted += result.rowCount ?? 0;
    }
    if ((await client.query('COMMIT')).command !== 'COMMIT')
      throw new ApplicationPgError('ABORTED');
    console.info(`Bundled lessons inserted: ${inserted}.`);
  } finally {
    // Closing rolls back any failed transaction and releases its fence.
    await client.end();
  }
}

seed().catch((error: unknown) => {
  console.error(pgError(error).message);
  process.exitCode = 1;
});
