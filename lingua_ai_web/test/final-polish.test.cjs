// WP12 final visual polish regressions: copy completeness, pluralization,
// shared initials, and layout rules that previously caused visible defects.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync, statSync } = require('node:fs');
const { join, resolve } = require('node:path');
const ts = require('typescript');

const src = resolve(__dirname, '../src');
const read = (file) => readFileSync(join(src, file), 'utf8');
const languageSource = read('context/LanguageContext.tsx');

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'new_components') sourceFiles(path, out);
    } else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function dictionaries() {
  const en = languageSource.indexOf('en: {');
  const tr = languageSource.indexOf('tr: {');
  assert.ok(en >= 0 && tr > en, 'both interface dictionaries are present');
  return { en: languageSource.slice(en, tr), tr: languageSource.slice(tr) };
}
const defines = (dict, key) => new RegExp(`\\b${key}\\s*:`).test(dict);

test('every literal t("key") used by production UI exists in English and Turkish', () => {
  const { en, tr } = dictionaries();
  const used = new Set();
  for (const file of sourceFiles(src)) {
    for (const match of readFileSync(file, 'utf8').matchAll(/\bt\("([a-z][a-z0-9_]+)"\)/g)) used.add(match[1]);
  }
  assert.ok(used.size > 200, 'scan found the production keys');
  const missing = [...used].filter((key) => !defines(en, key) || !defines(tr, key));
  assert.deepEqual(missing, [], 'raw keys such as no_cards_due must never reach the screen');
});

test('count labels have singular forms in both languages', () => {
  const { en, tr } = dictionaries();
  for (const key of ['day_short', 'pg_unit_lesson', 'pg_unit_review']) {
    assert.ok(defines(en, key) && defines(tr, key), key);
  }
  assert.match(en, /day_short: ["']day["']/);
  assert.match(read('components/layout/AppLayout.tsx'), /progress\.streak === 1 \? "day_short" : "days_short"/);
  const chart = read('components/progress/ActivityChart.tsx');
  assert.match(chart, /count === 1 \? "pg_unit_lesson" : "pg_unit_lessons"/);
  assert.match(chart, /unitFor\(bucket\.value\)/);
  assert.match(read('components/flashcards/FlashcardStudy.tsx'), /results\.length === 1 \? copy\.reviewedOne : copy\.reviewed/);
});

test('sign-out wording matches the confirmation dialog', () => {
  const { en } = dictionaries();
  assert.match(en, /logout: 'Sign out'/);
  assert.doesNotMatch(languageSource, /'Logout'/);
});

test('community avatars use the same first-and-last initials as the profile', () => {
  const load = (file) => {
    const out = ts.transpileModule(read(file).replace('import.meta.env.VITE_API_URL', 'undefined'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    new Function('exports', 'require', out)(exports, (id) => {
      if (id === '../../utils/profileIdentity') return load('utils/profileIdentity.ts');
      if (id === '../../utils/targetLanguage') return { TARGET_LANGUAGE_NAMES: { en: 'English' } };
      return require(id);
    });
    return exports;
  };
  const { initials } = load('components/community/communityPresentation.ts');
  const { profileInitials } = load('utils/profileIdentity.ts');
  assert.equal(initials('Deniz Yılmaz'), 'DY');
  assert.equal(initials('Deniz Yılmaz'), profileInitials('Deniz Yılmaz'));
  assert.equal(initials('  '), '•');
});

test('layout rules for previously observed visual defects stay in place', () => {
  const welcome = read('lugani-welcome.css');
  assert.match(welcome, /\.language-grid \{ grid-auto-rows: 1fr; \}/, 'equal language card heights (Arabic autonym)');
  const personal = read('lugani-personal.css');
  assert.match(personal, /\.personal-settings-index \.personal-settings-link, \.personal-settings-back \{ display: flex;/);
  const vocab = read('lugani-vocabulary.css');
  assert.match(vocab, /\.vocab-notice\.vocab-success \{ position: fixed;/, 'save confirmation must not shift layout');
  const learning = read('lugani-learning.css');
  assert.match(learning, /\.lugani-home-lesson h2 \{[^}]*overflow-wrap: break-word;/, 'titles never split mid-word');
  assert.doesNotMatch(learning, /\.lugani-home-lesson h2 \{[^}]*overflow-wrap: anywhere/);
  const community = read('lugani-community.css');
  assert.match(community, /\.community-feed-tools \{ flex-wrap: wrap; \}/);
  const primitives = read('lugani-primitives.css');
  assert.match(primitives, /\.lugani-avatar-menu \[role="menuitem"\]:not\(a\) \{[^}]*min-block-size: var\(--l-control-min\)/);
  assert.match(read('components/community/FeedPost.tsx'), /<DropdownMenuItem data-destructive onSelect=\{onDelete\}>/);
});
