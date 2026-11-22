// Inactive infrastructure: dedicated TEST operator pool and fixed READ ONLY SQL.
// No role grants, password derivation, client or callback is exposed to HTTP.
import { isDeepStrictEqual } from 'node:util';
import { ApplicationDatabase } from './application-database';
import { ApplicationPgError } from './pg-errors';
import {
  verifySelectedCoordinationSchema,
  usesResumeCoordination,
  type CoordinationProfile,
} from './resume-migrations';
import type { CoordinationSnapshot } from './isolated-coordination-contract';

export async function withVerifiedReadSnapshot<T>(
  metadata: ApplicationDatabase,
  runtime: ApplicationDatabase,
  before: Readonly<CoordinationSnapshot>,
  profile: CoordinationProfile,
  work: (snapshot: string, deadline: number) => Promise<T>,
): Promise<T> {
  if (
    metadata.config.role !==
      (profile === 'wp1-runtime' || profile === 'wp2-runtime'
        ? 'lc_app_reference'
        : 'lc_app_operator') ||
    runtime.config.role !== 'lc_app_runtime' ||
    metadata.config.database !== runtime.config.database ||
    !isDeepStrictEqual(metadata.config.identity, runtime.config.identity)
  )
    throw new ApplicationPgError('IDENTITY');
  const deadline =
    Date.now() +
    Math.min(runtime.config.transactionMs, metadata.config.transactionMs);
  return metadata.withClient(
    async (client) => {
      let began = false,
        committing = false;
      try {
        await verifySelectedCoordinationSchema(
          client,
          'application',
          metadata.config,
          profile,
        );
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        began = true;
        await client.query("SELECT set_config('transaction_timeout',$1,true)", [
          `${Math.max(1, deadline - Date.now())}ms`,
        ]);
        if (profile === 'wp1-runtime' || profile === 'wp2-runtime') {
          const binding = await client.query<{ valid: boolean }>(
            'SELECT lc_app.wp1_read_binding($1::jsonb) AS valid',
            [JSON.stringify(before)],
          );
          if (binding.rows[0]?.valid !== true)
            throw new ApplicationPgError('IDENTITY');
        } else {
          const binding = await client.query<{ valid: boolean }>(
            `SELECT (c.write_state='OPEN' AND c.data_timeline_id=$1 AND c.last_intent_id IS NOT NULL
        AND EXISTS(SELECT 1 FROM lc_app.application_timeline_events e WHERE e.event_id=c.last_event_id
          AND e.target_timeline_id=c.data_timeline_id AND e.result_state=c.write_state AND e.result_version=c.control_version
          AND e.intent_id=c.last_intent_id AND e.authority_revision=c.authority_revision_floor)
        AND c.authority_revision_floor<=$3::bigint AND b.data_timeline_id=$1 AND b.authority_generation::text=$2
        AND b.authority_environment=$4 AND b.authority_storage_identity=$5) AS valid
        FROM lc_app.application_timeline_control c CROSS JOIN lc_app.coordination_binding b`,
            [
              before.timeline_id,
              before.generation,
              before.revision,
              before.environment,
              before.storage_identity,
            ],
          );
          if (binding.rowCount !== 1 || binding.rows[0].valid !== true)
            throw new ApplicationPgError('IDENTITY');
          if (usesResumeCoordination(profile)) {
            const adoption = await client.query<{ valid: boolean }>(
              `SELECT EXISTS(SELECT 1 FROM lc_app.resume_adoptions a
          JOIN lc_app.application_timeline_control c ON a.intent_id=c.last_intent_id
          WHERE a.request_sha256=$1 AND a.request_sha256=encode(sha256(convert_to(a.request::text,'UTF8')),'hex')
          AND a.intent_id::text=$2 AND a.request->>'appEventId'=$3 AND c.last_event_id::text=$3
          AND (a.request->>'expectedControlVersion')::bigint+1=c.control_version AND c.control_version::text=$4
          AND a.inventory_sha256=a.request->>'inventorySha256' AND a.schema_sha256=a.request->>'applicationSchemaSha256'
          AND a.source_close_intent_id::text=a.request->>'sourceCloseIntentId') AS valid`,
              [
                before.resume_admission?.requestSha256,
                before.resume_admission?.intentId,
                before.resume_admission?.appEventId,
                before.resume_admission?.controlVersion,
              ],
            );
            if (adoption.rows[0].valid !== true)
              throw new ApplicationPgError('IDENTITY');
          }
        }
        const exported = await client.query<{ snapshot: string }>(
          'SELECT pg_export_snapshot() AS snapshot',
        );
        if (Date.now() >= deadline) throw new ApplicationPgError('TIMEOUT');
        const result = await work(exported.rows[0].snapshot, deadline);
        committing = true;
        if ((await client.query('COMMIT')).command !== 'COMMIT')
          throw new ApplicationPgError('UNKNOWN_COMMIT');
        committing = false;
        began = false;
        return result;
      } catch (e) {
        if (committing) {
          metadata.discard(client);
          throw new ApplicationPgError('UNKNOWN_COMMIT');
        }
        if (began)
          await client.query('ROLLBACK').catch(() => metadata.discard(client));
        throw e;
      }
    },
    { deadline },
  );
}
