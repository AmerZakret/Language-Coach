const assert = require('node:assert/strict');
const { test } = require('node:test');

function loadSystemModule(relative, requireFn) {
  const file = resolve(__dirname, `../src/components/system/${relative}`);
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText,
    { module, exports: module.exports, require: requireFn });
  return module.exports;
}
function systemRequire(name, fallback) {
  if (name === '../context/LanguageContext') return { useLanguage: () => ({ language: 'en' }) };
  if (name === './ui/button') return { Button: props => {
    // Design-only props never reach the DOM element.
    const attributes = { ...props }; delete attributes.variant; delete attributes.asChild;
    return require('react').createElement('button', attributes);
  } };
  if (name === './system/SystemNotice') return loadSystemModule('SystemNotice.tsx', require);
  if (name === './system/systemCopy') return loadSystemModule('systemCopy.ts', require);
  return fallback(name);
}
const { existsSync, readFileSync } = require('node:fs');
const { resolve, dirname } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { JSDOM } = require('jsdom');

// Real React and DOM reconciliation; only application contexts and transports
// are fixtures. Keep the existing VM/Web Locks suites for storage interleavings.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://app.example.invalid', pretendToBeVisual: true });
global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = React;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function fixture(offline = false) {
  const Network = React.createContext({ isOffline: offline });
  const user = { id: '507f1f77bcf86cd799439011' };
  const requests = [], availabilityRequests = [], assessments = [], errors = [], modules = new Map();
  const captureSession = () => () => true;
  let available = true;
  let userId = user.id;
  let evaluate = async () => { throw new Error('Unexpected provider work'); };
  let session = captureSession;
  let mic = null;
  const plain = tag => props => {
    const domProps = { ...props };
    for (const property of ['asChild', 'variant', 'whileTap', 'initial', 'animate', 'transition']) {
      delete domProps[property];
    }
    return React.createElement(tag, domProps);
  };
  const motion = new Proxy({}, { get: (cache, tag) => cache[tag] ??= plain(tag) });
  const fixtureSession = 'synthetic-session';
  let respond = async () => ({ data: [{ _id: 'card', targetWord: 'Hello world', turkishTranslation: 'Merhaba' }] });
  const mocks = {
    'motion/react': { motion },
    'react-router-dom': { useNavigate: () => () => {} },
    '../components/ui/button': { Button: plain('button') },
    '../components/ui/card': { Card: plain('section') },
    '../components/ui/dialog': {
      Dialog: ({ children }) => children,
      DialogClose: ({ children }) => children,
      DialogContent: ({ open, children }) => open ? React.createElement('section', { role: 'dialog' }, children) : null,
      DialogDescription: plain('p'),
      DialogTitle: plain('h2'),
    },
    '../context/AuthContext': { useAuth: () => ({ user: { id: userId }, token: fixtureSession }) },
    '../context/LanguageContext': { useLanguage: () => ({ t: key => key, language: 'en' }) },
    '../context/TargetLanguageContext': { useTargetLanguage: () => ({ targetLanguage: 'English' }) },
    '../context/NetworkContext': { useNetwork: () => React.useContext(Network) },
    '../utils/useSessionGuard': { useSessionGuard: () => session },
    '../api/apiClient': { __esModule: true, default: { get: async url => {
      if (url === '/pronunciation/availability') {
        availabilityRequests.push(url);
        return { data: { available } };
      }
      requests.push(url);
      return respond(url);
    } } },
    '../api/pronunciationApi': { assessPronunciation: async args => { assessments.push(args); return evaluate(args); } },
  };
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} }; modules.set(file, module);
    const source = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    vm.runInNewContext(source, { module, exports: module.exports, window: dom.window, document: dom.window.document,
      performance, setTimeout, clearTimeout, MediaRecorder: class {
        static isTypeSupported() { return true; }
        state = 'inactive';
        mimeType = 'audio/webm';
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({ data: new Blob(['isolated synthetic audio'], { type: this.mimeType }) });
          this.onstop?.();
        }
      },
      navigator: { mediaDevices: { getUserMedia: () => {
        assert.ok(mic, 'Microphone permission should only be requested after explicit action');
        return mic();
      } } },
      Blob, URL, AbortController, setInterval, clearInterval, console,
      require: name => {
        if (mocks[name]) return mocks[name];
        if (name.endsWith('.css')) return {};
        if (!name.startsWith('.')) return require(name);
        const base = resolve(dirname(file), name);
        return load(existsSync(base + '.tsx') ? base + '.tsx' : base + '.ts');
      },
    }, { filename: file });
    return module.exports;
  }
  const { PronunciationPracticePage } = load(resolve(__dirname, '../src/pages/PronunciationPracticePage.tsx'));
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container, { onUncaughtError: error => errors.push(error), onCaughtError: error => errors.push(error) });
  return { container, requests, availabilityRequests, assessments, errors,
    setAvailable: value => { available = value; },
    setMic: fn => { mic = fn; },
    setEvaluation: fn => { evaluate = fn; },
    switchSession: () => {
      userId = '507f1f77bcf86cd799439012';
      session = () => () => true;
    },
    chooseCard: async value => {
      await act(async () => {
        const select = container.querySelector('#studio-card');
        select.value = value;
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
      await act(async () => container.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
    },
    respond: fn => { respond = fn; },
    render: async value => { await act(async () => { root.render(React.createElement(Network.Provider,
      { value: { isOffline: value } }, React.createElement(PronunciationPracticePage))); }); },
    click: async text => { const button = [...container.querySelectorAll('button')].find(button => button.textContent === text || button.getAttribute('aria-label') === text);
      assert.ok(button, `Missing ${text} button`); await act(async () => button.click()); },
    close: async () => { await act(async () => root.unmount()); container.remove(); },
  };
}

test('9B real React: online -> offline -> online preserves hook order and practice state', async () => {
  const h = fixture(); const diagnostics = [];
  const originalError = console.error; console.error = (...args) => diagnostics.push(args.join(' '));
  try {
    await h.render(false); assert.equal(h.requests.length, 1);
    await h.click('studio_edit'); await h.chooseCard('card');
    assert.match(h.container.textContent, /studio_prompt/);
    await h.render(true);
    assert.match(h.container.textContent, /offline_only_title/);
        assert.equal(h.container.querySelector('.studio-mic').disabled, true);
    assert.equal(h.container.querySelector('.studio-prompt button').disabled, true);
    assert.equal(h.requests.length, 1); assert.equal(h.assessments.length, 0);
    await h.render(false);
    assert.equal(h.requests.length, 2);
    assert.match(h.container.querySelector('h2').textContent, /Hello world/);
    assert.deepEqual(h.errors, []);
    assert.deepEqual(diagnostics, [], 'no hook-order/runtime/act diagnostics');
  } finally { await h.close(); console.error = originalError; }
});

test('9B real React: initial offline render performs no network work; stale source response is ignored', async () => {
  const h = fixture(true), pending = deferred();
  try {
    await h.render(true); assert.equal(h.requests.length, 0); assert.equal(h.availabilityRequests.length, 0);
    h.respond(() => pending.promise);
    await h.render(false); assert.equal(h.requests.length, 1);
    await h.render(true);
    await act(async () => pending.resolve({ data: [{ _id: 'stale', targetWord: 'Stale', turkishTranslation: 'old' }] }));
    assert.equal(h.assessments.length, 0);
    h.respond(async () => ({ data: [] })); await h.render(false); await h.click('studio_edit');
    assert.match(h.container.textContent, /no_flashcards_available/);
    assert.doesNotMatch(h.container.textContent, /Stale/); assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('real React: unavailable speech service prevents microphone capture', async () => {
  const h = fixture();
  h.setAvailable(false);
  try {
    await h.render(false);
    await h.click('studio_edit');
    await h.chooseCard('card');
    const record = [...h.container.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'studio_record');
    assert.ok(record && record.disabled);
    assert.equal(h.availabilityRequests.length, 1);
    assert.deepEqual(h.assessments, []);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('real React studio waits for microphone permission and releases a cancelled permission request', async () => {
  const h = fixture(), permission = deferred();
  let stops = 0;
  const track = { stop() { stops++; }, addEventListener() {} };
  try {
    h.setMic(() => permission.promise);
    await h.render(false);
    await h.click('studio_record');
    assert.match(h.container.textContent, /studio_permission/);
    await h.click('studio_cancel');
    await act(async () => permission.resolve({ getTracks: () => [track] }));
    assert.equal(stops, 1);
    assert.match(h.container.textContent, /studio_ready/);
    assert.equal(h.assessments.length, 0);
    h.setMic(async () => { throw new dom.window.DOMException('Denied', 'NotAllowedError'); });
    await h.click('studio_record');
    assert.match(h.container.querySelector('[role=alert]').textContent, /mic_permission_denied/);
    assert.equal(h.container.querySelector('.studio-mic').disabled, false);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('real React studio rejects duplicate assessment, recovers on failure and ignores a previous owner response', async () => {
  const h = fixture(), failed = deferred(), stale = deferred();
  let live = true;
  const track = { stop() { live = false; }, addEventListener() {} };
  const result = { recognizedText: 'Hello there', targetText: 'Hello there', pronunciationScore: 100 };
  try {
    h.setMic(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
    h.setEvaluation(async () => { await failed.promise; throw new Error('Retry'); });
    await h.render(false);
    await h.click('studio_record');
    assert.match(h.container.textContent, /studio_recording/);
    await h.click('studio_stop');
    assert.equal(live, false);
    assert.match(h.container.textContent, /studio_recorded/);
    const send = [...h.container.querySelectorAll('button')].find(button => button.textContent === 'studio_analyze');
    await act(async () => { send.click(); send.click(); });
    assert.equal(h.assessments.length, 1);
    await act(async () => failed.resolve());
    assert.match(h.container.querySelector('[role=alert]').textContent, /studio_failed/);
    h.setEvaluation(() => stale.promise);
    await h.click('studio_analyze');
    h.switchSession();
    await h.render(false);
    await act(async () => stale.resolve(result));
    assert.equal(h.container.querySelector('.studio-results'), null);
    assert.equal(h.assessments.length, 2);
    assert.deepEqual(h.errors, []);
  } finally { await h.close(); }
});

test('9C real React: new release/update-required notice renders without clearing queues or needing a service worker', async () => {
  const { origin } = require('./helpers/browserContexts.cjs');
  const o = origin(), tab = o.tab();
  const store = tab.load('utils/releaseCompatibility.ts').releaseCompatibility;
  let starts = 0, stops = 0;
  // Network behavior is exercised by compatibility tests; this render fixture
  // attaches the real external store while controlling only polling lifecycle.
  store.start = () => { starts++; }; store.stop = () => { stops++; };
  const file = resolve(__dirname, '../src/components/ReleaseCompatibilityNotice.tsx');
  const module = { exports: {} };
  const output = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(output, { module, exports: module.exports, window: dom.window,
    require: name => name === '../utils/releaseCompatibility' ? { releaseCompatibility: store }
      : name === '../utils/clientProtocol' ? tab.load('utils/clientProtocol.ts') : systemRequire(name, require) });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const queueKey = 'linguaai_offline_queue_registered_fixture';
  o.values.set(queueKey, 'retained-owner-work');
  try {
    await act(async () => root.render(React.createElement(module.exports.ReleaseCompatibilityNotice)));
    assert.equal(container.textContent, ''); assert.equal(starts, 1);
    await act(async () => store.observeRelease({ protocolRevision: 2, buildId: 'ci-new' }));
    assert.match(container.textContent, /newer version of Lugani is available/);
    assert.equal(container.querySelector('button').textContent, 'Reload Lugani');
    await act(async () => store.reject());
    assert.match(container.textContent, /Changes are paused/);
    assert.equal(container.querySelector('[role="alert"]') !== null, true);
    assert.match(container.textContent, /saved work and account data are kept/);
    assert.equal(o.values.get(queueKey), 'retained-owner-work');
    assert.equal('serviceWorker' in dom.window.navigator, false);
  } finally { await act(async () => root.unmount()); container.remove(); tab.close(); }
  assert.equal(stops, 1);
});
