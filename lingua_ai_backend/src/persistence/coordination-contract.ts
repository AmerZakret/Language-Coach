import { IDENTITY_V4 } from './pg-config';

// Values are observations, NOT authority capabilities. No constructor here can
// admit production work. Generation is pinned by a future fresh authority read.
export interface IsolatedFenceMetadata {
  readonly dataTimelineId: string;
  readonly authorityGeneration: string;
  readonly authorityRevision: string;
  readonly controlVersion: string;
  readonly storageIdentity: string;
  readonly databaseInstanceId: string;
}
export class CoordinationRequired extends Error {
  constructor(
    readonly code:
      | 'INVALID_FENCE_METADATA'
      | 'INVALID_LOCK_ORDER'
      | 'AUTHORITY_INTEGRATION_REQUIRED',
  ) {
    super(code);
    this.name = 'CoordinationRequired';
  }
}
const fields = [
  'dataTimelineId',
  'authorityGeneration',
  'authorityRevision',
  'controlVersion',
  'storageIdentity',
  'databaseInstanceId',
] as const;
const max = 9007199254740990n;

/** Capture only own data properties. Never execute input getters/toJSON. */
export function captureFenceMetadata(value: unknown): IsolatedFenceMetadata {
  const fail = (): never => {
    throw new CoordinationRequired('INVALID_FENCE_METADATA');
  };
  try {
    if (!value || typeof value !== 'object') return fail();
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (
      Reflect.ownKeys(descriptors).length !== fields.length ||
      Object.getOwnPropertySymbols(value).length !== 0 ||
      fields.some(
        (key) =>
          !descriptors[key] ||
          !('value' in descriptors[key]) ||
          typeof descriptors[key].value !== 'string',
      )
    )
      return fail();
    const result = Object.fromEntries(
      fields.map((key) => [key, descriptors[key].value as string]),
    ) as unknown as IsolatedFenceMetadata;
    if (
      !IDENTITY_V4.test(result.dataTimelineId) ||
      !IDENTITY_V4.test(result.databaseInstanceId) ||
      !/^[a-z][a-z0-9._-]{0,95}$/.test(result.storageIdentity)
    )
      return fail();
    for (const key of [
      'authorityGeneration',
      'authorityRevision',
      'controlVersion',
    ] as const) {
      const number = result[key];
      if (!/^(0|[1-9][0-9]{0,15})$/.test(number)) return fail();
      const parsed = BigInt(number);
      if (parsed > max || (key !== 'controlVersion' && parsed === 0n))
        return fail();
    }
    return Object.freeze(result);
  } catch {
    return fail();
  }
}

// Planning/validation only: never acquires locks or implies authorization.
// A0 -> A1 -> receipt -> barrier -> resource -> child. Exact byte ordering within
// each rank, with canonical validated keys supplied by domain adapters.
export const applicationLockRanks = Object.freeze({
  fence: 0,
  owner: 1,
  receipt: 2,
  barrier: 3,
  resource: 4,
  child: 5,
});
export type ApplicationLock = Readonly<{
  kind: keyof typeof applicationLockRanks;
  key: string;
}>;
export function orderedApplicationLocks(input: readonly ApplicationLock[]) {
  const fail = (): never => {
    throw new CoordinationRequired('INVALID_LOCK_ORDER');
  };
  try {
    if (!Array.isArray(input)) return fail();
    const elements = Object.getOwnPropertyDescriptors(input as object);
    const length: unknown = elements.length?.value;
    if (
      typeof length !== 'number' ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > 1024 ||
      Reflect.ownKeys(elements).length !== length + 1
    )
      return fail();
    const captured: ApplicationLock[] = [];
    for (let index = 0; index < length; index++) {
      const lock: unknown = elements[String(index)]?.value;
      if (!lock || typeof lock !== 'object') return fail();
      const properties = Object.getOwnPropertyDescriptors(lock);
      const kind: unknown = properties.kind?.value;
      const key: unknown = properties.key?.value;
      if (
        Reflect.ownKeys(properties).length !== 2 ||
        typeof kind !== 'string' ||
        !Object.hasOwn(applicationLockRanks, kind) ||
        typeof key !== 'string' ||
        !/^[A-Za-z0-9._:-]{1,256}$/.test(key)
      )
        return fail();
      captured.push(
        Object.freeze({ kind: kind as ApplicationLock['kind'], key }),
      );
    }
    captured.sort(
      (a, b) =>
        applicationLockRanks[a.kind] - applicationLockRanks[b.kind] ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    return Object.freeze(
      captured.filter(
        (lock, index) =>
          index === 0 ||
          lock.kind !== captured[index - 1].kind ||
          lock.key !== captured[index - 1].key,
      ),
    );
  } catch {
    return fail();
  }
}

/** No fake/default OPEN authority and no injected success callback. */
export function requireAuthorityCoordination(): never {
  throw new CoordinationRequired('AUTHORITY_INTEGRATION_REQUIRED');
}
