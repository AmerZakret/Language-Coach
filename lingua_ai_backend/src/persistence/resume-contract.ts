import { createHash } from 'node:crypto';
import { IDENTITY_V4 } from './pg-config';
import {
  captureClosePlan,
  IsolatedCoordinationError,
  type ClosePlan,
  type IntentPhase,
} from './isolated-coordination-contract';

export interface ResumePlan extends Omit<ClosePlan, 'kind'> {
  readonly kind: 'OPEN';
  readonly sourceCloseIntentId: string;
  readonly sourceCloseAppEventId: string;
  readonly inventorySha256: string;
  readonly applicationSchemaSha256: string;
  readonly authoritySchemaSha256: string;
  readonly profile:
    | 'same-lineage-no-effects-v1'
    | 'same-lineage-wp2-uploads-v1';
}
const baseFields = [
  'intentId',
  'coordinatorId',
  'kind',
  'environment',
  'authorityStorageIdentity',
  'appStorageIdentity',
  'appDatabaseInstanceId',
  'dataTimelineId',
  'generation',
  'expectedRevision',
  'expectedControlVersion',
  'appEventId',
] as const;
const extraFields = [
  'sourceCloseIntentId',
  'sourceCloseAppEventId',
  'inventorySha256',
  'applicationSchemaSha256',
  'authoritySchemaSha256',
  'profile',
] as const;
export function captureResumePlan(value: unknown): Readonly<ResumePlan> {
  const fail = (): never => {
    throw new IsolatedCoordinationError('INVALID_COORDINATION_PLAN');
  };
  try {
    if (!value || typeof value !== 'object') return fail();
    const descriptors = Object.getOwnPropertyDescriptors(value),
      fields = [...baseFields, ...extraFields];
    if (
      Reflect.ownKeys(descriptors).length !== 18 ||
      fields.some(
        (key) =>
          !descriptors[key] ||
          !('value' in descriptors[key]) ||
          typeof descriptors[key].value !== 'string',
      )
    )
      return fail();
    const captured = Object.fromEntries(
      fields.map((key) => [key, descriptors[key].value as string]),
    );
    const base = captureClosePlan(
      Object.fromEntries(
        baseFields.map((key) => [
          key,
          key === 'kind' ? 'CLOSE' : captured[key],
        ]),
      ),
    );
    if (
      captured.kind !== 'OPEN' ||
      !['same-lineage-no-effects-v1', 'same-lineage-wp2-uploads-v1'].includes(
        captured.profile,
      ) ||
      !IDENTITY_V4.test(captured.sourceCloseIntentId) ||
      !IDENTITY_V4.test(captured.sourceCloseAppEventId) ||
      ![
        'inventorySha256',
        'applicationSchemaSha256',
        'authoritySchemaSha256',
      ].every((key) => /^[0-9a-f]{64}$/.test(captured[key]))
    )
      return fail();
    return Object.freeze({
      ...base,
      ...Object.fromEntries(extraFields.map((key) => [key, captured[key]])),
      kind: 'OPEN',
    }) as unknown as Readonly<ResumePlan>;
  } catch {
    return fail();
  }
}
export interface ResumeIntent {
  intentId: string;
  request: ResumePlan;
  requestSha256: string;
  beginRevision: string;
  phase: IntentPhase;
  nextStep: number;
  actor: string;
}
export type RecoveryOutcome =
  | 'VERIFIED_COMMITTED'
  | 'VERIFIED_REJECTED_ABORTED'
  | 'PENDING_RECOVERY'
  | 'INCONSISTENT_MANUAL_INTERVENTION';
export interface RecoveryDecision {
  outcome: RecoveryOutcome;
  reason: string;
  intentId?: string;
  phase?: IntentPhase;
}
export function coordinationEventId(id: string, step: 1 | 4) {
  if (!IDENTITY_V4.test(id))
    throw new IsolatedCoordinationError('INVALID_COORDINATION_PLAN');
  const h = createHash('sha256')
    .update(id + ':' + step)
    .digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
