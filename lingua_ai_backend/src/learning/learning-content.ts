import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { Lesson } from '../lessons/schemas/lesson.schema';

export const lessonPass = 70;
export const assessmentPass = 80;
export const learningId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const legacyExerciseTypes = new Set([
  'multiple_choice',
  'fill_blank',
  'meaning_match',
  'vocabulary_match',
  'grammar_correction',
  'translation_tr_to_target',
  'translation_target_to_tr',
]);
const artNames = new Set([
  'coffee',
  'microphone',
  'flashcards',
  'greetings',
  'map',
  'trophy',
]);
export type Localized = { en: string; tr?: string; ar?: string };
export type AttemptKind = 'lesson' | 'checkpoint' | 'skip';
export type ChoiceV1 = {
  id: string;
  revision: 1;
  kind: 'single_choice';
  prompt: string;
  choices: string[];
  correctChoice: number;
  objective?: string;
  explanation?: string;
  label?: string;
};
export type AnswerV1 = { revision: 1; kind: 'single_choice'; choice: number };
export type Assessment = {
  id: string;
  revision: number;
  exercises: ChoiceV1[];
};
export type LessonMembership = {
  lessonId: string;
  title?: Localized;
  description?: Localized;
  required: boolean;
  prerequisites: string[];
};
export type Unit = {
  id: string;
  title: Localized;
  description: Localized;
  revision: number;
  illustration: string;
  prerequisites: string[];
  lessons: LessonMembership[];
  checkpoint: Assessment;
  skip?: Assessment;
};
export type Course = {
  _id: string;
  language: string;
  level: string;
  title: Localized;
  revision: number;
  state: 'draft' | 'published' | 'archived';
  access: 'open' | 'restricted';
  units: Unit[];
};

export function unsupportedContent(): never {
  throw new ConflictException({
    code: 'LEARNING_CONTENT_UNAVAILABLE',
    message:
      'This learning activity is unavailable or requires a newer client.',
  });
}

const textWithin = (value: unknown, size: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= size;
const idValid = (value: unknown): value is string =>
  typeof value === 'string' && learningId.test(value);
const revisionValid = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;
const localized = (value: Localized) =>
  !!value &&
  textWithin(value.en, 1024) &&
  (value.tr === undefined || textWithin(value.tr, 1024)) &&
  (value.ar === undefined || textWithin(value.ar, 1024));
function precedes(value: string[], earlier: Set<string>) {
  return (
    Array.isArray(value) &&
    new Set(value).size === value.length &&
    value.every((id) => earlier.has(id))
  );
}

export function validateExercises(exercises: ChoiceV1[]) {
  if (
    !Array.isArray(exercises) ||
    exercises.length < 1 ||
    exercises.length > 100
  )
    unsupportedContent();
  const seen = new Set<string>();
  for (const q of exercises) {
    if (
      !q ||
      !idValid(q.id) ||
      seen.has(q.id) ||
      q.kind !== 'single_choice' ||
      q.revision !== 1 ||
      !textWithin(q.prompt, 3000) ||
      !Array.isArray(q.choices) ||
      q.choices.length < 2 ||
      q.choices.length > 12 ||
      !q.choices.every((choice) => textWithin(choice, 1000)) ||
      new Set(q.choices).size !== q.choices.length ||
      !Number.isInteger(q.correctChoice) ||
      q.correctChoice < 0 ||
      q.correctChoice >= q.choices.length ||
      (q.objective !== undefined && !textWithin(q.objective, 250)) ||
      (q.explanation !== undefined && !textWithin(q.explanation, 2500))
    )
      unsupportedContent();
    seen.add(q.id);
  }
  return exercises;
}

export function validateCourse(course: Course) {
  if (
    !idValid(course._id) ||
    !localized(course.title) ||
    !revisionValid(course.revision) ||
    !['en', 'de', 'fr', 'es', 'ar'].includes(course.language) ||
    !textWithin(course.level, 80) ||
    !['open', 'restricted'].includes(course.access) ||
    !Array.isArray(course.units) ||
    !course.units.length ||
    course.units.length > 50
  )
    unsupportedContent();
  const units = new Set<string>();
  const lessonIds = new Set<string>();
  const assessmentIds = new Set<string>();
  for (const unit of course.units) {
    if (
      !unit ||
      !idValid(unit.id) ||
      units.has(unit.id) ||
      !localized(unit.title) ||
      !localized(unit.description) ||
      !artNames.has(unit.illustration) ||
      !revisionValid(unit.revision) ||
      !precedes(unit.prerequisites, units) ||
      !Array.isArray(unit.lessons) ||
      !unit.lessons.length ||
      unit.lessons.length > 50
    )
      unsupportedContent();
    const earlier = new Set<string>();
    const required = new Set<string>();
    for (const lesson of unit.lessons) {
      if (
        !lesson ||
        !idValid(lesson.lessonId) ||
        lessonIds.has(lesson.lessonId) ||
        typeof lesson.required !== 'boolean' ||
        !precedes(lesson.prerequisites, lesson.required ? required : earlier) ||
        (lesson.title !== undefined && !localized(lesson.title)) ||
        (lesson.description !== undefined && !localized(lesson.description))
      )
        unsupportedContent();
      lessonIds.add(lesson.lessonId);
      earlier.add(lesson.lessonId);
      if (lesson.required) required.add(lesson.lessonId);
    }
    if (!required.size) unsupportedContent();
    for (const assessment of [
      unit.checkpoint,
      ...(unit.skip === undefined ? [] : [unit.skip]),
    ]) {
      if (
        !assessment ||
        !idValid(assessment.id) ||
        assessmentIds.has(assessment.id) ||
        !revisionValid(assessment.revision)
      )
        unsupportedContent();
      assessmentIds.add(assessment.id);
      validateExercises(assessment.exercises);
    }
    units.add(unit.id);
  }
  return [...lessonIds];
}

export function lessonExercises(lesson: Lesson): ChoiceV1[] {
  if (
    !revisionValid(lesson.contentRevision) ||
    !Array.isArray(lesson.questions)
  )
    unsupportedContent();
  return validateExercises(
    lesson.questions.map((q) => {
      if (!q || !legacyExerciseTypes.has(q.type) || !Array.isArray(q.options))
        unsupportedContent();
      return {
        id: q.id,
        revision: 1,
        kind: 'single_choice',
        prompt: q.question,
        choices: q.options,
        correctChoice: q.options.indexOf(q.correctAnswer),
        label: q.type,
      };
    }),
  );
}

export function contentStamp(
  course: Course,
  unit: Unit,
  revision: number,
  exercises: ChoiceV1[],
) {
  // Internal only. The value is never sent in a response or written to logs.
  return createHash('sha256')
    .update(
      JSON.stringify([
        course.revision,
        unit.revision,
        revision,
        exercises.map((q) => [
          q.id,
          q.revision,
          q.kind,
          q.prompt,
          q.choices,
          q.correctChoice,
          q.objective,
          q.explanation,
          q.label,
        ]),
      ]),
    )
    .digest('hex');
}

export function grade(correct: number, total: number, kind: AttemptKind) {
  const threshold = kind === 'lesson' ? lessonPass : assessmentPass;
  return {
    basisPoints: Math.floor((correct * 10000) / total),
    passed: correct * 100 >= threshold * total,
    threshold,
  };
}

export function exerciseView(q: ChoiceV1) {
  return {
    id: q.id,
    revision: q.revision,
    kind: q.kind,
    prompt: q.prompt,
    choices: q.choices,
    label: q.label,
  };
}
