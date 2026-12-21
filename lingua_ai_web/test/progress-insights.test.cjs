const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const Module = require('node:module');
const ts = require('typescript');

// Same-realm loader so Date values created here are real Dates in the module.
function load(path, mocks = {}) {
  const source = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = new Module(path, null);
  module.filename = path;
  module.paths = Module._nodeModulePaths(join(path, '..'));
  const realRequire = module.require.bind(module);
  module.require = id => (id in mocks ? mocks[id] : realRequire(id));
  module._compile(source, path);
  return module.exports;
}

const insightsPath = join(__dirname, '../src/utils/progressInsights.ts');
const insights = load(insightsPath);
const art = load(join(__dirname, '../src/components/progress/badgeArt.ts'));
const local = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).toISOString();

function withTimeZone(zone, run) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  try { return run(); } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
}

test('WP08: lesson and review activity is counted once per local day and never from the future', () => {
  const now = new Date(2026, 11, 21, 15, 0);
  const index = insights.buildActivityIndex({
    a: local(2026, 12, 21, 9), b: local(2026, 12, 21, 10), c: local(2026, 12, 19),
    future: local(2026, 12, 22), bad: 'not-a-date',
  }, [
    { _id: 'card-1', history: [{ date: local(2026, 12, 21, 8) }, { date: local(2026, 12, 21, 8) }, { date: local(2026, 12, 20) }] },
    { _id: 'card-2', history: [{ date: local(2026, 12, 21, 8) }, { date: null }, { score: 4 }] },
    { _id: 'card-3', history: null },
  ], now);
  assert.equal(index.lessons.get('2026-12-21'), 2);
  assert.equal(index.lessons.get('2026-12-19'), 1);
  assert.equal(index.lessons.has('2026-12-22'), false, 'future completion is not activity');
  assert.equal(insights.totalFor(index, 'lessons'), 3);
  // A replayed review (same card, same instant) counts once; another card counts separately.
  assert.equal(index.reviews.get('2026-12-21'), 2);
  assert.equal(insights.totalFor(index, 'reviews'), 3);
});

test('WP08: missing sources stay unknown instead of becoming zero', () => {
  const index = insights.buildActivityIndex(undefined, null);
  assert.equal(index.lessons, null);
  assert.equal(index.reviews, null);
  assert.equal(insights.totalFor(index, 'lessons'), null);
  assert.equal(insights.learningDays(index), null);
  assert.equal(insights.weekConsistency(index), null);
  const empty = insights.buildActivityIndex({}, []);
  assert.equal(insights.totalFor(empty, 'lessons'), 0);
  assert.equal(insights.learningDays(empty), 0);
  const cells = insights.heatmapWeeks(index, 13, new Date(2026, 11, 21)).flat();
  assert.ok(cells.every(cell => cell.lessons === null && cell.reviews === null), 'unknown days are not shown as zero activity');
});

test('WP08: ranges end today, include the current day and bucket months by local calendar', () => {
  const now = new Date(2026, 11, 21, 18);
  const map = new Map([['2026-12-21', 2], ['2026-12-15', 1], ['2026-11-30', 4], ['2026-01-02', 3], ['2025-12-31', 9]]);
  const week = insights.activitySeries(map, '7d', now);
  assert.equal(week.length, 7);
  assert.equal(week.at(-1).key, '2026-12-21');
  assert.equal(week.at(-1).today, true);
  assert.equal(week.at(-1).value, 2);
  assert.equal(week[0].key, '2026-12-15');
  assert.deepEqual(insights.activitySeries(map, '30d', now).map(b => b.value).reduce((a, b) => a + b), 7);
  assert.equal(insights.activitySeries(map, '90d', now).length, 90);
  const months = insights.activitySeries(map, '12m', now);
  assert.equal(months.length, 12);
  assert.equal(months.at(-1).key, '2026-12');
  assert.equal(months.at(-2).value, 4);
  assert.equal(months[0].key, '2026-01');
  assert.equal(months[0].value, 3, 'December 2025 falls outside the 12-month window');
});

