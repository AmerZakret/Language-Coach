const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { JSDOM } = require('jsdom');
const ts = require('typescript');

const { window } = new JSDOM('<!doctype html><div id="app"></div>', { pretendToBeVisual: true });
global.window = window;
global.document = window.document;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const element = React.createElement;

const plain = tag => ({ variant, initial, animate, onUpdate, onAnimationComplete, transition,
  onEscapeKeyDown, onInteractOutside, onOpenAutoFocus, onCloseAutoFocus, ...props }) => element(tag, props);
const imports = {
  react: React,
  'motion/react': { motion: { div: plain('div'), section: plain('section') } },
  '../../design/motion': { useLuganiMotion: () => true, luganiMotion: {}, settled: {} },
  '../../utils/soundService': { playFeedback() {} },
  '../common/LuganiIcon': { LuganiIcon: () => null },
  '../ui/button': { Button: plain('button') },
  '../ui/card': { Card: plain('section') },
  '../ui/input': { Input: plain('input') },
  '../ui/progress': { Progress: () => null },
  '../ui/skeleton': { Skeleton: plain('div') },
  '../ui/dialog': {
    Dialog: ({ children }) => children,
    DialogContent: ({ open, presentation, ...props }) => open ? element(plain('section'), props) : null,
    DialogTitle: plain('h2'),
    DialogDescription: plain('p'),
  },
};
const components = new Map();
function load(name) {
  if (components.has(name)) return components.get(name);
  const path = resolve(__dirname, '../src/components/flashcards', name + '.tsx');
  const source = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const compiled = { exports: {} };
  new Function('exports', 'require', source)(compiled.exports, name => {
    if (imports[name]) return imports[name];
    if (name.endsWith('.css')) return {};
    if (name === './FlashcardStudy') return load('FlashcardStudy');
    return require(name);
  });
  components.set(name, compiled.exports);
  return compiled.exports;
}

const { VocabularyWorkspace } = load('VocabularyWorkspace');
const noop = () => {};
const cards = [
  { _id: 'one', targetWord: 'notebook', turkishTranslation: 'defter', reviewCount: 0 },
  { _id: 'two', targetWord: 'rain check', turkishTranslation: 'ertelemek', reviewCount: 2 },
];
const empty = { targetWord: '', turkishTranslation: '', exampleSentence: '', note: '' };

function mount(overrides = {}) {
  const container = document.getElementById('app');
  const root = createRoot(container);
  const workspace = {
    t: key => key, language: 'en', target: 'en', loading: false, loadFailed: false, cards, due: new Set(['one']),
    starred: { two: true }, failedReviews: 0, pendingChanges: 0, form: empty, onDetail: noop,
    onClearError: noop, onStopSpeech: noop, onStart: noop, onSpeak: noop, onStar: noop,
    onCloseForm: noop, ...overrides,
  };
  const render = updates => act(() => root.render(element(VocabularyWorkspace, { ...workspace, ...updates })));
  render();
  return {
    container, render,
    button: label => [...container.querySelectorAll('button')].find(e => e.textContent.trim() === label),
    close: () => act(() => root.unmount()),
  };
}

test('library filters from saved review status and stars and opens the selected word', () => {
  let selected;
  const h = mount({ onDetail: id => { selected = id; } });
  try {
    act(() => h.button('Due for review').click());
    assert.equal(h.container.querySelectorAll('.vocab-word').length, 1);
    assert.match(h.container.querySelector('.vocab-word').textContent, /notebook/);
    act(() => h.button('Starred').click());
    assert.match(h.container.querySelector('.vocab-word').textContent, /rain check/);
    act(() => h.container.querySelector('.vocab-word').click());
    assert.equal(selected, 'two');
  } finally { h.close(); }
});

test('study hides the answer and ignores numeric shortcuts until keyboard reveal', () => {
  const scores = [], spoken = [];
  const session = {
    cards, card: cards[0], index: 0, rated: new Set(), results: [], flipped: false,
    onFlip: () => h.render({ study: { ...session, flipped: true } }),
    onScore: score => scores.push(score),
  };
  const h = mount({ study: session, onSpeak: (text, translation) => spoken.push([text, translation]) });
  const study = () => h.container.querySelector('.vocab-study-dialog');
  const press = (key, code) => act(() => study().dispatchEvent(new window.KeyboardEvent('keydown', { key, code, bubbles: true })));
  try {
    assert.doesNotMatch(study().textContent, /defter/);
    assert.equal(study().querySelectorAll('[data-rating]').length, 0);
    act(() => study().querySelector('[aria-label=listen]').click());
    assert.deepEqual(spoken, [['notebook', false]]);
    assert.doesNotMatch(study().textContent, /defter/);
    press('4', 'Digit4');
    assert.deepEqual(scores, []);
    press(' ', 'Space');
    assert.match(study().textContent, /defter/);
    assert.equal(study().querySelectorAll('[data-rating]').length, 6);
    press('4', 'Digit4');
    assert.deepEqual(scores, [4]);
  } finally { h.close(); }
});

test('closing a changed form requires explicit discard confirmation', () => {
  let closed = 0;
  const h = mount({ modal: 'add', dirty: true, onCloseForm: () => { closed++; } });
  try {
    act(() => h.button('cancel').click());
    assert.equal(closed, 0);
    assert.match(h.container.textContent, /Discard changes?/);
    act(() => h.button('Keep editing').click());
    assert.ok(h.container.querySelector('#vocab-targetWord'));
    act(() => h.button('cancel').click());
    act(() => h.button('Discard changes').click());
    assert.equal(closed, 1);
  } finally { h.close(); }
});
