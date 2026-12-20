import { tryTargetLanguage } from '../common/target-language';
import { allLessons } from './data';
import { LESSON_LEVELS, prerequisiteLevels } from './lesson-progression';

type SourceLesson = {
  id: string;
  targetLanguage: string;
  level: string;
  order: number;
};
type Unit = { id: string; level: string; lessonIds: readonly string[] };
type Course = { id: string; language: string; units: readonly Unit[] };

// Explicit repository seed memberships. These identifiers describe legacy
// browsing and never move a lesson into protected delivery.
export const legacyCourseDefinitions: readonly Course[] = [
  {
    id: 'legacy-english',
    language: 'en',
    units: [
      {
        id: 'legacy-en-beginner',
        level: 'Beginner',
        lessonIds: [
          'en_b_1',
          'en_b_2',
          'en_b_3',
          'en_b_4',
          'en_b_5',
          'en_b_6',
          'en_b_7',
          'en_b_8',
          'en_b_9',
          'en_b_10',
        ],
      },
      {
        id: 'legacy-en-elementary',
        level: 'Elementary',
        lessonIds: [
          'en_e_1',
          'en_e_2',
          'en_e_3',
          'en_e_4',
          'en_e_5',
          'en_e_6',
          'en_e_7',
          'en_e_8',
          'en_e_9',
          'en_e_10',
        ],
      },
      {
        id: 'legacy-en-pre-intermediate',
        level: 'Pre-Intermediate',
        lessonIds: [
          'en_p_1',
          'en_p_2',
          'en_p_3',
          'en_p_4',
          'en_p_5',
          'en_p_6',
          'en_p_7',
          'en_p_8',
          'en_p_9',
          'en_p_10',
        ],
      },
    ],
  },
  {
    id: 'legacy-spanish',
    language: 'es',
    units: [
      {
        id: 'legacy-es-beginner',
        level: 'Beginner',
        lessonIds: ['es_1', 'es_2', 'es_3', 'es_4', 'es_5', 'es_6'],
      },
    ],
  },
  {
    id: 'legacy-german',
    language: 'de',
    units: [
      {
        id: 'legacy-de-beginner',
        level: 'Beginner',
        lessonIds: ['de_1', 'de_2', 'de_3', 'de_4', 'de_5', 'de_6'],
      },
    ],
  },
  {
    id: 'legacy-french',
    language: 'fr',
    units: [
      {
        id: 'legacy-fr-beginner',
        level: 'Beginner',
        lessonIds: ['fr_1', 'fr_2', 'fr_3', 'fr_4', 'fr_5', 'fr_6'],
      },
    ],
  },
  {
    id: 'legacy-arabic',
    language: 'ar',
    units: [
      {
        id: 'legacy-ar-beginner',
        level: 'Beginner',
        lessonIds: ['ar_1', 'ar_2', 'ar_3', 'ar_4', 'ar_5', 'ar_6'],
      },
    ],
  },
];

export type LegacyPlacement = {
  courseId: string;
  unitId: string;
  order: number;
  checkpoint: 'unavailable';
  skipTest: 'unavailable';
};
type ValidatedPlacement = LegacyPlacement & { language: string; level: string };
const validId = (id: string) => /^[a-z][a-z0-9-]{0,79}$/.test(id);

export function validateLegacyCurriculum(
  source: readonly SourceLesson[],
  definitions: readonly Course[],
) {
  const authored = new Map<string, SourceLesson>();
  for (const lesson of source) {
    if (authored.has(lesson.id))
      throw new Error('Duplicate authored lesson identity');
    authored.set(lesson.id, lesson);
  }
  const courseIds = new Set<string>();
  const languages = new Set<string>();
  const unitIds = new Set<string>();
  const placements = new Map<string, ValidatedPlacement>();
  for (const course of definitions) {
    if (
      !validId(course.id) ||
      courseIds.has(course.id) ||
      languages.has(course.language) ||
      tryTargetLanguage(course.language) !== course.language ||
      !course.units.length
    ) {
      throw new Error('Invalid or duplicate legacy course');
    }
    courseIds.add(course.id);
    languages.add(course.language);
    const earlierLevels = new Set<string>();
    let previousLevel = -1;
    for (const unit of course.units) {
      const level = LESSON_LEVELS.findIndex(
        (candidate) => candidate === unit.level,
      );
      if (
        !validId(unit.id) ||
        unitIds.has(unit.id) ||
        level <= previousLevel ||
        prerequisiteLevels(unit.level).some(
          (prior) => !earlierLevels.has(prior),
        ) ||
        !unit.lessonIds.length
      ) {
        throw new Error('Invalid or unreachable legacy unit');
      }
      unitIds.add(unit.id);
      earlierLevels.add(unit.level);
      previousLevel = level;
      let previousOrder = 0;
      for (const lessonId of unit.lessonIds) {
        const lesson = authored.get(lessonId);
        if (
          !lesson ||
          placements.has(lessonId) ||
          lesson.targetLanguage !== course.language ||
          lesson.level !== unit.level ||
          !Number.isSafeInteger(lesson.order) ||
          lesson.order <= previousOrder
        ) {
          throw new Error('Invalid legacy lesson membership or ordering');
        }
        previousOrder = lesson.order;
        placements.set(lessonId, {
          courseId: course.id,
          unitId: unit.id,
          language: course.language,
          level: unit.level,
          order: lesson.order,
          checkpoint: 'unavailable',
          skipTest: 'unavailable',
        });
      }
    }
  }
  return placements;
}

const placements = validateLegacyCurriculum(
  allLessons,
  legacyCourseDefinitions,
);

export function legacyPlacement(
  lesson: SourceLesson,
): LegacyPlacement | undefined {
  const placement = placements.get(lesson.id);
  if (
    !placement ||
    placement.language !== tryTargetLanguage(lesson.targetLanguage) ||
    placement.level !== lesson.level ||
    placement.order !== lesson.order
  ) {
    return undefined;
  }
  const { courseId, unitId, order, checkpoint, skipTest } = placement;
  return { courseId, unitId, order, checkpoint, skipTest };
}