test('WP08: local day boundaries, daylight-saving changes and leap days produce one bucket per calendar day', () => {
  withTimeZone('America/New_York', () => {
    const lateNight = new Date(2026, 2, 7, 23, 30).toISOString();
    const afterMidnight = new Date(2026, 2, 8, 0, 10).toISOString();
    const index = insights.buildActivityIndex({ a: lateNight, b: afterMidnight }, null, new Date(2026, 2, 9, 12));
    assert.equal(index.lessons.get('2026-03-07'), 1);
    assert.equal(index.lessons.get('2026-03-08'), 1);
    for (const now of [new Date(2026, 2, 9, 0, 30), new Date(2026, 10, 2, 0, 30)]) {
      const keys = insights.activitySeries(new Map(), '30d', now).map(bucket => bucket.key);
      assert.equal(new Set(keys).size, 30, 'no duplicated or skipped DST day');
      const cells = insights.heatmapWeeks(index, 53, now).flat();
      assert.equal(new Set(cells.map(cell => cell.key)).size, 53 * 7);
      for (let n = 0; n < cells.length; n++) assert.equal(cells[n].date.getDay(), (n + 1) % 7, 'Monday-first columns');
    }
  });
  const leap = insights.activitySeries(new Map([['2028-02-29', 1]]), '7d', new Date(2028, 2, 2, 9));
  assert.deepEqual(leap.map(bucket => bucket.key).slice(-3), ['2028-02-29', '2028-03-01', '2028-03-02']);
  assert.equal(leap.find(bucket => bucket.key === '2028-02-29').value, 1);
});

test('WP08: heatmap flags future cells and grades intensity without colour-only meaning', () => {
  const now = new Date(2026, 11, 23, 10); // Wednesday
  const index = insights.buildActivityIndex({ a: local(2026, 12, 23, 9) }, [{ _id: 'x', history: [1, 2, 3].map(h => ({ date: local(2026, 12, 22, h) })) }], now);
  const cells = insights.heatmapWeeks(index, 2, now).flat();
  const today = cells.find(cell => cell.today);
  assert.equal(today.key, '2026-12-23');
  assert.equal(today.lessons, 1);
  assert.ok(cells.filter(cell => cell.future).every(cell => cell.level === 0 && cell.key > '2026-12-23'));
  assert.equal(cells.find(cell => cell.key === '2026-12-22').level, 2);
  assert.deepEqual([0, 1, 2, 3, 4, 6, 7, 40].map(insights.heatLevel), [0, 1, 2, 2, 3, 3, 4, 4]);
});

test('WP08: weekly consistency and personal records come only from dated lesson records', () => {
  const now = new Date(2026, 11, 21, 12);
  const index = insights.buildActivityIndex({ a: local(2026, 12, 21), b: local(2026, 12, 19), c: local(2026, 12, 19, 13), d: local(2026, 12, 1) }, null, now);
  const week = insights.weekConsistency(index, now);
  assert.equal(week.length, 7);
  assert.deepEqual(week.map(day => day.done), [false, false, false, false, true, false, true]);
  assert.equal(insights.learningDays(index), 3);
  const records = insights.personalRecords(index);
  assert.deepEqual(records.bestLessonDay, { key: '2026-12-19', count: 2 });
  assert.equal(records.bestReviewDay, null);
});

test('WP08: derived milestones are deterministic, unknown without data and never award anything', () => {
  const statuses = insights.evaluateMilestones({ lessons: 10, xp: 199, learningDays: null, savedWords: 0,
    wordReviews: 50, unitsPassed: 0, coursesPassed: 0 });
  const by = Object.fromEntries(statuses.map(status => [status.id, status]));
  assert.equal(by.first_steps.state, 'earned');
  assert.equal(by.bookworm.state, 'earned');
  assert.equal(by.knowledge_builder.state, 'locked');
  assert.equal(by.knowledge_builder.current, 10);
  assert.equal(by.goal_achiever.state, 'locked');
  assert.equal(by.consistent_learner.state, 'unknown');
  assert.equal(by.consistent_learner.current, null);
  assert.equal(by.memory_keeper.state, 'earned');
  assert.equal(by.word_collector.state, 'locked');
  for (const status of statuses) assert.deepEqual(Object.keys(status).sort(),
    ['action', 'art', 'current', 'id', 'metric', 'state', 'target'], 'no reward, timestamp or unlock record fields');
  assert.equal(insights.evaluateMilestones({ lessons: -1 }).find(s => s.id === 'first_steps').state, 'unknown');
});

