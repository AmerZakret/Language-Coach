import { allLessons } from './data';
import {
  legacyCourseDefinitions,
  legacyPlacement,
  validateLegacyCurriculum,
} from './legacy-curriculum';

describe('repository legacy curriculum', () => {
  it('validates every existing lesson by authored identity independently of source iteration order', () => {
    const first = validateLegacyCurriculum(allLessons, legacyCourseDefinitions);
    const second = validateLegacyCurriculum(
      [...allLessons].reverse(),
      legacyCourseDefinitions,
    );
    expect([...second]).toEqual([...first]);
    expect(first.size).toBe(allLessons.length);
    expect(
      legacyPlacement({ ...allLessons[0], targetLanguage: 'English' }),
    ).toEqual(legacyPlacement(allLessons[0]));
    expect(legacyPlacement(allLessons[0])).toMatchObject({
      courseId: 'legacy-english',
      unitId: 'legacy-en-beginner',
      order: 1,
      checkpoint: 'unavailable',
      skipTest: 'unavailable',
    });
  });

  it('rejects cross-language or cross-level membership and unknown references', () => {
    const [english] = legacyCourseDefinitions;
    for (const id of ['fr_1', 'en_e_1', 'unknown-lesson']) {
      expect(() =>
        validateLegacyCurriculum(allLessons, [
          {
            ...english,
            units: [{ ...english.units[0], lessonIds: [id] }],
          },
        ]),
      ).toThrow('Invalid legacy lesson membership or ordering');
    }
  });

  it('rejects duplicate memberships, backwards order and missing prior levels', () => {
    const [english] = legacyCourseDefinitions;
    for (const ids of [
      ['en_b_1', 'en_b_1'],
      ['en_b_2', 'en_b_1'],
    ]) {
      expect(() =>
        validateLegacyCurriculum(allLessons, [
          {
            ...english,
            units: [{ ...english.units[0], lessonIds: ids }],
          },
        ]),
      ).toThrow('Invalid legacy lesson membership or ordering');
    }
    expect(() =>
      validateLegacyCurriculum(allLessons, [
        { ...english, units: [english.units[1]] },
      ]),
    ).toThrow('Invalid or unreachable legacy unit');
  });

  it('preserves the legacy fallback for changed classifications and deployment-specific lessons', () => {
    expect(
      legacyPlacement({ ...allLessons[0], targetLanguage: 'fr' }),
    ).toBeUndefined();
    expect(
      legacyPlacement({ ...allLessons[0], id: 'deployment-id' }),
    ).toBeUndefined();
  });
});
