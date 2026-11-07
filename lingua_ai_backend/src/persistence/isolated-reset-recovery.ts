import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import { IDENTITY_V4 } from './pg-config';
import { verifyResumeSchema } from './resume-migrations';
import { coordinationError } from './isolated-coordination-contract';
import type { RecoveryDecision } from './resume-contract';

/** Historical receipt inspection, deliberately separate from admission/write
 * authority. Owner and original timeline are bound by the synthetic caller.
 * No current-epoch heuristic, row payload, global success or unkeyed recovery. */
export function createIsolatedResetRecovery(
  database: ApplicationDatabase,
  owner: string,
  timeline: string,
  confirmation?: 'synthetic-m4c-resume-tests',
) {
  if (
    confirmation !== 'synthetic-m4c-resume-tests' ||
    database.config.role !== 'lc_app_runtime' ||
    !/^[a-f0-9]{24}$/.test(owner) ||
    !IDENTITY_V4.test(timeline)
  )
    throw new ApplicationPgError('DISABLED');
  return Object.freeze({
    inspect: async (
      expectedEpoch: number,
      key: string,
    ): Promise<RecoveryDecision> => {
      if (
        !Number.isSafeInteger(expectedEpoch) ||
        expectedEpoch < 0 ||
        expectedEpoch >= Number.MAX_SAFE_INTEGER ||
        typeof key !== 'string' ||
        !/^[A-Za-z0-9._:-]{1,128}$/.test(key)
      )
        return {
          outcome: 'VERIFIED_REJECTED_ABORTED',
          reason: 'INVALID_INPUT',
        };
      try {
        return await database.withClient(async (client) => {
          await verifyResumeSchema(client, 'application', database.config);
          await client.query('BEGIN READ ONLY');
          try {
            const { rows } = await client.query<{
              expected_epoch: string;
              progress_epoch: string;
              data_timeline_id: string;
            }>(
              'SELECT expected_epoch,progress_epoch,data_timeline_id FROM lc_app.progress_resets WHERE user_id=$1 AND operation_id=$2',
              [owner, key],
            );
            await client.query('COMMIT');
            if (!rows.length)
              return {
                outcome: 'PENDING_RECOVERY',
                reason: 'NO_DURABLE_RECEIPT_OBSERVED',
              };
            const r = rows[0];
            return r.expected_epoch === String(expectedEpoch) &&
              r.progress_epoch === String(expectedEpoch + 1) &&
              r.data_timeline_id === timeline
              ? {
                  outcome: 'VERIFIED_COMMITTED',
                  reason: 'HISTORICAL_OWNER_KEY_TIMELINE_RECEIPT',
                }
              : {
                  outcome: 'INCONSISTENT_MANUAL_INTERVENTION',
                  reason: 'RECEIPT_PROVENANCE_CONFLICT',
                };
          } catch (error) {
            await client
              .query('ROLLBACK')
              .catch(() => database.discard(client));
            throw error;
          }
        });
      } catch (error) {
        return {
          outcome:
            coordinationError(error).category === 'SCHEMA_MISMATCH'
              ? 'INCONSISTENT_MANUAL_INTERVENTION'
              : 'PENDING_RECOVERY',
          reason: coordinationError(error).category,
        };
      }
    },
  });
}
