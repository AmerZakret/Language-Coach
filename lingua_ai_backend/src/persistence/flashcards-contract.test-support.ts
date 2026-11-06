import { tryTargetLanguage } from '../common/target-language';
import type {
  FlashcardMutation,
  FlashcardMutationResult,
} from './flashcards.repositories';
export const CARD_OWNER = 'aaaaaaaaaaaaaaaaaaaaaaaa',
  CARD_OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
export const CARD_SEED = 'cccccccccccccccccccccccc',
  CARD_OTHER_SEED = 'dddddddddddddddddddddddd';
export const CARD_TIMELINE = '11111111-1111-4111-8111-111111111111';
export const CARD_NOW = new Date('2025-04-05T06:07:08.123Z');
export const unicodeCardInput = {
  targetWord: '\u{1F600}'.repeat(100),
  turkishTranslation: '\u{10400}'.repeat(200),
  targetLanguage: 'en',
  note: '\u{1F600}'.repeat(500),
};
export const syntheticContext = (
  word: string,
  translation: string,
  language: string,
) =>
  Promise.resolve({
    sentences: [`${word}: ${translation}`],
    mnemonic: 'Synthetic study hint',
    extra: { language },
  });
export function publicCard(value: FlashcardMutationResult): unknown {
  if (!('targetLanguage' in value)) return value;
  return {
    ...value,
    targetLanguage:
      tryTargetLanguage(value.targetLanguage) ?? value.targetLanguage,
  };
}
export interface FlashcardContractAdapter {
  mutate(
    owner: string,
    command: FlashcardMutation,
    key?: string,
  ): Promise<unknown>;
  all(owner: string, language?: string): Promise<unknown>;
  due(owner: string, language?: string): Promise<unknown>;
}
export async function flashcardContract(a: FlashcardContractAdapter) {
  const result: Record<string, unknown> = {};
  const input = {
    targetWord: 'new \\ word\0',
    turkishTranslation: 'translation',
    targetLanguage: 'English',
    note: 'original',
  };
  result.first = await a.mutate(
    CARD_OWNER,
    { type: 'create-flashcard', input },
    'create1',
  );
  result.retry = await a.mutate(
    CARD_OWNER,
    { type: 'create-flashcard', input },
    'create1',
  );
  result.sameWord = await a.mutate(
    CARD_OWNER,
    { type: 'create-flashcard', input: { ...input, note: 'newest' } },
    'create2',
  );
  result.oldCreateReplay = await a.mutate(
    CARD_OWNER,
    { type: 'create-flashcard', input },
    'create1',
  );
  result.edit1 = await a.mutate(
    CARD_OWNER,
    {
      type: 'update-flashcard',
      id: CARD_SEED,
      input: { note: 'edit1', targetLanguage: 'English' },
    },
    'edit1',
  );
  result.edit2 = await a.mutate(
    CARD_OWNER,
    { type: 'update-flashcard', id: CARD_SEED, input: { note: 'edit2' } },
    'edit2',
  );
  result.oldEditReplay = await a.mutate(
    CARD_OWNER,
    {
      type: 'update-flashcard',
      id: CARD_SEED,
      input: { note: 'edit1', targetLanguage: 'English' },
    },
    'edit1',
  );
  result.review = await a.mutate(
    CARD_OWNER,
    { type: 'review-flashcard', id: CARD_SEED, score: 4 },
    'review1',
  );
  result.reviewReplay = await a.mutate(
    CARD_OWNER,
    { type: 'review-flashcard', id: CARD_SEED, score: 4 },
    'review1',
  );
  result.review2 = await a.mutate(
    CARD_OWNER,
    { type: 'review-flashcard', id: CARD_SEED, score: 5 },
    'review2',
  );
  result.all = await a.all(CARD_OWNER, 'en');
  result.due = await a.due(CARD_OWNER, 'en');
  const failures: Record<string, () => Promise<unknown>> = {
    changedPayload: () =>
      a.mutate(
        CARD_OWNER,
        { type: 'review-flashcard', id: CARD_SEED, score: 5 },
        'review1',
      ),
    changedResource: () =>
      a.mutate(
        CARD_OWNER,
        { type: 'review-flashcard', id: CARD_OTHER_SEED, score: 4 },
        'review1',
      ),
    forbidden: () =>
      a.mutate(
        CARD_OWNER,
        { type: 'delete-flashcard', id: CARD_OTHER_SEED },
        'not-owner',
      ),
    missing: () =>
      a.mutate(
        CARD_OWNER,
        { type: 'update-flashcard', id: 'eeeeeeeeeeeeeeeeeeeeeeee', input: {} },
        'missing',
      ),
  };
  for (const [name, work] of Object.entries(failures)) {
    try {
      await work();
      throw Error('Expected rejection');
    } catch (error: unknown) {
      const value = error as { getStatus?: () => number; status?: number };
      const status = value.getStatus?.() ?? value.status;
      if (!status) throw error;
      result[name] = { status };
    }
  }
  result.remove = await a.mutate(
    CARD_OWNER,
    { type: 'delete-flashcard', id: CARD_SEED },
    'delete1',
  );
  result.removeReplay = await a.mutate(
    CARD_OWNER,
    { type: 'delete-flashcard', id: CARD_SEED },
    'delete1',
  );
  result.reviewTombstone = await a.mutate(
    CARD_OWNER,
    { type: 'review-flashcard', id: CARD_SEED, score: 4 },
    'review1',
  );
  result.editTombstone = await a.mutate(
    CARD_OWNER,
    { type: 'update-flashcard', id: CARD_SEED, input: { note: 'edit2' } },
    'edit2',
  );
  return result;
}
// Check generated IDs and retain their one-to-one binding across every response.
// Dates, null/omission, numbers, history order and versions are never normalized.
export function normalizeFlashcardContract(value: unknown) {
  const ids = new Map<string, string>();
  const fixed = new Set([CARD_OWNER, CARD_OTHER, CARD_SEED, CARD_OTHER_SEED]);
  return JSON.parse(
    JSON.stringify(value, (key, item: unknown) => {
      if (key === '_id' || key === 'resourceId') {
        if (typeof item !== 'string' || !/^[0-9a-f]{24}$/.test(item))
          throw Error('Invalid stable identifier');
        if (!fixed.has(item)) {
          if (!ids.has(item)) ids.set(item, 'generated-' + (ids.size + 1));
          return ids.get(item);
        }
      }
      // Source all-list order is unspecified. Due keys in this scenario are untied.
      if (key === 'all' && Array.isArray(item))
        return [...(item as { targetWord: string }[])].sort((a, b) =>
          a.targetWord.localeCompare(b.targetWord),
        );
      return item;
    }),
  ) as unknown;
}