test('WP08: celebrations need complete data and only fire for milestones new since the last visit', () => {
  const complete = { lessons: 1, xp: 0, learningDays: 1, savedWords: 0, wordReviews: 0, unitsPassed: 0, coursesPassed: 0 };
  const first = insights.evaluateMilestones(complete);
  assert.deepEqual(insights.newlyEarned(first, null), { celebrate: [], baseline: ['first_steps'] }, 'first visit only records a baseline');
  assert.deepEqual(insights.newlyEarned(first, ['first_steps']).celebrate, []);
  const later = insights.evaluateMilestones({ ...complete, savedWords: 12 });
  assert.deepEqual(insights.newlyEarned(later, ['first_steps']), { celebrate: ['word_collector'], baseline: ['first_steps', 'word_collector'] });
  const partial = insights.evaluateMilestones({ ...complete, savedWords: null });
  assert.deepEqual(insights.newlyEarned(partial, ['first_steps']), { celebrate: [], baseline: null }, 'incomplete sync never announces');
  // A milestone that becomes false again (e.g. deleted words) is not re-announced later.
  const dropped = insights.evaluateMilestones({ ...complete, savedWords: 3 });
  const kept = insights.newlyEarned(dropped, ['first_steps', 'word_collector']);
  assert.deepEqual(kept.baseline, ['first_steps', 'word_collector']);
});

test('WP08: chart scales start at zero with integer ticks', () => {
  for (const max of [0, 1, 4, 5, 7, 23, 99, 101, 940]) {
    const { top, step } = insights.niceScale(max);
    assert.ok(top >= max && top >= 4);
    assert.ok(Number.isInteger(step) && step >= 1);
    assert.equal(top % step, 0);
  }
  assert.deepEqual(insights.niceScale(7), { top: 8, step: 2 });
});

test('WP08: flat-vector badge artwork is self-contained and covers every milestone', () => {
  for (const milestone of insights.MILESTONES) assert.ok(art.BADGE_ART[milestone.art], milestone.art);
  const roles = new Set(['ring', 'bg', 'main', 'deep', 'light', 'paper']);
  for (const [name, badge] of Object.entries(art.BADGE_ART)) {
    assert.ok(art.BADGE_PALETTES.light[badge.family] && art.BADGE_PALETTES.dark[badge.family], name);
    for (const shape of badge.shapes) {
      assert.ok(roles.has(shape.f));
      if (shape.t === 'p') {
        assert.match(shape.d, /^M[\d. MLQZ-]+Z$/, `${name}: absolute M/L/Q/Z only`);
        for (const value of shape.d.match(/-?\d+(\.\d+)?/g).map(Number)) assert.ok(value >= 0 && value <= 64, `${name} stays inside the viewBox`);
      }
    }
  }
  for (const theme of ['light', 'dark']) for (const palette of Object.values(art.BADGE_PALETTES[theme]))
    for (const value of Object.values(palette)) assert.match(value, /^#[0-9a-f]{6}$/);
});

test('WP08: React and Flutter share milestone definitions and badge geometry', () => {
  const dart = readFileSync(join(__dirname, '../../lingua_ai/lib/services/progress_insights.dart'), 'utf8');
  const dartMilestones = [...dart.matchAll(/MilestoneDefinition\('(\w+)', MilestoneMetric\.(\w+), (\d+), '(\w+)', '([^']+)'\)/g)]
    .map(([, id, metric, target, artName, action]) => ({ id, metric, target: Number(target), art: artName, action }));
  assert.deepEqual(dartMilestones, insights.MILESTONES.map(({ id, metric, target, art: a, action }) => ({ id, metric, target, art: a, action })));
  const dartArt = readFileSync(join(__dirname, '../../lingua_ai/lib/widgets/progress/badge_art.dart'), 'utf8');
  const webPaths = Object.values(art.BADGE_ART).flatMap(badge => badge.shapes.filter(s => s.t === 'p').map(s => s.d));
  for (const path of webPaths) assert.ok(dartArt.includes(`'${path}'`), `Flutter badge path missing: ${path.slice(0, 24)}`);
  for (const theme of ['light', 'dark']) for (const palette of Object.values(art.BADGE_PALETTES[theme]))
    for (const value of Object.values(palette)) assert.ok(dartArt.toLowerCase().includes(`0xff${value.slice(1)}`), value);
});

// ----- Component checks -------------------------------------------------------
const { JSDOM } = require('jsdom');
const { window } = new JSDOM('<div id="host"></div>', { pretendToBeVisual: true, url: 'https://progress.example.test' });
global.window = window;
global.document = window.document;
global.HTMLElement = window.HTMLElement;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act, createElement: el } = React;
const strip = ['asChild', 'variant', 'animate', 'initial', 'exit', 'layout', 'layoutId', 'transition', 'whileHover', 'whileTap', 'mode'];
const plain = tag => props => {
  const dom = { ...props };
  for (const key of strip) delete dom[key];
  return el(tag, dom);
};
const passthrough = ({ children }) => el(React.Fragment, null, children);
const dictionary = { pg_chart_summary: '{metric}, last {range}: {total} in total. Busiest: {best}.',
  pg_chart_summary_empty: '{metric}, last {range}: nothing recorded.' };
const common = {
  'motion/react': { motion: new Proxy({}, { get: (_, tag) => plain(tag) }), AnimatePresence: passthrough, LayoutGroup: passthrough },
  '../../design/motion': { useLuganiMotion: () => true, useMediaQuery: () => false, luganiMotion: {}, settled: {} },
  '../../context/LanguageContext': { useLanguage: () => ({ language: 'en', t: key => dictionary[key] ?? key }) },
  '../../context/ThemeContext': { useTheme: () => ({ isDark: false }) },
  '../../utils/soundService': { playFeedback() {} },
  '../../utils/progressInsights': insights,
  '../common/LuganiIcon': { LuganiIcon: () => null },
  '../ui/button': { Button: ({ type = 'button', ...props }) => el(plain('button'), { ...props, type }) },
  '../ui/progress': { Progress: props => el('progress', { value: props.value, max: props.max }) },
  '../ui/dialog': { Dialog: passthrough, DialogClose: passthrough, DialogTitle: 'h2', DialogDescription: 'p',
    DialogContent: ({ open, children }) => open ? el('section', { role: 'dialog' }, children) : null },
  'react-router-dom': { Link: ({ to, children, onClick }) => el('a', { href: to, onClick }, children) },
  './badgeArt': art,
};
const chart = load(join(__dirname, '../src/components/progress/ActivityChart.tsx'), common);
const achievements = load(join(__dirname, '../src/components/progress/ProgressAchievements.tsx'), common);

async function render(node) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { host, unmount: () => act(async () => root.unmount()) };
}

