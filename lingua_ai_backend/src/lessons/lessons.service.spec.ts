import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Model } from 'mongoose';
import { allLessons } from './data';
import { LESSON_LEVELS } from './lesson-progression';

test('the approved catalog has playable starts and structurally valid exercises', () => {
  expect(new Set(allLessons.map(({ id }) => id)).size).toBe(allLessons.length);
  expect(
    new Set(allLessons.map(({ targetLanguage }) => targetLanguage)),
  ).toEqual(new Set(['en', 'de', 'es', 'fr', 'ar']));
  for (const language of ['en', 'de', 'es', 'fr', 'ar']) {
    const catalog = allLessons.filter(
      ({ targetLanguage }) => targetLanguage === language,
    );
    expect(catalog.some(({ level }) => level === 'Beginner')).toBe(true);
    for (const level of new Set(catalog.map((lesson) => lesson.level))) {
      const orders = catalog
        .filter((lesson) => lesson.level === level)
        .map(({ order }) => order);
      expect(LESSON_LEVELS).toContain(level);
      expect(new Set(orders).size).toBe(orders.length);
      expect(
        orders.every((order) => Number.isInteger(order) && order >= 0),
      ).toBe(true);
    }
    for (const lesson of catalog) {
      expect(lesson.id).toMatch(/^[a-z0-9_]+$/);
      expect(lesson.questions.length).toBeGreaterThan(0);
      expect(new Set(lesson.questions.map(({ id }) => id)).size).toBe(
        lesson.questions.length,
      );
      for (const question of lesson.questions) {
        expect(question.id).toBeTruthy();
        expect(question.question.trim()).toBeTruthy();
        expect(question.options.length).toBeGreaterThanOrEqual(2);
        expect(new Set(question.options).size).toBe(question.options.length);
        expect(question.options.every((option) => option.trim())).toBe(true);
        expect(question.options).toContain(question.correctAnswer);
      }
    }
  }
});
import { LessonsService } from './lessons.service';
import { Lesson } from './schemas/lesson.schema';

describe('Lesson ID contract', () => {
  const findOne = jest.fn(({ id }) => ({
    lean: () =>
      Promise.resolve(allLessons.find((lesson) => lesson.id === id) ?? null),
  }));
  const model = { findOne, find: jest.fn() };
  const service = new LessonsService(model as unknown as Model<Lesson>);

  beforeEach(() => jest.clearAllMocks());

  it.each(['en_b_1', 'de_1', 'es_1', 'fr_1', 'ar_1'])(
    'resolves canonical seed ID %s without altering the response',
    async (id) => {
      expect(await service.findOne(id)).toEqual(
        allLessons.find((lesson) => lesson.id === id),
      );
      expect(findOne).toHaveBeenCalledWith({
        id,
        delivery: { $ne: 'managed' },
      });
    },
  );

  it.each(['1', '01', '1garbage', '2', '54', 'en_1', 'missing'])(
    'does not resolve an absent ID or numeric prefix %s as another lesson',
    async (id) => {
      expect(await service.findOne(id)).toBeNull();
      expect(findOne).toHaveBeenCalledTimes(1);
      expect(model.find).not.toHaveBeenCalled();
    },
  );

  const clients = [
    [
      'Flutter',
      'lingua_ai/lib/data/dummy_data.dart',
      /Lesson\(id: '([^']+)', targetLanguage: '([^']+)'/g,
    ],
    [
      'web',
      'lingua_ai_web/src/data/fallbackLessons.ts',
      /id: '([^']+)',\s*targetLanguage: '([^']+)'/g,
    ],
  ] as const;

  describe.each(clients)(
    '%s fallback IDs against the actual seed export',
    (_client, file, pattern) => {
      const source = readFileSync(resolve(__dirname, '../../..', file), 'utf8');
      const lessons = [...source.matchAll(pattern)].map((match) => ({
        id: match[1],
        language: match[2],
      }));

      it.each(['en', 'de', 'es', 'fr', 'ar'])(
        '%s fallback IDs exist and belong to that language',
        (language) => {
          const fallback = lessons.filter(
            (lesson) => lesson.language === language,
          );
          expect(fallback).toHaveLength(6);
          expect(new Set(fallback.map((lesson) => lesson.id)).size).toBe(
            fallback.length,
          );
          for (const lesson of fallback) {
            expect(
              allLessons.find((seed) => seed.id === lesson.id)?.targetLanguage,
            ).toBe(language);
          }
        },
      );
    },
  );
});
