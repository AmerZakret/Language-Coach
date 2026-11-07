import {
  captureFenceMetadata,
  orderedApplicationLocks,
  requireAuthorityCoordination,
} from './coordination-contract';

const valid = () => ({
  dataTimelineId: '11111111-1111-4111-8111-111111111111',
  authorityGeneration: '1',
  authorityRevision: '3',
  controlVersion: '0',
  storageIdentity: 'synthetic-m3a-app',
  databaseInstanceId: '33333333-3333-4333-8333-333333333333',
});
describe('inactive coordination contract', () => {
  it('captures immutable metadata without retaining caller aliases', () => {
    const value = valid();
    const captured = captureFenceMetadata(value);
    value.authorityRevision = '4';
    expect(captured.authorityRevision).toBe('3');
    expect(Object.isFrozen(captured)).toBe(true);
  });
  it.each([
    undefined,
    null,
    {},
    { ...valid(), extra: 'value' },
    { ...valid(), authorityGeneration: '0' },
    { ...valid(), authorityGeneration: 1 },
    { ...valid(), authorityRevision: '01' },
    { ...valid(), controlVersion: '-1' },
    { ...valid(), authorityRevision: '9007199254740991' },
    { ...valid(), dataTimelineId: "'; SELECT 1" },
    { ...valid(), storageIdentity: 'authority/other' },
    { ...valid(), [Symbol('extra')]: true },
    { ...valid(), authorityRevision: '3\n' },
    { ...valid(), dataTimelineId: valid().dataTimelineId + '\n' },
    { ...valid(), storageIdentity: 'synthetic-m3a-app\n' },
  ])('rejects missing, ambiguous or hostile metadata %#', (value) => {
    expect(() => captureFenceMetadata(value)).toThrow('INVALID_FENCE_METADATA');
  });
  it('does not execute accessor properties', () => {
    const value = valid();
    let invoked = false;
    const getter = (): string => {
      invoked = true;
      return '1';
    };
    Object.defineProperty(value, 'authorityGeneration', { get: getter });
    expect(() => captureFenceMetadata(value)).toThrow('INVALID_FENCE_METADATA');
    expect(invoked).toBe(false);
  });
  it('orders, deduplicates and freezes the local acquisition plan', () => {
    const plan = orderedApplicationLocks([
      { kind: 'resource', key: 'b' },
      { kind: 'owner', key: 'z' },
      { kind: 'fence', key: 'global' },
      { kind: 'resource', key: 'a' },
      { kind: 'resource', key: 'a' },
    ]);
    expect(plan.map((lock) => lock.key)).toEqual(['global', 'z', 'a', 'b']);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(() =>
      orderedApplicationLocks([{ kind: 'owner', key: "a'; DROP TABLE x" }]),
    ).toThrow('INVALID_LOCK_ORDER');
  });
  it('always refuses live coordination until genuine integration exists', () => {
    expect(() => requireAuthorityCoordination()).toThrow(
      'AUTHORITY_INTEGRATION_REQUIRED',
    );
  });
  it('rejects newline-terminated lock identities', () => {
    expect(() =>
      orderedApplicationLocks([{ kind: 'owner', key: 'owner\n' }]),
    ).toThrow('INVALID_LOCK_ORDER');
  });
  it('rejects accessor lock fields without invoking them or exposing errors', () => {
    let invoked = false;
    const lock = Object.defineProperty({ key: 'owner' }, 'kind', {
      get: () => {
        invoked = true;
        throw Error('synthetic-private');
      },
    });
    expect(() =>
      orderedApplicationLocks([lock as { kind: 'owner'; key: string }]),
    ).toThrow('INVALID_LOCK_ORDER');
    expect(invoked).toBe(false);
  });
  it('rejects hostile array methods and sparse/accessor elements without invoking them', () => {
    let invoked = false;
    const input = [{ kind: 'owner' as const, key: 'owner' }];
    Object.defineProperty(input, 'map', {
      value: () => {
        invoked = true;
        throw Error('synthetic-private');
      },
    });
    expect(() => orderedApplicationLocks(input)).toThrow('INVALID_LOCK_ORDER');
    expect(invoked).toBe(false);
    const accessor: { kind: 'owner'; key: string }[] = [];
    Object.defineProperty(accessor, '0', {
      get: () => {
        invoked = true;
        throw Error('synthetic-private');
      },
    });
    expect(() => orderedApplicationLocks(accessor)).toThrow(
      'INVALID_LOCK_ORDER',
    );
    expect(invoked).toBe(false);
    expect(() =>
      orderedApplicationLocks(new Array(2) as { kind: 'owner'; key: string }[]),
    ).toThrow('INVALID_LOCK_ORDER');
  });
});
