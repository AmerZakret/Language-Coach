import {
  assessSyntheticMedia,
  type SyntheticMediaObservation,
} from './rehearsal-media';
import { convertSynthetic } from './synthetic-converter';
import { sourceBundle } from './rehearsal-contract';
import {
  rehearsalOwner,
  rehearsalOther,
  rehearsalPin,
  syntheticBson,
  syntheticDocuments,
} from './rehearsal-fixture.test-support';

describe('synthetic converted Community media reconciliation', () => {
  const p = () =>
    convertSynthetic(sourceBundle(syntheticBson(), rehearsalPin), rehearsalPin);
  const o = (
    state: SyntheticMediaObservation['state'] = 'present',
  ): SyntheticMediaObservation => ({
    url: '/uploads/community/synthetic-one.webp',
    owner: rehearsalOwner,
    version: 'synthetic-v1',
    sha256: 'f'.repeat(64),
    state,
  });
  test.each(['present', 'pending', 'unknown'] as const)(
    '%s evidence never authorizes deletion or completion',
    (state) => {
      const r = assessSyntheticMedia(p(), [o(state)]);
      expect(r.references[0].deletionAuthorized).toBe(false);
      expect(r.references[0].completionAuthorized).toBe(false);
      expect(r.references[0].state).toBe(
        state === 'present' ? 'retained-synthetic-evidence' : state,
      );
    },
  );
  test('missing, duplicate and unreferenced bytes are retained', () => {
    expect(assessSyntheticMedia(p(), []).references[0].state).toBe('missing');
    expect(assessSyntheticMedia(p(), [o(), o()]).references[0].state).toBe(
      'duplicate-observation',
    );
    expect(
      assessSyntheticMedia(p(), [
        { ...o(), url: '/uploads/community/unreferenced.webp' },
      ]).unreferenced[0].deletionAuthorized,
    ).toBe(false);
  });
  test('owner conflicts and shared cross-owner references are visible', () => {
    expect(
      assessSyntheticMedia(p(), [{ ...o(), owner: rehearsalOther }])
        .references[0].state,
    ).toBe('owner-conflict');
    const d = syntheticDocuments();
    d.communityposts[1].imageUrl = o().url;
    const plan = convertSynthetic(
      sourceBundle(syntheticBson(d), rehearsalPin),
      rehearsalPin,
    );
    expect(
      assessSyntheticMedia(plan, [o()]).references.every(
        (r) => r.state === 'owner-conflict',
      ),
    ).toBe(true);
  });
  test('restart/replay reproduces the same evidence with no effects', () => {
    expect(assessSyntheticMedia(p(), [o('unknown')])).toEqual(
      assessSyntheticMedia(p(), [o('unknown')]),
    );
  });
  test('SELF-REVIEW: evidence digest binds observed versions and byte checksums', () => {
    const before = assessSyntheticMedia(p(), [o()]);
    expect(
      assessSyntheticMedia(p(), [{ ...o(), version: 'synthetic-v2' }]).sha256,
    ).not.toBe(before.sha256);
    expect(
      assessSyntheticMedia(p(), [{ ...o(), sha256: 'a'.repeat(64) }]).sha256,
    ).not.toBe(before.sha256);
  });
  test('SELF-REVIEW: observation enumeration order cannot change reconciliation identity', () => {
    const observations = [
      o(),
      { ...o(), url: '/uploads/community/extra-b.webp' },
      { ...o(), url: '/uploads/community/extra-a.webp' },
    ];
    expect(assessSyntheticMedia(p(), observations)).toEqual(
      assessSyntheticMedia(p(), [...observations].reverse()),
    );
  });
});