test('WP08: the activity chart has an accessible summary, data table and honest unavailable state', async () => {
  const today = insights.dayKey(new Date());
  const index = { lessons: new Map([[today, 3]]), reviews: null };
  const view = await render(el(chart.ActivityChart, { index }));
  const region = view.host.querySelector('[aria-roledescription="chart"]');
  assert.match(region.getAttribute('aria-label'), /pg_metric_lessons, last pg_range_30d: 3 in total/);
  assert.equal(view.host.querySelectorAll('table tr').length, 1, 'only recorded days are listed');
  assert.ok(view.host.textContent.includes('pg_reviews_unavailable'), 'missing review history is explained');
  const rangeButton = () => [...view.host.querySelectorAll('button')].find(button => button.textContent === 'pg_range_12m');
  await act(async () => rangeButton().click());
  assert.equal(rangeButton().getAttribute('aria-pressed'), 'true');
  await act(async () => region.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true })));
  assert.match(view.host.querySelector('[aria-live="polite"]').textContent, /3 pg_unit_lessons/);
  await view.unmount();
  const none = await render(el(chart.ActivityChart, { index: { lessons: null, reviews: null } }));
  assert.ok(none.host.textContent.includes('pg_lessons_unavailable'));
  assert.equal(none.host.querySelector('svg'), null, 'no empty chart is drawn as if activity were zero');
  await none.unmount();
});

test('WP08: milestones show earned, locked and unknown states with text and open details', async () => {
  const statuses = insights.evaluateMilestones({ lessons: 3, xp: 40, learningDays: null, savedWords: 12,
    wordReviews: 0, unitsPassed: 0, coursesPassed: 0 });
  const view = await render(el(achievements.MilestoneCollection, { statuses }));
  const tiles = [...view.host.querySelectorAll('.lugani-milestone')];
  assert.equal(tiles.length, insights.MILESTONES.length);
  const label = id => tiles.find(tile => tile.getAttribute('aria-label').startsWith(`pg_ms_${id}.`)).getAttribute('aria-label');
  assert.match(label('first_steps'), /pg_earned/);
  assert.match(label('bookworm'), /pg_locked/);
  assert.match(label('consistent_learner'), /pg_unknown/);
  assert.ok(view.host.querySelector('[data-state="locked"] progress'), 'locked progress is real and visible');
  const earnedFilter = [...view.host.querySelectorAll('button')].find(button => button.textContent === 'pg_filter_earned');
  await act(async () => earnedFilter.click());
  assert.equal(view.host.querySelectorAll('.lugani-milestone').length, 2);
  await act(async () => view.host.querySelector('.lugani-milestone').click());
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.ok(dialog.textContent.includes('pg_how_to_earn'));
  assert.ok(dialog.querySelector('svg circle'), 'detail shows the vector badge');
  await view.unmount();
});
