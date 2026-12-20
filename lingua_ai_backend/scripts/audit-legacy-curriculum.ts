import { allLessons } from '../src/lessons/data';
import {
  legacyCourseDefinitions,
  validateLegacyCurriculum,
} from '../src/lessons/legacy-curriculum';
import { prerequisiteLevels } from '../src/lessons/lesson-progression';

if (process.argv.slice(2).some((arg) => arg !== '--dry-run')) {
  throw new Error('Only a read-only dry run is supported.');
}

const placements = validateLegacyCurriculum(
  allLessons,
  legacyCourseDefinitions,
);
const lessonsById = new Map(allLessons.map((lesson) => [lesson.id, lesson]));
const labels = new Map<string, number>();
const prompts = new Map<string, number>();
for (const lesson of allLessons) {
  for (const question of lesson.questions) {
    labels.set(question.type, (labels.get(question.type) ?? 0) + 1);
    const prompt =
      lesson.targetLanguage +
      ':' +
      question.question
        .trim()
        .normalize('NFC')
        .replace(/\s+/gu, ' ')
        .toLowerCase();
    prompts.set(prompt, (prompts.get(prompt) ?? 0) + 1);
  }
}
process.stdout.write(
  JSON.stringify(
    {
      mode: 'read-only',
      courses: legacyCourseDefinitions.map((course) => ({
        id: course.id,
        language: course.language,
        units: course.units.map((unit) => ({
          ...unit,
          prerequisites: prerequisiteLevels(unit.level),
          checkpoint: 'unavailable',
          skipTest: 'unavailable',
          questions: unit.lessonIds.reduce(
            (count, id) => count + (lessonsById.get(id)?.questions.length ?? 0),
            0,
          ),
        })),
      })),
      totalLessons: allLessons.length,
      legacyMapped: placements.size,
      managedMapped: 0,
      unmappedLegacy: allLessons
        .filter((lesson) => !placements.has(lesson.id))
        .map((lesson) => lesson.id),
      questionsByLabel: Object.fromEntries(
        [...labels].sort(([a], [b]) => a.localeCompare(b)),
      ),
      duplicatePromptGroupsWithinLanguage: [...prompts.values()].filter(
        (count) => count > 1,
      ).length,
    },
    null,
    2,
  ) + '\n',
);
