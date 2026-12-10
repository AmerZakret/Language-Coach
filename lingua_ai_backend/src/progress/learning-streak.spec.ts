import { learningStreak } from './learning-streak';

const date = (value: string) => new Date(value);

test('first activity and duplicate same-day activity count one UTC day', () => {
  const now = date('2026-12-10T18:00:00Z');
  expect(learningStreak([], now)).toBe(0);
  expect(learningStreak([date('2026-12-10T17:00:00Z')], now)).toBe(1);
  expect(
    learningStreak(
      [
        date('2026-12-10T14:00:00Z'),
        date('2026-12-10T17:00:00Z'),
        date('2026-12-10T19:00:00Z'),
        undefined,
        date('invalid'),
      ],
      now,
    ),
  ).toBe(1);
});

test('the streak survives midnight, extends on activity, and expires after a missed UTC day', () => {
  const dates = [
    date('2026-12-08T12:00:00Z'),
    date('2026-12-09T23:59:59.999Z'),
    date('2026-12-10T00:02:00Z'),
  ];
  expect(learningStreak(dates, date('2026-12-10T00:00:00Z'))).toBe(2);
  expect(learningStreak(dates, date('2026-12-10T00:02:00Z'))).toBe(3);
  expect(learningStreak(dates, date('2026-12-11T12:00:00Z'))).toBe(3);
  expect(learningStreak(dates, date('2026-12-12T00:00:00Z'))).toBe(0);
});
