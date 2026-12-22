const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { JSDOM } = require('jsdom');
const ts = require('typescript');

const { window } = new JSDOM('<div id="host"></div>', { pretendToBeVisual: true, url: 'https://community.example.test' });
global.window = window;
global.document = window.document;
global.HTMLElement = window.HTMLElement;
global.requestAnimationFrame = window.requestAnimationFrame.bind(window);
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act, createElement: el } = React;
const passthrough = ({ children }) => children;
const plain = tag => props => {
  const dom = { ...props };
  for (const key of ['asChild', 'variant', 'animate', 'initial', 'layout', 'transition', 'onCloseAutoFocus', 'onSelect']) delete dom[key];
  return el(tag, dom);
};
const mock = {
  'motion/react': { motion: new Proxy({}, { get: (_, tag) => plain(tag) }) },
  '../../design/motion': { useLuganiMotion: () => true, luganiMotion: {}, settled: {} },
  '../../utils/soundService': { playFeedback() {}, stopFeedback() {} },
  '../../utils/targetLanguage': { TARGET_LANGUAGE_NAMES: { en: 'English' }, tryTargetLanguageCode: () => 'en', targetLanguageTtsLocale: () => 'en-US' },
  '../../api/betaApi': { reportContent: async () => ({ submitted: true }) },
  '../../pages/FlashcardsPage': {
    FlashcardsPage: ({ suggestion }) => el('output', null, JSON.stringify(suggestion)),
  },
  '../common/LuganiIcon': { LuganiIcon: () => null },
  '../ui/avatar': { Avatar: 'span' },
  '../ui/button': { Button: ({ type = 'button', ...props }) => el(plain('button'), { ...props, type }) },
  '../ui/input': { Input: plain('input') },
  '../ui/skeleton': { Skeleton: plain('div') },
  '../ui/dialog': {
    Dialog: passthrough, DialogContent: ({ open, ...props }) => open ? el(plain('section'), { ...props, role: 'dialog' }) : null,
    DialogTitle: 'h2', DialogDescription: 'p',
  },
  '../ui/dropdown-menu': {
    DropdownMenu: passthrough, DropdownMenuTrigger: passthrough, DropdownMenuContent: passthrough,
    DropdownMenuItem: ({ onSelect, children }) => el('button', { onClick: onSelect }, children),
  },
  '../CommunityImage': { CommunityImage: () => null },
};
const compiled = new Map();
function loadUtil(name) {
  const key = 'util:' + name;
  if (compiled.has(key)) return compiled.get(key);
  const source = ts.transpileModule(readFileSync(resolve(__dirname, '../src/utils', name + '.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', source)(exports, require);
  compiled.set(key, exports);
  return exports;
}
function load(name) {
  if (compiled.has(name)) return compiled.get(name);
  const file = resolve(__dirname, '../src/components/community', name + (name === 'communityPresentation' ? '.ts' : '.tsx'));
  const source = ts.transpileModule(readFileSync(file, 'utf8').replace('import.meta.env.VITE_API_URL', 'undefined'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', source)(exports, id => {
    if (id.endsWith('.css')) return {};
    if (['./CommunityComposer', './FeedPost', './communityPresentation'].includes(id)) return load(id.slice(2));
    if (id === '../../utils/profileIdentity') return loadUtil('profileIdentity');
    return mock[id] ?? require(id);
  });
  compiled.set(name, exports);
  return exports;
}
const { CommunityWorkspace } = load('CommunityWorkspace');
const noop = () => {};
const fixtureSession = 'synthetic-session';
const sample = (overrides = {}) => ({
  _id: 'p', userId: 'someone', userName: 'Public name', learningLanguage: 'English',
  text: 'A phrase for my vocabulary', likesCount: 0, likedByMe: false, createdAt: '2026-01-01', ...overrides,
});
function mount(props = {}) {
  const host = document.getElementById('host');
  const root = createRoot(host);
  function Controlled() {
    const [text, onText] = React.useState('');
    return el(CommunityWorkspace, {
      t: key => key, language: 'en', target: 'English', owner: 'registered_test',
      user: { id: 'me', name: 'Learner' }, token: fixtureSession, authorized: true, filter: 'All',
      posts: [], text, onText, onPostLanguage: noop, onNotice: noop, onImage: noop, postLanguage: 'English',
      captureSession: () => () => true, onCreate: async () => true, ...props,
    });
  }
  act(() => root.render(el(Controlled)));
  const click = label => {
    const button = [...host.querySelectorAll('button')].find(e => e.textContent.trim() === label || e.getAttribute('aria-label') === label);
    assert.ok(button, label);
    act(() => button.click());
  };
  return { host, click, unmount: () => act(() => root.unmount()) };
}

test('an educational prompt stays editable and requires explicit publication', () => {
  let sends = 0;
  const h = mount({ onCreate: async () => { sends++; return true; } });
  try {
    h.click('Try this prompt');
    assert.equal(h.host.querySelector('textarea').value, 'A place I love is…');
    assert.equal(sends, 0);
    h.click('cancel');
    assert.match(h.host.textContent, /Discard this draft/);
    h.click('Keep editing');
    assert.equal(h.host.querySelector('textarea').value, 'A place I love is…');
    h.click('cancel');
    h.click('Discard draft');
    assert.equal(h.host.querySelector('textarea'), null);
    assert.equal(sends, 0);
  } finally { h.unmount(); }
});

test('public post text is inert, can expand, and has independent direction', () => {
  const h = mount({ posts: [sample({ text: 'مرحبا <img src=x> ' + 'test '.repeat(120) })] });
  try {
    const post = h.host.querySelector('article');
    assert.equal(post.querySelector('p').dir, 'auto');
    assert.equal(post.querySelector('img'), null);
    assert.match(post.textContent, /<img src=x>/);
    assert.match(post.querySelector('p').textContent, /…$/);
    h.click('Read more');
    assert.doesNotMatch(post.querySelector('p').textContent, /…$/);
  } finally { h.unmount(); }
});

test('ownership gates post actions and deletion requires confirmation', async () => {
  const deleted = [];
  const h = mount({ posts: [sample({ userId: 'me' })], onDelete: async id => { deleted.push(id); return true; } });
  try {
    assert.doesNotMatch(h.host.querySelector('article').textContent, /report_content/);
    h.click('delete');
    assert.equal(deleted.length, 0);
    await act(async () => h.host.querySelector('[role=dialog] button:last-child').click());
    assert.deepEqual(deleted, ['p']);
  } finally { h.unmount(); }
});

test('only selected text and the current learning scope enter the vocabulary editor', () => {
  const h = mount({ posts: [sample()] });
  try {
    const range = document.createRange();
    const postText = h.host.querySelector('article p');
    range.setStart(postText.firstChild, 2);
    range.setEnd(postText.firstChild, 8);
    window.getSelection().addRange(range);
    act(() => postText.dispatchEvent(new window.Event('pointerup', { bubbles: true })));
    h.click('Use selection');
    const form = h.host.querySelector('[role=dialog] form');
    assert.equal(form.querySelector('input').value, 'phrase');
    act(() => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
    assert.deepEqual(JSON.parse(h.host.querySelector('output').textContent), {
      flashcardPhrase: 'phrase', targetLanguage: 'English', owner: 'registered_test',
    });
  } finally { window.getSelection().removeAllRanges(); h.unmount(); }
});
