const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { JSDOM } = require('jsdom');
const ts = require('typescript');

const { window } = new JSDOM('<main id="test"></main>', { pretendToBeVisual: true });
global.window = window;
global.document = window.document;
global.HTMLElement = window.HTMLElement;
global.requestAnimationFrame = window.requestAnimationFrame.bind(window);
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act, createElement: el } = React;
const plain = tag => ({ asChild, variant, animate, initial, transition, onCloseAutoFocus, ...props }) => el(tag, props);
const mock = {
  'motion/react': { motion: new Proxy({}, { get: (_, tag) => plain(tag) }) },
  'react-router-dom': { Link: plain('a') },
  '../../design/motion': { useLuganiMotion: () => true, luganiMotion: {}, settled: {} },
  '../../utils/soundService': { playFeedback() {}, stopFeedback() {} },
  '../../utils/targetLanguage': { targetLanguageCode: () => 'en', targetLanguageTtsLocale: () => 'en-US' },
  '../common/LuganiIcon': { LuganiIcon: () => null },
  '../ui/button': { Button: ({ type = 'button', ...props }) => el(plain('button'), { ...props, type }) },
  '../ui/input': { Input: plain('input') },
  '../ui/skeleton': { Skeleton: plain('div') },
  '../ui/dialog': {
    Dialog: ({ children }) => children,
    DialogContent: ({ open, presentation, ...props }) => open ? el(plain('section'), props) : null,
    DialogTitle: plain('h2'), DialogDescription: plain('p'),
  },
  '../ReportAction': { ReportAction: () => null },
  '../../pages/FlashcardsPage': {
    FlashcardsPage: props => el('button', { onClick: () => props.onEditorDone({
      word: props.suggestion.flashcardPhrase, translation: 'kahve', pending: false,
    }) }, `Save ${props.suggestion.flashcardPhrase}`),
  },
};
const modules = new Map();
function load(name) {
  if (modules.has(name)) return modules.get(name);
  const file = resolve(__dirname, '../src/components/chat', name + '.tsx');
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const compiled = { exports: {} };
  new Function('exports', 'require', source)(compiled.exports, name => {
    if (name.endsWith('.css')) return {};
    if (name === './TutorText') return load('TutorText');
    return mock[name] ?? require(name);
  });
  modules.set(name, compiled.exports);
  return compiled.exports;
}

const { TutorWorkspace } = load('TutorWorkspace');
const { ChatText } = load('TutorText');
const noop = () => {};
const t = key => key;

function mount(props = {}) {
  const host = document.getElementById('test');
  const root = createRoot(host);
  act(() => root.render(el(TutorWorkspace, {
    t, language: 'en', target: 'English', owner: 'test', signedIn: true,
    captureSession: () => () => true, messages: [], input: '', onSend: noop, onInput: noop,
    ...props,
  })));
  const click = label => {
    const button = [...host.querySelectorAll('button')].find(e => e.textContent.trim() === label || e.getAttribute('aria-label') === label);
    assert.ok(button, label);
    act(() => button.click());
  };
  return { host, click, unmount: () => act(() => root.unmount()) };
}

test('roleplay prepares editable text without dispatching it', () => {
  const drafts = [], sends = [];
  const h = mount({ onInput: value => drafts.push(value), onSend: message => sends.push(message) });
  try {
    h.click('Order a coffee');
    assert.match(drafts[0], /ordering a coffee in English/);
    assert.deepEqual(sends, []);
  } finally { h.unmount(); }
});

test('IME and Shift+Enter do not send, but an ordinary Enter sends once', () => {
  const sends = [];
  const h = mount({ input: 'Some practice', onSend: text => sends.push(text) });
  try {
    const input = h.host.querySelector('textarea');
    const enter = details => act(() => input.dispatchEvent(new window.KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, ...details,
    })));
    enter({ shiftKey: true });
    enter({ isComposing: true });
    enter({ repeat: true });
    assert.deepEqual(sends, []);
    enter({});
    assert.deepEqual(sends, ['Some practice']);
  } finally { h.unmount(); }
});

test('a contextual correction and selected word stay local until the user confirms an action', () => {
  const h = mount({ messages: [
    { _id: 'one', role: 'user', message: 'I go yesterday.', correction: 'I went yesterday.' },
    { _id: 'two', role: 'assistant', message: 'Order a coffee, please.' },
  ] });
  try {
    assert.equal(h.host.querySelector('ins'), null);
    h.click('Suggested correction');
    assert.equal(h.host.querySelector('del').textContent, 'go');
    assert.equal(h.host.querySelector('ins').textContent, 'went');
    const reply = h.host.querySelector('[data-tutor-text="two"] p');
    const textNode = reply.firstChild;
    const start = reply.textContent.indexOf('coffee');
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + 6);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    act(() => document.dispatchEvent(new window.Event('selectionchange')));
    act(() => [...h.host.querySelectorAll('[data-tutor-index="1"] button')]
      .find(button => button.textContent === 'Word tools').click());
    assert.equal(h.host.querySelector('input[aria-label="Word or phrase"]').value, 'coffee');
    h.click('Add to vocabulary');
    h.click('Save coffee');
    h.click('Learning notes');
    assert.match(h.host.querySelector('.tutor-saved').textContent, /coffeekahve/);
  } finally { h.unmount(); }
});

test('provider formatting creates only local inert elements and displays unsafe markup as text', () => {
  const html = require('react-dom/server').renderToStaticMarkup(el(ChatText, {
    formatted: true, value: '**Hello** أهلًا\n\n- First\n- Second\n\n<a href="javascript:invalid">literal</a>\n![placeholder](https://example.invalid/image.png)',
  }));
  assert.match(html, /<strong>Hello<\/strong>/);
  assert.match(html, /<li dir="auto">First<\/li>/);
  assert.match(html, /&lt;a href=/);
  assert.match(html, /أهلًا/);
  assert.doesNotMatch(html, /<img|<a\s/u);
});
