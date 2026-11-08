import { IDENTITY_V4 } from './pg-config';
import {
  captureClosePlan,
  IsolatedCoordinationError,
  type ClosePlan,
} from './isolated-coordination-contract';
export interface SealPlan extends Omit<ClosePlan, 'kind'> {
  readonly kind: 'SEAL';
  readonly sourceTimelineId: string;
  readonly sourceGeneration: string;
  readonly sourceLastEventId: string;
  readonly sourceLastIntentId: string;
  readonly sourceState: 'OPEN' | 'CLOSED';
  readonly sourceAuthorityFloor: string;
  readonly sourceSchemaSha256: string;
  readonly checkpointId: string;
  readonly inventorySha256: string;
}
const extra = [
  'sourceTimelineId',
  'sourceGeneration',
  'sourceLastEventId',
  'sourceLastIntentId',
  'sourceState',
  'sourceAuthorityFloor',
  'sourceSchemaSha256',
  'checkpointId',
  'inventorySha256',
] as const;
const base = [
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
export function captureSealPlan(value: unknown): Readonly<SealPlan> {
  const fail = (): never => {
    throw new IsolatedCoordinationError('INVALID_COORDINATION_PLAN');
  };
  try {
    if (!value || typeof value !== 'object') return fail();
    const d = Object.getOwnPropertyDescriptors(value),
      keys = [...base, ...extra];
    if (
      Reflect.ownKeys(d).length !== 21 ||
      keys.some(
        (k) => !d[k] || !('value' in d[k]) || typeof d[k].value !== 'string',
      )
    )
      return fail();
    const r = Object.fromEntries(keys.map((k) => [k, d[k].value as string]));
    const b = captureClosePlan(
      Object.fromEntries(base.map((k) => [k, k === 'kind' ? 'CLOSE' : r[k]])),
    );
    if (
      r.kind !== 'SEAL' ||
      ![
        'sourceTimelineId',
        'sourceLastEventId',
        'sourceLastIntentId',
        'checkpointId',
      ].every((k) => IDENTITY_V4.test(r[k])) ||
      !['OPEN', 'CLOSED'].includes(r.sourceState) ||
      !['sourceSchemaSha256', 'inventorySha256'].every((k) =>
        /^[a-f0-9]{64}$/.test(r[k]),
      )
    )
      return fail();
    for (const k of ['sourceGeneration', 'sourceAuthorityFloor'])
      if (
        !/^(0|[1-9][0-9]{0,15})$/.test(r[k]) ||
        BigInt(r[k]) > 9007199254740990n
      )
        return fail();
    if (
      r.sourceGeneration === '0' ||
      BigInt(r.sourceGeneration) >= BigInt(b.generation) ||
      r.sourceTimelineId === b.dataTimelineId ||
      BigInt(r.sourceAuthorityFloor) > BigInt(b.expectedRevision) ||
      (r.sourceState === 'CLOSED' && r.appEventId !== r.sourceLastEventId)
    )
      return fail();
    return Object.freeze({
      ...b,
      ...Object.fromEntries(extra.map((k) => [k, r[k]])),
      kind: 'SEAL',
    }) as unknown as Readonly<SealPlan>;
  } catch {
    return fail();
  }
}
export interface SealIntent {
  intentId: string;
  request: SealPlan;
  requestSha256: string;
  beginRevision: string;
  phase: 'PREPARED' | 'APP_COMMITTED' | 'VERIFIED' | 'COMPLETE';
  nextStep: number;
  actor: string;
}
