export const PROGRESS_OWNER = 'abcdefabcdefabcdefabcdef';
export const PROGRESS_OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
export const PROGRESS_TIMELINE = '11111111-1111-4111-8111-111111111111';
export const progressLessons = [
  { id: 'one', targetLanguage: 'English', xpReward: 50 },
  { id: 'german', targetLanguage: 'de', xpReward: 80 },
  { id: 'legacy', targetLanguage: 'en', xpReward: 20 },
  { id: "x' OR 1=1--\\\0", targetLanguage: 'en', xpReward: 1 },
];
export interface ProgressContractAdapter {
  complete(lesson: string, score: number, epoch: number): Promise<unknown>;
  reset(epoch: number, key: string): Promise<unknown>;
  recover(epoch: number, key: string): Promise<unknown>;
  snapshot(language?: string): Promise<unknown>;
  state(): Promise<unknown>;
}
export async function progressContract(adapter: ProgressContractAdapter) {
  const result: Record<string, unknown> = {};
  result.first = await adapter.complete('one', 73, 0);
  result.lower = await adapter.complete('one', 45, 0);
  result.higher = await adapter.complete('one', 95, 0);
  result.german = await adapter.complete('german', 40, 0);
  result.language = await adapter.snapshot(' English ');
  result.global = await adapter.snapshot();
  result.before = await adapter.state();
  result.reset = await adapter.reset(0, 'reset.0');
  result.recover = await adapter.recover(0, 'reset.0');
  result.replay = await adapter.reset(0, 'reset.0');
  result.after = await adapter.snapshot();
  for (const [key, work] of [
    ['stale', () => adapter.complete('one', 100, 0)],
    ['future', () => adapter.complete('one', 100, 2)],
    ['resetConflict', () => adapter.reset(1, 'reset.0')],
    ['staleReset', () => adapter.reset(0, 'different')],
    ['futureReset', () => adapter.reset(2, 'different')],
    ['missingReceipt', () => adapter.recover(0, 'missing')],
    ['missingLesson', () => adapter.complete('missing', 50, 1)],
  ] as const) {
    try {
      await work();
      throw new Error('Expected contract rejection');
    } catch (error: unknown) {
      const value = error as {
        code?: string;
        status?: number;
        getStatus?: () => number;
        getResponse?: () => unknown;
      };
      const response = value.getResponse?.() as { code?: string } | undefined;
      const status = value.getStatus?.() ?? value.status;
      if (!status) throw error;
      result[key] = {
        status,
        code: response?.code ?? value.code ?? 'LESSON_NOT_FOUND',
      };
    }
  }
  result.secondReset = await adapter.reset(1, 'reset.1');
  result.oldReplay = await adapter.reset(0, 'reset.0');
  result.final = await adapter.state();
  return result;
}
// Verify generated timestamps before removing their clock-dependent values.
// This does not normalize omissions/null, scores, counters, keys or API results.
export function normalizeProgressContract(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key: string, item: unknown) => {
      if (key === 'completedAt') {
        if (
          typeof item !== 'string' ||
          !/^\d{4}-\d\d-\d\dT.*\.\d{3}Z$/.test(item) ||
          !Number.isFinite(Date.parse(item))
        )
          throw Error('Invalid completion timestamp');
        return '<verified-generated-millisecond-timestamp>';
      }
      return item;
    }),
  ) as unknown;
}

// Mongo progress queries have no sort and may return index/natural order.
// Compare full members independently of order; report sequence parity PARTIAL.
// The exported oracle retains its observed sequence for review.
export function progressMembership(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key: string, item: unknown) =>
      key === 'completedLessons' && Array.isArray(item)
        ? [...(item as { lessonId: string }[])].sort((a, b) =>
            a.lessonId.localeCompare(b.lessonId),
          )
        : item,
    ),
  ) as unknown;
}
