import { ApplicationPgError, pgError, type PgFailure } from './pg-errors';
import { IDENTITY_V4 } from './pg-config';

export type CoordinationCode =
  | 'HIGH_WATER_REQUIRED'
  | 'HIGH_WATER_CONFLICT'
  | 'INSTALL_ISOLATION_REQUIRED'
  | 'INVALID_RECOVERY_DELIVERY'
  | 'STALE_RECOVERY_WORKER'
  | 'RECOVERY_EXHAUSTED'
  | 'INVALID_IMPORT_ASSESSMENT'
  | 'ADOPTION_REQUIRED'
  | 'INCONSISTENT_EVIDENCE'
  | 'EFFECTS_RECONCILIATION_REQUIRED'
  | 'INVALID_COORDINATION_PLAN'
  | 'COORDINATION_CONFLICT'
  | 'RECOVERY_REQUIRED'
  | 'AUTHORITY_STATE_INVALID'
  | 'STALE_OR_CLOSED_FENCE'
  | 'INVALID_FENCE_METADATA'
  | 'FENCE_EXHAUSTED'
  | 'AUTHORITY_CLOSED'
  | 'INVALID_ADMISSION'
  | 'UNKNOWN_AUTHORITY_COMMIT'
  | 'UNKNOWN_APPLICATION_COMMIT';
export class IsolatedCoordinationError extends ApplicationPgError {
  constructor(
    readonly code: CoordinationCode,
    category: PgFailure = 'ABORTED',
  ) {
    super(category);
    this.message = code;
    this.name = 'IsolatedCoordinationError';
  }
}
const sqlCodes: CoordinationCode[] = [
  'HIGH_WATER_REQUIRED',
  'HIGH_WATER_CONFLICT',
  'INSTALL_ISOLATION_REQUIRED',
  'INVALID_RECOVERY_DELIVERY',
  'STALE_RECOVERY_WORKER',
  'RECOVERY_EXHAUSTED',
  'INVALID_IMPORT_ASSESSMENT',
  'ADOPTION_REQUIRED',
  'INCONSISTENT_EVIDENCE',
  'EFFECTS_RECONCILIATION_REQUIRED',
  'INVALID_COORDINATION_PLAN',
  'COORDINATION_CONFLICT',
  'RECOVERY_REQUIRED',
  'AUTHORITY_STATE_INVALID',
  'STALE_OR_CLOSED_FENCE',
  'INVALID_FENCE_METADATA',
  'FENCE_EXHAUSTED',
];
export function coordinationError(error: unknown): ApplicationPgError {
  if (error instanceof ApplicationPgError) return error;
  try {
    const properties =
      error && typeof error === 'object'
        ? Object.getOwnPropertyDescriptors(error)
        : {};
    const code: unknown = properties.code?.value,
      message: unknown = properties.message?.value;
    if (
      code === 'P0001' &&
      typeof message === 'string' &&
      sqlCodes.includes(message as CoordinationCode)
    )
      return new IsolatedCoordinationError(message as CoordinationCode);
  } catch {
    /* no input getter/cause is exposed */
  }
  return pgError(error);
}
export interface ClosePlan {
  readonly intentId: string;
  readonly coordinatorId: string;
  readonly kind: 'CLOSE';
  readonly environment: string;
  readonly authorityStorageIdentity: string;
  readonly appStorageIdentity: string;
  readonly appDatabaseInstanceId: string;
  readonly dataTimelineId: string;
  readonly generation: string;
  readonly expectedRevision: string;
  readonly expectedControlVersion: string;
  readonly appEventId: string;
}
const fields = [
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
export function captureClosePlan(input: unknown): ClosePlan {
  const fail = (): never => {
    throw new IsolatedCoordinationError('INVALID_COORDINATION_PLAN');
  };
  try {
    if (!input || typeof input !== 'object') return fail();
    const properties = Object.getOwnPropertyDescriptors(input);
    if (
      Reflect.ownKeys(properties).length !== fields.length ||
      fields.some(
        (key) =>
          !properties[key] ||
          !('value' in properties[key]) ||
          typeof properties[key].value !== 'string',
      )
    )
      return fail();
    const plan = Object.fromEntries(
      fields.map((key) => [key, properties[key].value as string]),
    ) as unknown as ClosePlan;
    if (
      plan.kind !== 'CLOSE' ||
      !/^[a-z][a-z0-9._-]{0,63}$/.test(plan.environment) ||
      !/^[a-z][a-z0-9._-]{0,95}$/.test(plan.authorityStorageIdentity) ||
      !/^[a-z][a-z0-9._-]{0,95}$/.test(plan.appStorageIdentity)
    )
      return fail();
    for (const key of [
      'intentId',
      'coordinatorId',
      'appDatabaseInstanceId',
      'dataTimelineId',
      'appEventId',
    ] as const)
      if (!IDENTITY_V4.test(plan[key])) return fail();
    for (const key of [
      'generation',
      'expectedRevision',
      'expectedControlVersion',
    ] as const) {
      if (!/^(0|[1-9][0-9]{0,15})$/.test(plan[key])) return fail();
      const value = BigInt(plan[key]);
      if (
        value > 9007199254740990n ||
        (key !== 'expectedControlVersion' && value === 0n)
      )
        return fail();
    }
    if (
      BigInt(plan.expectedRevision) > 9007199254740988n ||
      BigInt(plan.expectedControlVersion) >= 9007199254740990n
    )
      return fail();
    return Object.freeze(plan);
  } catch {
    return fail();
  }
}
export type IntentPhase =
  | 'PREPARED'
  | 'APP_COMMITTED'
  | 'VERIFIED'
  | 'COMPLETE';
export interface CoordinationIntent {
  intentId: string;
  request: ClosePlan;
  requestSha256: string;
  beginRevision: string;
  phase: IntentPhase;
  nextStep: number;
  actor: string;
}
export interface CoordinationSnapshot {
  last_event: string;
  resume_gate_valid?: boolean;
  resume_admission?: {
    intentId: string;
    appEventId: string;
    requestSha256: string;
    controlVersion: string;
  };
  environment: string;
  storage_identity: string;
  timeline_id: string;
  generation: string;
  revision: string;
  mode: 'OPEN' | 'CLOSED' | 'MAINTENANCE';
  application_storage_identity: string;
  application_database_instance_id: string;
  is_primary: boolean;
  ledger_valid: boolean;
  audit_valid: boolean;
  binding_audit_valid: boolean;
  issued_count: string;
  audit_count: string;
  coordination_protocol: number;
  pending_intent_count: string;
  pending_effect_count: string;
  orphan_effect_count: string;
}
