import {
  grade,
  validateCourse,
  validateExercises,
  type ChoiceV1,
  type Course,
  type Unit,
} from './learning-content';

const question: ChoiceV1 = {
  id: 'choice',
  revision: 1,
  kind: 'single_choice',
  prompt: 'Good morning',
  choices: ['A', 'B'],
  correctChoice: 0,
};
const unit: Unit = {
  id: 'starter',
  title: { en: 'Starter' },
  description: { en: 'First encounters' },
  revision: 1,
  illustration: 'greetings',
  prerequisites: [],
  lessons: [{ lessonId: 'first-lesson', required: true, prerequisites: [] }],
  checkpoint: { id: 'first-review', revision: 1, exercises: [question] },
};
const course = (): Course =>
  structuredClone({
    _id: 'course-one',
    language: 'en',
    title: { en: 'First words' },
    level: 'Beginner',
    revision: 1,
    access: 'open',
    state: 'published',
    units: [unit],
  });

describe('managed learning content and precision', () => {
  test.each([
    [69, 'lesson', false],
    [70, 'lesson', true],
    [79, 'checkpoint', false],
    [80, 'checkpoint', true],
    [79, 'skip', false],
    [80, 'skip', true],
  ] as const)(
    'grades %i%% for %s without rounding into eligibility',
    (correct, kind, passed) => {
      expect(grade(correct, 100, kind)).toMatchObject({
        basisPoints: correct * 100,
        passed,
      });
    },
  );

  it('keeps explicit IDs stable and rejects duplicate membership', () => {
    const authored = course();
    expect(validateCourse(authored)).toEqual(['first-lesson']);
    authored.units[0].lessons.push(authored.units[0].lessons[0]);
    expect(() => validateCourse(authored)).toThrow();
  });

  it('rejects forward, circular, and optional prerequisites that would block required content', () => {
    const cyclic = course();
    cyclic.units[0].prerequisites = ['next-unit'];
    cyclic.units.push({
      ...cyclic.units[0],
      id: 'next-unit',
      prerequisites: ['starter'],
    });
    expect(() => validateCourse(cyclic)).toThrow();
    const optional = course();
    optional.units[0].lessons.unshift({
      lessonId: 'extra',
      required: false,
      prerequisites: [],
    });
    optional.units[0].lessons[1].prerequisites = ['extra'];
    expect(() => validateCourse(optional)).toThrow();
  });

  it('rejects unknown exercise types, revisions or ambiguous choices', () => {
    for (const exercise of [
      { ...question, kind: 'pair_matching' },
      { ...question, revision: 2 },
      { ...question, choices: ['A', 'A'] },
    ])
      expect(() => validateExercises([exercise as ChoiceV1])).toThrow();
  });
});
