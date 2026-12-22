const { envelope: timelineEnvelope, id: timelineId } = require('./helpers/timelineFixture.cjs');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { locks } = require('./helpers/webLocks.cjs');
const A = '507f1f77bcf86cd799439011';
const B = '507f1f77bcf86cd799439012';
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const user = id => ({ id, name: id === A ? 'A' : 'B', email: `${id}@example.com`, targetLanguage: 'en', isGuest: false });
const progress = (xp = 20) => ({ dataTimelineId: timelineId, progressEpoch: 0, totalXp: xp, streak: 2, completedLessonIds: [], weeklyActivity: [] });
const card = id => ({ _id: `card-${id}`, userId: id, targetWord: id,
  turkishTranslation: 'translation', interval: 0, easinessFactor: 2.5,
  nextReviewDate: new Date().toISOString(), reviewCount: 0 });
const copy = value => JSON.parse(JSON.stringify(value));
const translate = text => text;

function harness(initial = {}) {
  const lockManager = locks();
  // Existing domain fixtures represent freshly acknowledged snapshots in the synthetic timeline.
  const values = new Map(Object.entries(initial).map(([key, raw]) => {
    if (/^(progress_(?:registered_|guest_|epoch_)|flashcards_(?:all|due)_[a-f0-9]{24}_|linguaai_lessons_)/.test(key)) {
      try { const value = JSON.parse(raw); if (!value?.dataTimelineId) return [key, timelineEnvelope(value)]; } catch { /* corrupt fixture remains corrupt */ }
    }
    return [key, raw];
  }));
  for (const prefix of ['registered', 'guest']) for (const id of [A,B]) { const key = `progress_epoch_${prefix}_${id}`; if (!values.has(key)) values.set(key, timelineEnvelope(0)); }
  const localStorage = { getItem: k => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k),
    get length() { return values.size; }, key: i => [...values.keys()][i] ?? null };
  let activeRunner;
  const modules = new Map();
  const calls = [];
  const timers = [];
  const h = { deferredState: [], snapshot: () => Object.fromEntries(values), localStorage, calls, timers, language: 'English', isOffline: true };
  const api = {
    fetchMe: async () => user(A), updateProfile: async () => user(A),
    login: async () => ({ user: user(A), access_token: `test-${A}` }),
    register: async () => ({ user: user(A), access_token: `test-${A}` }),
  };
  h.api = api;
  h.fetchGuest = async () => ({ ok: true, json: async () => ({ user: {
    ...user(A), email: 'guest-a@guest.lingua.local', isGuest: true }, access_token: `test-${A}` }) });
  h.fetchProgress = async (id, lang) => progress(lang === 'German' ? 30 : id === A ? 10 : 20);
  h.saveProgress = async () => {};
  h.resetProgress = async () => {};
  h.drain = async () => false;
  h.transport = async (method, url, data, config) => {
    if (method === 'get') {
      const id = data?.sessionSnapshot?.userId || h.auth().user.id;
      return { data: [card(id)] };
    }
    return { data: card(config?.sessionSnapshot?.userId || h.auth().user.id) };
  };
  const depsEqual = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    createContext: () => ({ Provider: 'provider' }), useContext: () => {},
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useState: initial => {
      const r = activeRunner, i = r.cursor++;
      if (!(i in r.slots)) r.slots[i] = typeof initial === 'function' ? initial() : initial;
      return [r.slots[i], value => {
        const apply = () => {
          const next = typeof value === 'function' ? value(r.slots[i]) : value;
          r.writes++;
          if (!Object.is(next, r.slots[i])) r.dirty = true;
          r.slots[i] = next;
        };
        if (h.deferChildState && r === h.child) h.deferredState.push(apply);
        else apply();
      }];
    },
    useRef: initial => {
      const r = activeRunner, i = r.cursor++;
      if (!(i in r.slots)) r.slots[i] = { current: initial };
      return r.slots[i];
    },
    useCallback: (fn, deps) => {
      const r = activeRunner, i = r.cursor++;
      if (!r.slots[i] || !depsEqual(r.slots[i].deps, deps)) r.slots[i] = { fn, deps };
      return r.slots[i].fn;
    },
    useLayoutEffect: (fn, deps) => react.useEffect(fn, deps),
    useEffectEvent: fn => fn,
    useEffect: (fn, deps) => {
      const r = activeRunner, i = r.cursor++;
      if (!r.slots[i] || !depsEqual(r.slots[i].deps, deps)) {
        const old = r.slots[i];
        r.pending.push(() => { old?.cleanup?.(); r.slots[i].cleanup = fn(); });
        r.slots[i] = { deps };
      }
    },
  };
  const jsx = (type, props) => ({ type, props });
  const sources = {
    practiceDrafts: 'utils/practiceDrafts.ts',
    timelineCache: 'utils/timelineCache.ts', protocol: 'utils/clientProtocol.ts', compatibility: 'utils/releaseCompatibility.ts', userKey: 'utils/userKey.ts', queueSession: 'utils/queueSession.ts', authStorage: 'utils/authSessionStorage.ts', coordination: 'utils/browserCoordination.ts', localGuestCards: 'utils/localGuestCards.ts',
    policy: 'utils/syncRetryPolicy.ts', guard: 'utils/useSessionGuard.ts', auth: 'context/AuthContext.tsx',
    storage: 'utils/progressStorage.ts', types: 'types/progress.ts',
    progress: 'context/ProgressContext.tsx', target: 'context/TargetLanguageContext.tsx',
    cards: 'pages/FlashcardsPage.tsx', queue: 'utils/offlineQueue.ts', authPage: 'components/auth/AuthPage.tsx', communityImage: 'components/CommunityImage.tsx', authValidation: 'components/auth/authValidation.ts', welcomeCopy: 'components/welcome/welcomeCopy.ts',
    dataSettings: 'components/profile/SettingsSafety.tsx', profileEdit: 'components/profile/EditProfile.tsx', profileCopy: 'components/profile/profileCopy.ts',
    writing: 'pages/WritingPracticePage.tsx', pronunciation: 'pages/PronunciationPracticePage.tsx', language: 'utils/targetLanguage.ts', mutation: 'utils/flashcardMutation.ts', communityCache: 'utils/communityFeedCache.ts', community: 'pages/CommunityPage.tsx', coach: 'pages/AiCoachPage.tsx' };
  const exposed = {
    cards: 'fetchCards, handleSaveCard, handleDeleteCard, handleStudyScore, handleNextCard, handleOpenAdd, handleOpenEdit, setFormData, allCards, dueCards, loading, error, successMsg, modal, studyResults, startStudy, studyFinished, currentStudyIndex',
    authPage: 'handleSubmit, setEmail, setPassword, loading, error',
    profileEdit: 'save, setValue',
    dataSettings: 'open, setOpen',
    writing: 'handleSubmit, setTopic, setText, feedback, error, loading',
    pronunciation: 'submit, setTake, setPhrase, result, error',
    community: 'startEditing, setEditingText, handleUpdatePost, handleCreatePost, handleToggleLike, handleDeletePost, setSelectedLanguage, setNewPostText, setNewPostImage, fetchFeed, posts, loading, error, newPostText, isPosting',
    coach: 'messages, historyLoading, handleSend, handleClearChat, isTyping, input, updateInput',
  };
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const module = { exports: {} };
    modules.set(name, module);
    let source = readFileSync(join(__dirname, '../src', sources[name]), 'utf8')
      .replaceAll('import.meta.env.VITE_API_URL', 'undefined');
    // Expose closed-over handlers/state at the existing render return, without
    // replacing their implementation or adding production test exports.
    if (name === 'writing' || name === 'coach' || name === 'pronunciation') {
      const position = source.lastIndexOf('\n  return (');
      source = source.slice(0, position) + `\n  globalThis.__capture({${exposed[name]}});` + source.slice(position);
    } else if (name === 'dataSettings' || name === 'profileEdit') {
      const position = source.lastIndexOf('\n  return <');
      source = source.slice(0, position) + `\n  globalThis.__capture({${exposed[name]}});` + source.slice(position);
    } else if (exposed[name]) source = source.replace(/\n  return \(\r?\n/, `\n  globalThis.__capture({${exposed[name]}});\n  return (\n`);
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true, target: ts.ScriptTarget.ES2020,
    } }).outputText;
    vm.runInNewContext(compiled, {
      module, exports: module.exports, URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} }, crypto: require('node:crypto').webcrypto, localStorage, AbortController, FormData, alert: message => h.calls.push(['alert', message]), __capture: value => { activeRunner.exposed = value; },
      fetch: (...args) => h.fetchGuest(...args), console: { log() {}, error() {} },
      setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
      setInterval: () => 1, clearInterval() {},
      navigator: { locks: lockManager },
      document: { addEventListener() {}, removeEventListener() {} }, window: { confirm: () => true, addEventListener() {}, removeEventListener() {} },
      require: path => {
        if (path.endsWith('/dataTimeline')) return require('./helpers/timelineFixture.cjs').isolatedTimeline;
        if (path.endsWith('/timelineCache')) return load('timelineCache');
        if (path.endsWith('/usePracticeAvailability')) return {
          usePracticeAvailability: () => ({ availability: { available: true }, refresh() {} }),
        };
        if (path.endsWith('/intentRecovery')) return { recoverOnlineIntents: async () => {} };
        if (path.endsWith('/onlineIntents')) return { subscribeIntentAcknowledgements: () => () => {} };
        if (path.endsWith('/clientProtocol')) return load('protocol');
        if (path.endsWith('/releaseCompatibility')) return load('compatibility');
        if (path === 'react') return react;
        if (path === 'axios') return { isAxiosError: error => Boolean(error?.response) };
        if (path === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' };
        if (path === 'motion/react') return { motion: new Proxy({}, { get: (_, name) => String(name) }) };
        if (path.endsWith('/design/motion')) return { useLuganiMotion: () => true, useMediaQuery: () => false, settled: {}, luganiMotion: {} };
        if (path.endsWith('/profileCopy')) return load('profileCopy');
        if (path.endsWith('/backendReachability')) return { backendReachability: { refresh: async () => {} } };
        if (path.endsWith('/utils/dailyPhrase')) return { dailyPhrase: () => ['Hello world', 'Hello world', 'Merhaba'] };
        if (path.endsWith('/ui/card')) return { Card: 'section' };
        if (path.endsWith('/VocabularyWorkspace')) return { VocabularyWorkspace: 'section' };
        if (path.endsWith('/CommunityWorkspace')) return { CommunityWorkspace: 'section' };
        if (path.endsWith('/TutorWorkspace')) return { TutorWorkspace: 'section' };
        if (path.endsWith('/utils/soundService')) return { playFeedback() {} };
        if (path.endsWith('.css')) return {};
        if (path === 'lucide-react') return new Proxy({}, { get: (_, name) => String(name) });
        if (path === 'react-router-dom') return {
          useNavigate: () => () => calls.push(['navigate']),
          useBlocker: () => ({ state: 'unblocked' }),
          useLocation: () => ({ state: null, pathname: '/login', search: '' }),
          Link: 'a',
        };
        if (path.endsWith('/authValidation')) return load('authValidation');
        if (path.endsWith('/welcome/welcomeCopy')) return load('welcomeCopy');
        if (path.endsWith('/welcome/EntryChrome')) return { EntryHeader: 'header' };
        if (path.endsWith('/welcome/WelcomeArt')) return { WelcomeArt: 'figure' };
        if (path.endsWith('/welcome/entry')) return {
          safeDestination: () => '/', setPendingDestination() {}, markNewAccountLanguage: id => calls.push(['mark-language', id]),
          readOnboardingDraft: () => undefined, writeOnboardingDraft() {}, clearSignOutEntry() {},
          hasNewAccountLanguage: () => false, takeNewAccountLanguage: () => undefined,
        };
        if (path.endsWith('/ui/label')) return { Label: 'label' };
        if (path.endsWith('/ui/separator')) return { Separator: 'div' };
        if (path.endsWith('.png')) return 'image';
        if (path.endsWith('/userKey')) return load('userKey');
        if (path.endsWith('/authSessionStorage')) return load('authStorage');
        if (path.endsWith('/localGuestCards')) return load('localGuestCards');
        if (path.endsWith('/browserCoordination')) return load('coordination');
        if (path.endsWith('/queueSession')) return load('queueSession');
        if (path.endsWith('/practiceDrafts')) return load('practiceDrafts');
        if (path.endsWith('/targetLanguage')) return load('language');
        if (path.endsWith('/flashcardMutation')) return load('mutation');
        if (path.endsWith('/writingTopics')) return h.writingTopics || (h.writingTopics = { writingTopics: { en: { en: ['Topic'] } } });
        if (path.endsWith('/communityFeedCache')) return load('communityCache');
        if (path.endsWith('/aiCoachApi')) return {
          prepareSendMessage: async (...args) => h.prepareSendMessage ? h.prepareSendMessage(...args) : ({ id: 'prepared-by-durable-api' }),
          sendMessage: (...args) => h.sendMessage(...args),
          clearChatHistory: (...args) => h.clearChatHistory(...args),
          checkWriting: (...args) => h.checkWriting(...args),
          getChatHistory: (...args) => h.getChatHistory(...args),
        };
        if (path.endsWith('/ReportAction')) return { ReportAction: () => null };
        if (path.endsWith('/AccountSafety')) return { AccountDeletion: () => null, RecoveryRequest: () => null };
        if (path.endsWith('/betaApi')) return { listBlocks: async () => [], setBlocked: async (_, blocked) => ({ blocked }) };
        if (path.endsWith('/pronunciationApi')) return { assessPronunciation: (...args) => h.assessPronunciation(...args) };
        if (path.endsWith('/communityApi')) return {
          getCommunityPosts: async params => h.fetchCommunity ? h.fetchCommunity(params) : ({ items: (h.communityPosts || []).map(post => ({ likes: [], likedByMe: false, likesCount: 0, learningLanguage: 'English', createdAt: '', updatedAt: '', ...post })), page: 1, limit: 50, total: (h.communityPosts || []).length, hasMore: false }),
          createCommunityPost: async (...args) => { h.calls.push(['community-create', ...args]); return h.communityMutation?.(...args); },
          deleteCommunityPost: async (...args) => { h.calls.push(['community-delete', ...args]); return h.communityMutation?.(...args); },
          toggleLikeCommunityPost: async (...args) => { h.calls.push(['community-like', ...args]); return h.communityMutation ? h.communityMutation(...args) : { likesCount: 1, likedByMe: true }; },
          updateCommunityPost: async (id, body, ...args) => { h.calls.push(['community-update', id, body, ...args]); return h.communityMutation?.(id, body, ...args); },
        };
        if (path.endsWith('/syncRetryPolicy')) return load('policy');
        if (path.endsWith('/SyncContext')) return { useSync: () => ({ syncRevision: h.syncRevision || 0, lastDrainSucceeded: true }) };
        if (path.endsWith('/useSessionGuard')) return load('guard');
        if (path.endsWith('/progressStorage')) return load('storage');
        if (path.endsWith('/types/progress')) return load('types');
        if (path.endsWith('/AuthContext')) return { useAuth: () => h.auth() };
        if (path.endsWith('/TargetLanguageContext')) return { useTargetLanguage: () => ({ targetLanguage: h.language }) };
        if (path.endsWith('/NetworkContext')) return { useNetwork: () => ({ isOffline: h.isOffline }) };
        if (path.endsWith('/ThemeContext')) return { useTheme: () => ({ isDark: false }) };
        if (path.endsWith('/CommunityImage')) return load('communityImage');
        if (path.endsWith('/LanguageContext')) return { useLanguage: () => ({ t: translate, language: 'en' }) };
        if (path.endsWith('/soundService')) return { playFeedback() {}, stopFeedback() {}, suspendFeedback: () => () => {} };
        if (path.endsWith('/learningOverview')) return { todayCompletionCount: () => undefined };
        if (path.endsWith('/ui/button')) return { Button: "button" };
        if (path.endsWith('/ui/input')) return { Input: "input" };
        if (path.endsWith('/ui/switch')) return { Switch: "button" };
        if (path.endsWith('/ui/dialog')) return { Dialog: "div", DialogClose: "div", DialogContent: "div", DialogDescription: "p", DialogTitle: "h2", DialogTrigger: "div" };
        if (path.endsWith('/motion-boundary')) return { FeedbackMessage: "span" };
        if (path.endsWith('/LuganiIcon')) return { LuganiIcon: "span" };
        if (path.endsWith('/SoundContext')) return { useSound: () => ({}) };
        if (path.endsWith('/levelUtils')) return { getLevelFromXp: () => 'Beginner' };
        if (path.endsWith('/ProgressContext')) return { useProgress: () => ({ progress: progress(), resetProgress: () => h.resetProgress(), addXp: xp => calls.push(['xp', xp]) }) };
        if (path.endsWith('/authApi')) return new Proxy({}, { get: (_, method) => (...args) => api[method](...args) });
        if (path.endsWith('/progressApi')) return {
          fetchProgress: (id, lang) => { calls.push(['fetch', id, lang]); return h.fetchProgress(id, lang); },
          saveProgressToBackend: (...args) => { calls.push(['complete', ...args]); return h.saveProgress(...args); },
          resetProgressInBackend: (...args) => h.resetProgress(...args),
        };
        if (path.endsWith('/offlineQueue')) return {
          ...load('queue'),
          processOfflineQueue: (...args) => h.progressQueue ? load('queue').processOfflineQueue(...args) : h.drain(...args),
          isPendingBackendCard: (...args) => h.queue?.isPendingBackendCard(...args) ?? false,
          pushToOfflineQueue: async (...args) => await load('queue').pushToOfflineQueue(...args),
        };
        if (path.endsWith('/apiClient')) return Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method,
          (url, data, config) => {
            if (url === '/auth/logout') return Promise.resolve({ data: { revoked: true } });
            if (url === '/auth/guest') return Promise.resolve(h.fetchGuest()).then(async response => {
              if (!response.ok) throw new Error('Guest login failed');
              return { data: await response.json() };
            });
            calls.push([method, url]);
            if (url.includes('/progress/') && method === 'post') {
              const id = url.split('/')[2]; calls.push(['complete', id, data.lessonId, data.score]);
              return Promise.resolve(h.saveProgress(id, data.lessonId, data.score, config)).then(result => ({ data: { ...result, data: { ...result?.data, progressEpoch: result?.data?.progressEpoch ?? data.progressEpoch } } }));
            }
            if (url.includes('/progress/') && method === 'delete') return Promise.resolve(h.resetProgress(url.split('/')[2], url, data)).then(result => { const epoch = data.data.expectedEpoch + 1; if (h.serverProgress) h.serverProgress.progressEpoch = epoch; return { data: { ...result?.data, progressEpoch: epoch } }; });
            return h.transport(method, url, data, config);
          }]));
        if (path.endsWith('/common/Brand')) return { Brand: () => null };
        if (path.endsWith('/ThemeContext')) return { useTheme: () => ({ isDark: false, toggleTheme() {} }) };
        throw new Error(`Unexpected import: ${path}`);
      },
    });
    return module.exports;
  }
  function runner(name, symbol) {
    const component = load(name)[symbol];
    const r = { slots: [], pending: [], cursor: 0, writes: 0, dirty: false, mounted: true };
    r.render = () => {
      activeRunner = r; r.cursor = 0; r.dirty = false;
      let props = { children: null };
      if (name === 'authPage') props = { initialMode: 'login' };
      if (name === 'profileEdit') props = { name: h.auth().user?.name ?? '', onSaved: () => calls.push(['profile-saved']) };
      if (name === 'dataSettings') {
        const { user, isGuest, token } = h.auth();
        const owner = load('userKey').getUserProgressKey(user, isGuest, token);
        props = { capture: load('guard').useSessionGuard(owner) };
      }
      r.result = component(props);
      if (name === 'pronunciation') r.result = r.result.type(r.result.props);
      for (const effect of r.pending.splice(0)) effect();
      return r.result?.props?.value;
    };
    r.unmount = () => { r.mounted = false; for (const slot of r.slots) slot?.cleanup?.(); };
    r.render();
    return r;
  }
  h.progressQueue = true;
  h.mountAuth = () => { h.authRunner = runner('auth', 'AuthProvider'); };
  h.auth = () => h.authRunner.result.props.value;
  h.login = async id => { await h.settle(); await h.auth().login(user(id), `test-${id}`); h.authRunner.render(); };
  h.mount = (name, symbol) => { h.progressQueue = name === 'progress' || name === 'cards'; h.child = runner(name, symbol); };
  h.settle = async () => {
    for (let i = 0; i < 5; i++) {
      await tick();
      for (const r of [h.authRunner, h.child]) if (r?.mounted && r.dirty) r.render();
    }
  };
  h.switchToB = async () => { await h.auth().logout(); await h.login(B); if (h.child) h.child.render(); await h.settle(); };
  h.load = load;
  return h;
}

async function pendingCardHarness() {
  const h = harness(); h.mountAuth(); await h.login(A); h.queue = h.load('queue');
  h.transport = async method => {
    if (method === 'get') throw new Error('Offline');
    return { data: card(A) };
  };
  h.mount('cards', 'FlashcardsPage'); await h.settle();
  h.child.exposed.handleOpenAdd(); h.child.render();
  h.child.exposed.setFormData({ targetWord: 'old', turkishTranslation: 'translation', exampleSentence: '', note: '' });
  h.child.render(); await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  assert.equal(h.queue.getOfflineQueue().length, 1);
  return h;
}

for (const boundary of ['language', 'account', 'token refresh', 'language ABA']) {
  test(`AI history rejects a late response after ${boundary} switch`, async () => {
    const old = deferred(), current = deferred();
    const h = harness(); h.mountAuth(); await h.settle(); await h.login(A);
    h.isOffline = false;
    const calls = [];
    h.getChatHistory = language => {
      calls.push(language);
      return calls.length === 1 ? old.promise : current.promise;
    };
    h.mount('coach', 'AiCoachPage'); await h.settle();
    if (boundary === 'language' || boundary === 'language ABA') {
      h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German');
      h.child.render();
      if (boundary === 'language ABA') {
        h.language = 'English'; h.localStorage.setItem('linguaai_target_language', 'English');
        h.child.render();
      }
    } else if (boundary === 'account') await h.switchToB();
    else {
      await h.auth().login(user(A), 'replacement-token'); h.authRunner.render(); h.child.render();
    }
    await h.settle();
    assert.equal(h.child.exposed.historyLoading, true);
    const history = [{ role: 'assistant', message: 'current history' }];
    current.resolve(history); await h.settle();
    assert.deepEqual(copy(h.child.exposed.messages), history);
    assert.equal(h.child.exposed.historyLoading, false);
    const writes = h.child.writes, storage = h.snapshot();
    old.resolve([{ role: 'assistant', message: 'stale history' }]); await h.settle();
    assert.deepEqual(copy(h.child.exposed.messages), history);
    assert.equal(h.child.writes, writes, 'stale history must not schedule any state write');
    assert.deepEqual(h.snapshot(), storage, 'stale history must not write cached state');
    assert.equal(calls[0], 'English');
  });
}

test('AI same-language history applies normally', async () => {
  const h = harness(); h.mountAuth(); await h.settle(); await h.login(A); h.isOffline = false;
  const history = [{ role: 'user', message: 'Hello' }, { role: 'assistant', message: 'Hi' }];
  h.getChatHistory = async language => { assert.equal(language, 'English'); return history; };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  assert.deepEqual(copy(h.child.exposed.messages), history);
  assert.equal(h.child.exposed.historyLoading, false);
});

test('AI stale history error cannot finish the new-language load', async () => {
  const old = deferred(), current = deferred();
  const h = harness(); h.mountAuth(); await h.settle(); await h.login(A); h.isOffline = false;
  h.getChatHistory = language => language === 'English' ? old.promise : current.promise;
  h.mount('coach', 'AiCoachPage'); await h.settle();
  h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render();
  await h.settle(); const writes = h.child.writes;
  old.reject(new Error('old failure')); await h.settle();
  assert.equal(h.child.exposed.historyLoading, true);
  assert.equal(h.child.writes, writes);
  current.resolve([{ role: 'assistant', message: 'German history' }]); await h.settle();
  assert.equal(h.child.exposed.messages[0].message, 'German history');
});

test('AI history resolved before a deferred updater crosses language boundary is discarded', async () => {
  const old = deferred();
  const h = harness(); h.mountAuth(); await h.settle(); await h.login(A); h.isOffline = false;
  h.getChatHistory = () => old.promise;
  h.mount('coach', 'AiCoachPage'); await h.settle();
  h.deferChildState = true;
  old.resolve([{ role: 'assistant', message: 'old history' }]); await tick();
  h.localStorage.setItem('linguaai_target_language', 'German');
  for (const apply of h.deferredState.splice(0)) apply();
  h.deferChildState = false; h.child.render();
  assert.deepEqual(copy(h.child.exposed.messages), []);
  assert.equal(h.child.exposed.historyLoading, true);
});

test('AI history completion after unmount cannot update state', async () => {
  const pending = deferred();
  const h = harness(); h.mountAuth(); await h.settle(); await h.login(A); h.isOffline = false;
  h.getChatHistory = () => pending.promise;
  h.mount('coach', 'AiCoachPage'); await h.settle();
  h.child.unmount(); const writes = h.child.writes;
  pending.resolve([{ role: 'assistant', message: 'late history' }]); await h.settle();
  assert.equal(h.child.writes, writes);
});

test('reset contract: web queued reset reaches the real Nest route and acknowledges', async () => {
  const { startResetServer } = require('../../lingua_ai_backend/test/progress-reset-server.cjs');
  const server = await startResetServer();
  try {
    const h = harness(); h.mountAuth(); await h.settle();
    await h.auth().login(user(server.owner), server.token); h.authRunner.render();
    h.resetProgress = async (_id, url, config) => {
      const response = await fetch(`${server.url}${url}`, { method: 'DELETE', headers: {
        Authorization: `Bearer ${config.offlineQueueSession.token}`,
        'X-Idempotency-Key': config.headers['X-Idempotency-Key'],
        'Content-Type': 'application/json',
      }, body: JSON.stringify(config.data) });
      if (!response.ok) throw { response: { status: response.status } };
      return { data: await response.json() };
    };
    const queue = h.load('queue');
    await queue.pushToOfflineQueue('reset-progress', { expectedEpoch: 0 }, `registered_${server.owner}`);
    assert.equal(await queue.processOfflineQueue(server.owner), true);
    assert.equal(queue.getOfflineQueue().length, 0);
    assert.equal(queue.getFailedOfflineActions().length, 0);
    assert.deepEqual(server.resets, [server.owner]);
  } finally { await server.close(); }
});

for (const online of [true, false]) {
  test(`local_guest create/edit/review/delete stay local (backend available: ${online})`, async () => {
    const h = harness({ linguaai_is_guest: 'true', linguaai_user: JSON.stringify({
      id: 'guest', name: 'Guest User', email: 'guest@lingua.ai', isGuest: true,
    }) });
    h.mountAuth(); await h.settle(); h.isOffline = !online;
    h.transport = async () => { throw new Error('local_guest must not use backend'); };
    h.mount('cards', 'FlashcardsPage'); await h.settle();
    h.child.exposed.handleOpenAdd(); h.child.render();
    h.child.exposed.setFormData({ targetWord: 'local', turkishTranslation: 'translation', exampleSentence: '', note: '' });
    h.child.render(); await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
    const created = h.child.exposed.allCards[0]; assert.ok(created._id.startsWith('local_'));
    h.child.exposed.handleOpenEdit(created); h.child.render();
    h.child.exposed.setFormData({ targetWord: 'edited', turkishTranslation: 'new translation', exampleSentence: 'example', note: 'local note' });
    h.child.render(); await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
    assert.equal(h.child.exposed.allCards[0].targetWord, 'edited');
    await h.child.exposed.handleStudyScore(4); await h.settle();
    assert.equal(h.child.exposed.allCards[0].reviewCount, 1);
    assert.equal(h.child.exposed.allCards[0].interval, 1);
    // A reachable backend must not replace the local card/cache on refresh.
    await h.child.exposed.fetchCards(); await h.settle();
    assert.equal(h.child.exposed.allCards[0].targetWord, 'edited');
    assert.equal(h.child.exposed.allCards[0].reviewCount, 1);
    await h.child.exposed.handleDeleteCard(created._id); await h.settle();
    assert.equal(h.child.exposed.allCards.length, 0);
    assert.equal(h.child.exposed.dueCards.length, 0);
    assert.deepEqual(JSON.parse(h.localStorage.getItem('flashcards_all_guest_English')), []);
    // Due state is derived from the one durable all-card snapshot.
    assert.equal(h.localStorage.getItem('flashcards_due_guest_English'), null);
    assert.equal(h.load('queue').getOfflineQueue().length, 0);
    assert.equal(h.calls.length, 0);
  });
}

for (const backendGuest of [true, false]) {
  test(`online flashcard handlers keep backend identity (backend guest: ${backendGuest})`, async () => {
    const h = harness(); h.mountAuth(); await h.settle();
    if (backendGuest) { await h.auth().loginAsGuest(); await h.settle(); }
    else await h.login(A);
    h.isOffline = false;
    let savedCard = card(A);
    const mutations = [];
    h.transport = async (method, url, data, config) => {
      if (method === 'get') return { data: savedCard ? [savedCard] : [] };
      const request = method === 'delete' ? data : config;
      const session = request.sessionSnapshot || request.offlineQueueSession;
      assert.equal(session.userId, A); assert.equal(session.token, `test-${A}`);
      assert.equal(session.ownerNamespace, `${backendGuest ? 'guest' : 'registered'}_${A}`);
      mutations.push(method);
      if (method === 'post') { assert.equal('userId' in data, false); savedCard = { ...card(A), ...data }; }
      if (method === 'put' && !url.endsWith('/review')) savedCard = { ...savedCard, ...data };
      if (method === 'delete') savedCard = null;
      return { data: savedCard || {} };
    };
    h.mount('cards', 'FlashcardsPage'); await h.settle();
    h.child.exposed.handleOpenAdd(); h.child.render();
    h.child.exposed.setFormData({ targetWord: 'backend', turkishTranslation: 'translation', exampleSentence: '', note: '' });
    h.child.render(); await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
    h.child.exposed.handleOpenEdit(h.child.exposed.allCards[0]); h.child.render();
    h.child.exposed.setFormData({ targetWord: 'edited', turkishTranslation: 'translation', exampleSentence: '', note: '' });
    h.child.render(); await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
    await h.child.exposed.handleStudyScore(4); await h.settle();
    await h.child.exposed.handleDeleteCard(savedCard._id); await h.settle();
    assert.deepEqual(mutations, ['post', 'put', 'put', 'delete']);
    assert.equal(h.load('queue').getOfflineQueue().length, 0);
  });
}

function findResetButton(node) {
  if (!node || typeof node !== 'object') return;
  if (node.props?.children === 'yes_reset_all') return node;
  for (const child of Array.isArray(node) ? node : Object.values(node)) {
    const result = findResetButton(child); if (result) return result;
  }
}
for (const switchAccount of [true, false]) {
  test(`profile reset callback respects the active session (switch account: ${switchAccount})`, async () => {
    const h = harness(); h.mountAuth(); await h.login(A); h.mount('dataSettings', 'DataSettings'); await h.settle();
    h.child.exposed.setOpen(true); h.child.render();
    const pending = deferred(); let resets = 0;
    h.resetProgress = () => { resets++; return pending.promise; };
    const resetting = findResetButton(h.child.result).props.onClick();
    if (switchAccount) {
      await h.switchToB(); h.child.exposed.setOpen(true); h.child.render();
    }
    const writes = h.child.writes;
    pending.resolve('saved'); await resetting; await h.settle();
    assert.equal(resets, 1);
    assert.equal(h.child.exposed.open, switchAccount);
    if (switchAccount) assert.equal(h.child.writes, writes);
  });
}
test('profile reset deferred state updater cannot close a newer owner confirmation', async () => {
  const h = harness(); h.mountAuth(); await h.login(A); h.mount('dataSettings', 'DataSettings'); await h.settle();
  h.child.exposed.setOpen(true); h.child.render();
  const pending = deferred(); h.resetProgress = () => pending.promise;
  const resetting = findResetButton(h.child.result).props.onClick();
  h.deferChildState = true; pending.resolve('saved'); await resetting;
  h.deferChildState = false; await h.switchToB();
  h.child.exposed.setOpen(true); h.child.render();
  for (const apply of h.deferredState.splice(0)) apply(); await h.settle();
  assert.equal(h.child.exposed.open, true);
});

test('FlashcardsPage pending create edit compacts latest form fields into durable create', async () => {
  const h = await pendingCardHarness(); const pending = h.child.exposed.allCards[0];
  h.child.exposed.handleOpenEdit(pending); h.child.render();
  h.child.exposed.setFormData({ targetWord: 'new', turkishTranslation: 'new translation', exampleSentence: 'example', note: 'latest' });
  h.child.render(); await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  assert.equal(h.queue.getOfflineQueue().length, 1);
  assert.equal(h.queue.getOfflineQueue()[0].payload.targetWord, 'new');
  assert.equal(h.child.exposed.allCards[0].targetWord, 'new');
  assert.equal(await h.queue.processOfflineQueue(A), true);
  const create = h.calls.filter(([method]) => method === 'post'); assert.equal(create.length, 1);
});

test('FlashcardsPage pending create review delete cancels server creation and local cache', async () => {
  const h = await pendingCardHarness(); const pending = h.child.exposed.allCards[0];
  await h.child.exposed.handleStudyScore(4); await h.settle();
  await h.child.exposed.handleDeleteCard(pending._id); await h.settle();
  assert.equal(h.queue.getOfflineQueue().length, 0); assert.equal(h.child.exposed.allCards.length, 0);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(`flashcards_all_${A}_English`)).payload, []);
  assert.equal(await h.queue.processOfflineQueue(A), true);
  assert.equal(h.calls.filter(([method]) => method === 'post').length, 0);
});

test('FlashcardsPage pending review queues original score and preserves existing SRS result', async () => {
  const h = await pendingCardHarness(); const pending = h.child.exposed.allCards[0];
  await h.child.exposed.handleStudyScore(4); await h.settle();
  const actions = h.queue.getOfflineQueue(); assert.equal(actions.length, 2);
  assert.equal(actions[1].payload.cardId, pending._id); assert.equal(actions[1].payload.score, 4);
  const reviewed = h.child.exposed.allCards[0];
  assert.equal(reviewed.interval, 1); assert.equal(reviewed.reviewCount, 1); assert.equal(reviewed.easinessFactor, 2.5);
  assert.equal(await h.queue.processOfflineQueue(A), true);
  assert.ok(h.calls.some(([method, url]) => method === 'put' && url === `/flashcards/card-${A}/review`));
});

test('FlashcardsPage queue write failure cannot locally hide an uncancelled pending create', async () => {
  const h = await pendingCardHarness(); const pending = h.child.exposed.allCards[0];
  const write = h.localStorage.setItem;
  h.localStorage.setItem = (key, value) => {
    if (key.startsWith('linguaai_offline_queue_')) throw new Error('Disk full');
    write(key, value);
  };
  await h.child.exposed.handleDeleteCard(pending._id); await h.settle();
  assert.equal(h.child.exposed.error, 'Disk full');
  assert.equal(h.child.exposed.allCards[0]._id, pending._id);
  assert.equal(h.queue.getOfflineQueue().length, 1);
});

test('old same-owner render cannot enqueue a draft under a replacement token generation', async () => {
  const h = harness(); h.mountAuth(); await h.login(A); h.isOffline = true;
  h.mount('cards', 'FlashcardsPage'); await h.settle();
  h.child.exposed.handleOpenAdd(); h.child.render();
  h.child.exposed.setFormData({ targetWord: 'old draft', turkishTranslation: 'translation' }); h.child.render();
  const oldSave = h.child.exposed.handleSaveCard;
  const cached = h.localStorage.getItem(`flashcards_all_${A}_English`);
  await h.auth().login(user(A), 'replacement-token'); h.authRunner.render();
  // The old DOM handler is still reachable before the child is committed again.
  await oldSave({ preventDefault() {} });
  assert.equal(h.load('queue').getOfflineQueue().length, 0);
  assert.equal(h.localStorage.getItem(`flashcards_all_${A}_English`), cached);
});

test('startup A profile response cannot overwrite B auth/storage', async () => {
  const h = harness({ linguaai_user: JSON.stringify(user(A)), linguaai_token: `test-${A}` });
  const pending = deferred(); h.api.fetchMe = () => pending.promise;
  h.mountAuth(); await h.login(B);
  pending.resolve(user(A)); await h.settle();
  assert.equal(h.auth().user.id, B);
  assert.equal(JSON.parse(h.localStorage.getItem('linguaai_session_v1')).user.id, B);
});
for (const failure of [false, true]) {
  test(`pending guest login cannot restore A or local guest after B login (failure: ${failure})`, async () => {
    const h = harness(); h.mountAuth(); await h.settle();
    const pending = deferred(); h.fetchGuest = () => pending.promise;
    const operation = h.auth().loginAsGuest(); await h.auth().logout(); await h.login(B);
    if (failure) pending.reject(new Error('Offline'));
    else pending.resolve({ ok: true, json: async () => ({ user: { ...user(A), email: 'guest-a@guest.lingua.local' }, access_token: `test-${A}` }) });
    await operation; await h.settle();
    assert.equal(h.auth().user.id, B); assert.equal(h.auth().isGuest, false);
  });
}
test('ordinary same-session profile update does not advance revision', async () => {
  const h = harness(); h.mountAuth(); await h.login(A);
  const revision = h.load('queueSession').getOfflineQueueSession().revision;
  await h.auth().login({ ...user(A), name: 'Updated' }, `test-${A}`); h.authRunner.render();
  assert.equal(h.load('queueSession').getOfflineQueueSession().revision, revision);
  assert.equal(h.auth().user.name, 'Updated');
});

for (const kind of ['fetch', 'completion-success', 'completion-failure', 'reset', 'language', 'unmount']) {
  test(`progress discards stale ${kind} response and follow-ups`, async () => {
    const h = harness(); h.isOffline = false; h.mountAuth(); await h.login(A); h.mount('progress', 'ProgressProvider'); await h.settle();
    const pending = deferred();
    let operation;
    if (kind.startsWith('completion')) {
      h.saveProgress = () => pending.promise;
      operation = h.child.result.props.value.completeLesson('new', 100, 4, 'en');
    } else if (kind === 'reset') {
      h.resetProgress = () => pending.promise;
      operation = h.child.result.props.value.resetProgress();
    } else {
      h.fetchProgress = (id, lang) => id === A && lang === 'English' ? pending.promise : Promise.resolve(progress(30));
      operation = h.child.result.props.value.reloadProgress();
    }
    await h.settle(); // Wait for the asynchronous queue lock and request dispatch.
    if (kind === 'language') {
      h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render(); await h.settle();
    } else if (kind === 'unmount') h.child.unmount();
    else await h.switchToB();
    const before = copy(h.child.result.props.value.progress);
    const cache = h.localStorage.getItem(`progress_registered_${B}_English`);
    const count = h.calls.length, writes = h.child.writes;
    if (kind === 'completion-failure') pending.reject(new Error('Failed'));
    else pending.resolve(progress(999));
    await operation; await h.settle();
    assert.deepEqual(copy(h.child.result.props.value.progress), before);
    assert.equal(h.localStorage.getItem(`progress_registered_${B}_English`), cache);
    assert.equal(h.calls.length, count, 'No stale follow-up refetch/upload');
    assert.equal(h.child.writes, writes);
  });
}

for (const kind of ['fetch', 'create', 'update', 'delete', 'review', 'failed-create', 'sync-refresh', 'language', 'unmount']) {
  test(`flashcards discard stale ${kind} UI/cache changes`, async () => {
    const h = harness(); h.isOffline = false; h.mountAuth(); await h.login(A);
    h.mount('cards', 'FlashcardsPage'); await h.settle();
    const pending = deferred(); let operation;
    const originalTransport = h.transport;
    if (kind === 'sync-refresh') {
      h.transport = (method, url, data, config) => (method === 'get' ? data : config)?.sessionSnapshot?.userId === B
        ? originalTransport(method, url, data, config) : pending.promise;
      h.syncRevision = 1; h.child.render();
    } else {
      if (['create', 'failed-create'].includes(kind)) h.child.exposed.handleOpenAdd();
      if (kind === 'update') h.child.exposed.handleOpenEdit(card(A));
      h.child.exposed.setFormData({ targetWord: 'new', turkishTranslation: 'translation' }); h.child.render();
      h.transport = (method, url, data, config) => (method === 'get' || method === 'delete' ? data : config)?.sessionSnapshot?.userId === B
        ? originalTransport(method, url, data, config) : pending.promise;
      if (kind === 'delete') operation = h.child.exposed.handleDeleteCard(`card-${A}`);
      else if (kind === 'review') operation = h.child.exposed.handleStudyScore(4);
      else if (['create', 'update', 'failed-create'].includes(kind)) operation = h.child.exposed.handleSaveCard({ preventDefault() {} });
      else operation = h.child.exposed.fetchCards();
    }
    await h.settle(); // Wait for the asynchronous queue lock and request dispatch.
    if (kind === 'language') {
      h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German');
      h.transport = (method, url, data) => url.includes('targetLanguage=de') ? originalTransport(method, url, data) : pending.promise;
      h.child.render(); await h.settle();
    } else if (kind === 'unmount') h.child.unmount();
    else await h.switchToB();
    const state = copy(h.child.exposed);
    const cache = h.localStorage.getItem(`flashcards_all_${B}_English`);
    const count = h.calls.length, writes = h.child.writes;
    if (kind === 'failed-create') pending.reject(new Error('Failed'));
    else pending.resolve(kind === 'sync-refresh' ? { data: [card(A)] } : { data: [card(A)] });
    if (operation) await operation;
    await h.settle();
    assert.deepEqual(copy(h.child.exposed), state);
    assert.equal(h.localStorage.getItem(`flashcards_all_${B}_English`), cache);
    assert.equal(h.calls.length, count, 'No stale fetchCards follow-up');
    assert.equal(h.child.writes, writes);
  });
}

test('A language update cannot call login to restore A after B becomes active', async () => {
  const h = harness(); h.mountAuth(); await h.login(A); h.mount('target', 'TargetLanguageProvider'); await h.settle();
  const pending = deferred(); h.api.updateProfile = () => pending.promise;
  const operation = h.child.result.props.value.setTargetLanguage('German');
  await h.switchToB();
  const stored = h.localStorage.getItem('linguaai_target_language');
  pending.resolve({ ...user(A), targetLanguage: 'German' }); await operation; await h.settle();
  assert.equal(h.auth().user.id, B); assert.equal(h.localStorage.getItem('linguaai_target_language'), stored);
});
test('older same-session language update cannot overwrite a newer language', async () => {
  const h = harness(); h.mountAuth(); await h.login(A); h.mount('target', 'TargetLanguageProvider'); await h.settle();
  const pending = deferred();
  h.api.updateProfile = data => data.targetLanguage === 'German' ? pending.promise : Promise.resolve({ ...user(A), targetLanguage: data.targetLanguage });
  const first = h.child.result.props.value.setTargetLanguage('German');
  const second = h.child.result.props.value.setTargetLanguage('French'); await second; await h.settle();
  pending.resolve({ ...user(A), targetLanguage: 'German' }); await first; await h.settle();
  assert.equal(h.auth().user.targetLanguage, 'French');
});
test('stale profile-name response cannot replace B authentication', async () => {
  const h = harness(); h.mountAuth(); await h.login(A); h.mount('profileEdit', 'EditProfile'); await h.settle();
  h.child.result.props.onOpenChange(true);
  h.child.exposed.setValue('new name'); h.child.render();
  const pending = deferred(); let requests = 0;
  h.api.updateProfile = () => { requests++; return pending.promise; };
  const operation = h.child.exposed.save({ preventDefault() {} }); await h.switchToB();
  pending.resolve({ ...user(A), name: 'new name' }); await operation; await h.settle();
  assert.equal(requests, 1);
  assert.equal(h.auth().user.id, B); assert.ok(!h.calls.some(([event]) => event === 'profile-saved'));
});
test('login screen cannot apply an old login response after B is active', async () => {
  const h = harness(); h.mountAuth(); h.mount('authPage', 'AuthPage'); await h.settle();
  // Valid input so the request is actually sent; client validation is covered separately.
  h.child.exposed.setEmail('a@example.test'); h.child.exposed.setPassword('fixture-pass'); h.child.render(); await h.settle();
  const pending = deferred(); let requests = 0; h.api.login = () => { requests++; return pending.promise; };
  const operation = h.child.exposed.handleSubmit({ preventDefault() {} }); await h.switchToB();
  const count = h.calls.length;
  pending.resolve({ user: user(A), access_token: `test-${A}` }); await operation; await h.settle();
  assert.equal(requests, 1);
  assert.equal(h.auth().user.id, B); assert.equal(h.calls.length, count);
});
test('current-session progress and flashcard responses still apply and cache', async () => {
  const h = harness(); h.isOffline = false; h.mountAuth(); await h.login(B); h.mount('progress', 'ProgressProvider'); await h.settle();
  assert.equal(h.child.result.props.value.progress.totalXp, 20);
  assert.equal(JSON.parse(h.localStorage.getItem(`progress_registered_${B}_English`)).payload.totalXp, 20);
  h.child.unmount(); h.isOffline = false; h.mount('cards', 'FlashcardsPage'); await h.settle();
  assert.equal(h.child.exposed.allCards[0].userId, B);
  assert.equal(JSON.parse(h.localStorage.getItem(`flashcards_all_${B}_English`)).payload[0].userId, B);
});

async function offlineProgressHarness(initial) {
  const h = harness(initial); h.mountAuth(); if (!initial) await h.login(A);
  await h.settle();
  h.serverProgress = progress(0); h.sent = [];
  h.fetchProgress = async () => h.serverProgress;
  h.saveProgress = async (id, lessonId, score, config) => {
    h.sent.push({ id, lessonId, score, progressEpoch: h.serverProgress.progressEpoch, operationId: config.headers['X-Idempotency-Key'] });
    const xpEarned = h.serverProgress.completedLessonIds.includes(lessonId) ? 0 : lessonId === 'two' ? 80 : 50;
    const bestScore = Math.max(h.serverProgress.lessonScores?.[lessonId] ?? -1, score);
    h.serverProgress = { ...h.serverProgress, totalXp: h.serverProgress.totalXp + xpEarned,
      lessonScores: { ...h.serverProgress.lessonScores, [lessonId]: bestScore },
      completedLessonIds: [...new Set([...h.serverProgress.completedLessonIds, lessonId])] };
    return { data: { newTotalXp: h.serverProgress.totalXp, lessonId, score: bestScore, xpEarned, targetLanguage: 'en' } };
  };
  h.mount('progress', 'ProgressProvider'); await h.settle();
  h.value = () => h.child.result.props.value;
  h.online = async () => { h.isOffline = false; h.child.render(); await h.settle(); };
  return h;
}

test('Phase 4E: offline 73 survives restart with owner, language, time and stable action ID', async () => {
  const h = await offlineProgressHarness();
  await h.value().completeLesson('one', 50, 73, 'en'); await h.settle();
  const action = h.load('queue').getOfflineQueue()[0];
  assert.equal(action.payload.score, 73); assert.equal(action.payload.targetLanguage, 'en');
  assert.equal(action.ownerNamespace, `registered_${A}`); assert.ok(Date.parse(action.createdAt));
  const restarted = await offlineProgressHarness(h.snapshot());
  assert.equal(restarted.value().progress.totalXp, 50);
  await restarted.online();
  assert.equal(restarted.sent[0].score, 73); assert.equal(restarted.sent[0].operationId, action.id);
  assert.equal(restarted.load('queue').getOfflineQueue().length, 0);
  assert.equal(restarted.value().progress.totalXp, 50);
  assert.deepEqual(copy(restarted.value().progress.completedLessonIds), ['one']);
});

test('Phase 4E: failed completion remains over fresh server progress and never doubles XP', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('one', 50, 73, 'en');
  h.saveProgress = async () => { throw new Error('Upload failed'); };
  await h.online(); await h.value().reloadProgress(); await h.settle();
  assert.equal(h.load('queue').getOfflineQueue().length, 1);
  assert.equal(h.value().progress.totalXp, 50); assert.deepEqual(copy(h.value().progress.completedLessonIds), ['one']);
  assert.equal(JSON.parse(h.localStorage.getItem(`progress_registered_${A}_English`)).payload.totalXp, 0);
  // The server may already have accepted a response-lost request.
  h.serverProgress = { ...progress(50), completedLessonIds: ['one'] };
  await h.value().reloadProgress(); await h.settle();
  assert.equal(h.value().progress.totalXp, 50); assert.equal(h.load('queue').getOfflineQueue().length, 1);
});

test('Phase 4E: acknowledgement retains server state even if subsequent GET fails', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('one', 50, 73, 'en');
  h.fetchProgress = async () => { throw new Error('GET failed'); }; await h.online();
  assert.equal(h.load('queue').getOfflineQueue().length, 0);
  assert.equal(h.value().progress.totalXp, 50); assert.deepEqual(copy(h.value().progress.completedLessonIds), ['one']);
  const restarted = await offlineProgressHarness(h.snapshot());
  assert.equal(restarted.value().progress.totalXp, 50);
});

test('Phase 4E: overlapping offline completions from the same render both survive', async () => {
  const h = await offlineProgressHarness(); const complete = h.value().completeLesson;
  await Promise.all([complete('one', 50, 73, 'en'), complete('two', 80, 42, 'en')]); await h.settle();
  assert.equal(h.value().progress.totalXp, 130);
  assert.deepEqual(copy(h.value().progress.completedLessonIds), ['one', 'two']);
  assert.deepEqual(copy(h.load('queue').getOfflineQueue().map(a => a.payload.score)), [73, 42]);
  const restarted = await offlineProgressHarness(h.snapshot()); assert.equal(restarted.value().progress.totalXp, 130);
});

test('Phase 4E: append during GET wins over server snapshot, without lost pending progress', async () => {
  const h = await offlineProgressHarness(); await h.online();
  const pending = deferred(); h.fetchProgress = () => pending.promise;
  const refresh = h.value().reloadProgress(); await tick();
  await h.load('queue').pushToOfflineQueue('complete-lesson', { lessonId: 'new', score: 73,
    xpReward: 50, targetLanguage: 'English', progressEpoch: 0, _lessonLanguageBound: true }, `registered_${A}`);
  pending.resolve(progress(0)); await refresh; await h.settle();
  assert.equal(h.value().progress.totalXp, 50); assert.deepEqual(copy(h.value().progress.completedLessonIds), ['new']);
});

test('Phase 4E: pending completions cannot cross account or language boundaries', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('english-one', 50, 73, 'en'); await h.settle();
  h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render(); await h.settle();
  assert.equal(h.value().progress.totalXp, 0);
  await h.switchToB(); assert.equal(h.value().progress.totalXp, 0);
  await h.auth().logout(); await h.login(A); h.language = 'English'; h.localStorage.setItem('linguaai_target_language', 'English');
  h.child.render(); await h.settle(); assert.equal(h.value().progress.totalXp, 50);
});

test('Phase 4E: offline reset cancels obsolete work and resumes after epoch acknowledgement', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('obsolete', 50, 73, 'en');
  await h.value().resetProgress(); await h.settle();
  assert.equal(h.value().progress.totalXp, 0);
  await assert.rejects(h.value().completeLesson('after-reset', 50, 42, 'en'), /reset acknowledgement/); await h.settle();
  const restarted = await offlineProgressHarness(h.snapshot()); let resets = 0;
  restarted.resetProgress = async () => { resets++; restarted.serverProgress = progress(0); };
  await restarted.online();
  await restarted.value().completeLesson('after-reset', 50, 42, 'en'); await restarted.settle();
  assert.equal(resets, 1); assert.deepEqual(restarted.sent.map(a => a.lessonId), ['after-reset']);
  assert.equal(restarted.sent[0].progressEpoch, 1);
  assert.equal(restarted.value().progress.totalXp, 50);
});

test('Phase 4E: pending reset masks old server GET when reset upload fails', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('obsolete', 50, 73, 'en');
  await h.value().resetProgress(); h.serverProgress = { ...progress(500), completedLessonIds: ['obsolete'] };
  h.resetProgress = async () => { throw new Error('Reset unavailable'); }; await h.online();
  assert.equal(h.value().progress.totalXp, 0); assert.deepEqual(copy(h.value().progress.completedLessonIds), []);
  assert.equal(h.load('queue').getOfflineQueue()[0].type, 'reset-progress');
});

test('Phase 4E: reset waits behind active completion and cannot be undone by its response', async () => {
  const h = await offlineProgressHarness(); await h.online();
  const started = deferred(), release = deferred(); const events = [];
  h.saveProgress = async () => { started.resolve(); await release.promise; events.push('complete');
    h.serverProgress = { ...progress(50), completedLessonIds: ['obsolete'] };
    return { data: { newTotalXp: 50 } }; };
  h.resetProgress = async () => { events.push('reset'); h.serverProgress = progress(0); };
  const complete = h.value().completeLesson('obsolete', 50, 73, 'en'); await started.promise;
  const reset = h.value().resetProgress(); await tick();
  assert.equal(h.load('queue').getOfflineQueue()[0].type, 'reset-progress');
  release.resolve(); await Promise.all([complete, reset]); await h.settle();
  assert.deepEqual(events, ['complete', 'reset']); assert.equal(h.value().progress.totalXp, 0);
  assert.equal(h.load('queue').getOfflineQueue().length, 0);
});

test('Phase 4E: owner-scoped legacy action lacking a score is retained without inventing 100', async () => {
  const h = await offlineProgressHarness(); await h.load('queue').pushToOfflineQueue('complete-lesson', { lessonId: 'unknown-score' }, `registered_${A}`);
  await h.online(); assert.equal(h.sent.length, 0); assert.equal(h.load('queue').getOfflineQueue().length, 0);
  assert.equal(h.load('queue').getFailedOfflineActions().length, 1);
});


test('Phase 4E: valid legacy owned score gains cached lesson context without ID replacement', async () => {
  const h = await offlineProgressHarness();
  h.localStorage.setItem('linguaai_lessons_English', timelineEnvelope(JSON.parse(JSON.stringify([{ id: 'legacy', xpReward: 50, targetLanguage: 'English' }]))));
  await h.load('queue').pushToOfflineQueue('complete-lesson', { lessonId: 'legacy', score: 73, progressEpoch: 0 }, `registered_${A}`);
  const id = h.load('queue').getOfflineQueue()[0].id;
  await h.value().reloadProgress(); await h.settle();
  assert.equal(h.value().progress.totalXp, 50);
  const migrated = h.load('queue').getOfflineQueue()[0];
  assert.equal(migrated.id, id); assert.equal(migrated.payload.score, 73);
  h.saveProgress = async () => { throw new Error('Unavailable'); }; await h.online();
  assert.deepEqual(copy(h.value().progress.completedLessonIds), ['legacy']);
  h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.isOffline = true;
  h.child.render(); await h.settle(); assert.equal(h.value().progress.totalXp, 0);
});

test('Phase 4E: score zero stays zero and cached unscored IDs never generate uploads', async () => {
  const h = await offlineProgressHarness();
  h.localStorage.setItem(`progress_registered_${A}_English`, timelineEnvelope(JSON.parse(JSON.stringify({ ...progress(0), completedLessonIds: ['unscored'] }))));
  await h.value().completeLesson('zero', 50, 0, 'en'); await h.online();
  assert.equal(h.sent.length, 1); assert.equal(h.sent[0].score, 0);
});

test('Phase 4E: reset clears attributable legacy caches in every language', async () => {
  const h = await offlineProgressHarness();
  const legacy = h.load('userKey').getLegacyRegisteredProgressKey(user(A).email, false);
  h.localStorage.setItem(`progress_${legacy}_German`, timelineEnvelope(JSON.parse(JSON.stringify({ ...progress(500), completedLessonIds: ['old-german'] }))));
  await h.value().resetProgress();
  h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render(); await h.settle();
  assert.equal(h.value().progress.totalXp, 0); assert.equal(h.localStorage.getItem(`progress_${legacy}_German`), null);
});

test('Phase 4E: older same-session refresh cannot replace newer acknowledged state', async () => {
  const h = await offlineProgressHarness(); await h.online();
  const old = deferred(); h.fetchProgress = () => old.promise;
  const first = h.value().reloadProgress(); await tick();
  h.fetchProgress = async () => ({ ...progress(100), completedLessonIds: ['newer'] });
  await h.value().reloadProgress(); old.resolve(progress(0)); await first; await h.settle();
  assert.equal(h.value().progress.totalXp, 100); assert.deepEqual(copy(h.value().progress.completedLessonIds), ['newer']);
});


test('Phase 4E: deferred React updater checks session again before applying pending overlay', async () => {
  const h = await offlineProgressHarness(); h.deferChildState = true;
  await h.value().completeLesson('a-pending', 50, 73, 'en');
  await h.switchToB();
  for (const update of h.deferredState.splice(0)) update();
  h.deferChildState = false; await h.settle();
  assert.equal(h.value().progress.totalXp, 0); assert.deepEqual(copy(h.value().progress.completedLessonIds), []);
  assert.equal(h.load('queue').getOfflineQueue().length, 0);
  await h.auth().logout(); await h.login(A); h.child.render(); await h.settle();
  assert.equal(h.value().progress.totalXp, 50);
});

async function onlineMutationHarness() {
  const h = harness(); h.mountAuth(); await h.login(A); h.isOffline = false;
  h.mutations = [];
  h.transport = async (method, url, data, config) => {
    if (method === 'get') return { data: [card(A)] };
    h.mutations.push({ method, url, data: method === 'delete' ? undefined : copy(data),
      config: method === 'delete' ? data : config });
    if (h.failMutation) throw new Error('response lost');
    return { data: card(A) };
  };
  h.mount('cards', 'FlashcardsPage'); await h.settle();
  return h;
}

test('Phase 5C: online and queued web update serialize all fields and explicit clears equally', async () => {
  const h = await onlineMutationHarness();
  const payload = { targetWord: 'changed', turkishTranslation: 'translation',
    nativeLanguage: 'tr', nativeTranslation: 'native', exampleSentence: '', note: '' };
  h.child.exposed.handleOpenEdit(h.child.exposed.allCards[0]); h.child.render();
  h.child.exposed.setFormData(payload); h.child.render();
  await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  const online = h.mutations[0];
  h.isOffline = true;
  h.child.exposed.handleOpenEdit(h.child.exposed.allCards[0]); h.child.render();
  h.child.exposed.setFormData(payload); h.child.render();
  await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  const queue = h.load('queue');
  assert.equal(await queue.processOfflineQueue(A), true);
  assert.deepEqual(h.mutations[1].data, online.data);
  assert.equal(online.data.note, ''); assert.equal(online.data.exampleSentence, '');
  assert.equal(online.data.nativeTranslation, 'native');
});

test('Phase 5C: online create, update, delete and review carry distinct idempotency keys', async () => {
  const h = await onlineMutationHarness();
  h.child.exposed.handleOpenAdd(); h.child.render();
  h.child.exposed.setFormData({ targetWord: 'word', turkishTranslation: 'translation', note: '', exampleSentence: '' }); h.child.render();
  await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  h.child.exposed.handleOpenEdit(h.child.exposed.allCards[0]); h.child.render();
  await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  await h.child.exposed.handleDeleteCard(`card-${A}`); await h.settle();
  await h.child.exposed.handleStudyScore(4); await h.settle();
  assert.equal(h.mutations.length, 4);
  const keys = h.mutations.map(call => call.config.headers['X-Idempotency-Key']);
  assert.ok(keys.every(key => typeof key === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(key)));
  assert.equal(new Set(keys).size, 4);
  assert.ok(h.mutations.every(call => (call.config.sessionSnapshot || call.config.offlineQueueSession).userId === A));
});

for (const operation of ['create', 'update', 'delete']) {
  test(`Phase 5C: ${operation} manual retry reuses the operation key`, async () => {
    const h = await onlineMutationHarness();
    h.failMutation = true;
    if (operation === 'create') h.child.exposed.handleOpenAdd();
    if (operation === 'update') h.child.exposed.handleOpenEdit(h.child.exposed.allCards[0]);
    h.child.render();
    if (operation === 'create') {
      h.child.exposed.setFormData({ targetWord: 'word', turkishTranslation: 'translation', note: '', exampleSentence: '' }); h.child.render();
    }
    const execute = () => operation === 'delete' ? h.child.exposed.handleDeleteCard(`card-${A}`)
      : h.child.exposed.handleSaveCard({ preventDefault() {} });
    await execute(); await h.settle();
    h.failMutation = false;
    await execute(); await h.settle();
    assert.equal(h.mutations.length, 2);
    assert.equal(h.mutations[0].config.headers['X-Idempotency-Key'], h.mutations[1].config.headers['X-Idempotency-Key']);
    assert.deepEqual(h.mutations[0].data, h.mutations[1].data);
  });
}

test('Phase 5C: changing a failed mutation payload creates a new operation key', async () => {
  const h = await onlineMutationHarness(); h.failMutation = true;
  h.child.exposed.handleOpenAdd(); h.child.render();
  h.child.exposed.setFormData({ targetWord: 'word', turkishTranslation: 'translation', note: '', exampleSentence: '' }); h.child.render();
  await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  h.child.exposed.setFormData({ targetWord: 'changed', turkishTranslation: 'translation', note: '', exampleSentence: '' }); h.child.render();
  await h.child.exposed.handleSaveCard({ preventDefault() {} }); await h.settle();
  assert.notEqual(h.mutations[0].config.headers['X-Idempotency-Key'], h.mutations[1].config.headers['X-Idempotency-Key']);
});

test('Phase 5C: web image posts allow clearing their caption, text-only posts do not', async () => {
  const h = harness(); h.mountAuth(); await h.login(A);
  h.communityPosts = [{ _id: 'image', userId: A, userName: 'Test', text: 'caption', imageUrl: '/image.png',
    learningLanguage: 'English', likes: [], likesCount: 0, createdAt: new Date().toISOString() },
    { _id: 'text', userId: A, userName: 'Test', text: 'caption', learningLanguage: 'English',
      likes: [], likesCount: 0, createdAt: new Date().toISOString() }];
  h.isOffline = false;
  h.mount('community', 'CommunityPage'); await h.settle();
  h.child.exposed.startEditing(h.communityPosts[0]); h.child.render();
  h.child.exposed.setEditingText('  '); h.child.render();
  await h.child.exposed.handleUpdatePost('image'); await h.settle();
  const update = h.calls.find(call => call[0] === 'community-update');
  assert.equal(update[2].has('text'), true); assert.equal(update[2].get('text'), '');
  h.child.exposed.startEditing(h.communityPosts[1]); h.child.render();
  h.child.exposed.setEditingText(''); h.child.render();
  await h.child.exposed.handleUpdatePost('text');
  assert.equal(h.calls.filter(call => call[0] === 'community-update').length, 1);
});

for (const backendGuest of [false, true]) {
  test(`Phase 5E: restored current-token 401 signs out without deleting owner data (guest: ${backendGuest})`, async () => {
    const restored = { ...user(A), isGuest: backendGuest,
      email: backendGuest ? 'guest-a@guest.lingua.local' : user(A).email };
    const ownerKey = `linguaai_offline_queue_${backendGuest ? 'guest' : 'registered'}_${A}`;
    const h = harness({ linguaai_user: JSON.stringify(restored), linguaai_token: `test-${A}`,
      ...(backendGuest ? { linguaai_is_guest: 'true' } : {}), [ownerKey]: 'preserved-owner-data' });
    h.api.fetchMe = async () => { throw { response: { status: 401 } }; };
    h.mountAuth(); await h.settle();
    assert.equal(h.auth().user, null); assert.equal(h.auth().token, null);
    assert.equal(h.auth().isGuest, false); assert.equal(h.auth().loading, false);
    assert.equal(h.localStorage.getItem(ownerKey), 'preserved-owner-data');
  });
}
test('Phase 5E: stale startup 401 cannot invalidate a replacement session', async () => {
  const h = harness({ linguaai_user: JSON.stringify(user(A)), linguaai_token: `test-${A}` });
  const pending = deferred(); h.api.fetchMe = () => pending.promise;
  h.mountAuth(); await h.login(B);
  pending.reject({ response: { status: 401 } }); await h.settle();
  assert.equal(h.auth().user.id, B); assert.equal(h.auth().token, `test-${B}`);
});
test('Phase 5E: local_guest restoration never sends a token validation request', async () => {
  const local = { id: 'guest', name: 'Guest User', email: 'guest@lingua.ai', isGuest: true };
  const h = harness({ linguaai_user: JSON.stringify(local), linguaai_is_guest: 'true' });
  let calls = 0; h.api.fetchMe = async () => { calls++; throw { response: { status: 401 } }; };
  h.mountAuth(); await h.settle();
  assert.equal(calls, 0); assert.equal(h.auth().isGuest, true); assert.equal(h.auth().token, null);
  assert.equal(h.load('queueSession').getOfflineQueueSession().ownerNamespace, 'local_guest');
});

async function writingHarness() {
  const h = harness(); h.mountAuth(); await h.login(A); h.isOffline = false;
  h.mount('writing', 'WritingPracticePage'); await h.settle();
  h.child.exposed.setTopic('Topic'); h.child.exposed.setText('A sufficiently long writing sample.');
  h.child.render(); return h;
}

test('Phase 5E: web displays the actual zero score and retains valid feedback', async () => {
  const h = await writingHarness();
  h.checkWriting = async () => ({ grammarScore: 85.75, vocabularyScore: 80, clarityScore: 70,
    overallScore: 0, feedback: 'Useful feedback', improvedVersion: 'Better text', corrections: [] });
  await h.child.exposed.handleSubmit(); await h.settle();
  assert.equal(h.child.exposed.feedback.assessment, 'Useful feedback');
  function findScore(node) {
    if (!node || typeof node !== 'object') return;
    if (node.props?.style?.fontSize === '38px') return node.props.children;
    for (const child of [node.props?.children].flat(Infinity)) {
      const found = findScore(child); if (found !== undefined) return found;
    }
  }
  assert.equal(findScore(h.child.result), 0);
  assert.deepEqual(h.calls.filter(call => call[0] === 'xp'), [],
    'Writing feedback is not an authoritative XP award');
});

test('Phase 5E: stale writing failure cannot change the replacement session UI', async () => {
  const h = await writingHarness(); const pending = deferred();
  h.checkWriting = () => pending.promise;
  const request = h.child.exposed.handleSubmit(); h.child.render();
  await h.login(B); h.child.render(); await h.settle();
  pending.reject({ response: { status: 503, data: { message: 'Writing evaluation is temporarily unavailable. Please try again.' } } });
  await request; await h.settle();
  assert.equal(h.child.exposed.error, ''); assert.equal(h.child.exposed.loading, false);
  assert.equal(h.child.exposed.feedback, null);
  assert.equal(h.calls.some(call => call[0] === 'xp'), false);
});

test('Phase 6B: successful pronunciation is feedback only, with no persistent XP or reward badge', async () => {
  const h = harness(); h.mountAuth(); await h.login(A); h.isOffline = false;
  h.mount('pronunciation', 'PronunciationPracticePage'); await h.settle();
  h.child.exposed.setPhrase({ text: 'Hello world', translation: '', source: 'manual' }); h.child.render(); await h.settle();
  h.child.exposed.setTake({ blob: { recorded: true }, seconds: 2 }); h.child.render();
  const before = h.snapshot();
  h.assessPronunciation = async () => ({ targetText: 'Hello world', recognizedText: 'Hello world',
    targetLanguage: 'en', pronunciationScore: 95, result: 'correct', aiFeedback: 'Useful feedback', provider: 'test' });
  await h.child.exposed.submit(); await h.settle();
  assert.equal(h.child.exposed.result.pronunciationScore, 95);
  assert.deepEqual(h.calls.filter(call => call[0] === 'xp'), []);
  assert.deepEqual(h.snapshot(), before);
  assert.equal(JSON.stringify(h.child.result).includes('xp_earned_badge'), false);
});


test('Phase 6A: acknowledged owner epochs survive restart, isolate owners and exclude local_guest', async () => {
  const h = harness(); const store = h.load('storage');
  assert.equal(store.acknowledgeProgressEpoch(`registered_${A}`, 3), true);
  const restarted = harness(h.snapshot()).load('storage');
  assert.equal(restarted.getOwnerProgressEpoch(`registered_${A}`), 3);
  assert.equal(restarted.getOwnerProgressEpoch(`registered_${B}`), 0);
  assert.equal(restarted.getOwnerProgressEpoch(`guest_${A}`), 0);
  assert.equal(restarted.acknowledgeProgressEpoch('local_guest', 5), false);
  assert.equal(restarted.getOwnerProgressEpoch('local_guest'), undefined);
  h.localStorage.setItem(`progress_epoch_registered_${B}`, '');
  assert.equal(store.getOwnerProgressEpoch(`registered_${B}`), undefined);
});
test('Phase 6A: stale epoch GET cannot replace newer owner cache; current epoch still applies', async () => {
  const h = await offlineProgressHarness(); await h.online();
  const pending = deferred(); h.fetchProgress = () => pending.promise;
  const refresh = h.value().reloadProgress(); await tick();
  const store = h.load('storage'); const owner = `registered_${A}`;
  store.acknowledgeProgressEpoch(owner, 1);
  store.saveProgress(owner, 'English', { ...progress(80), progressEpoch: 1, completedLessonIds: ['new'] });
  pending.resolve(progress(999)); await refresh; await h.settle();
  assert.equal(h.value().progress.totalXp, 80);
  assert.equal(store.getOwnerProgressEpoch(owner), 1);
  h.fetchProgress = async () => ({ ...progress(100), progressEpoch: 1 });
  await h.value().reloadProgress(); await h.settle();
  assert.equal(h.value().progress.totalXp, 100);
});
test('Phase 6A: retry and quarantine preserve original epoch; legacy work never acquires an epoch', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('one', 50, 73, 'en');
  const owner = `registered_${A}`; const queue = h.load('queue'); const action = queue.getOfflineQueue()[0];
  h.saveProgress = async () => { throw { response: { status: 409 } }; };
  await h.online();
  const failed = queue.getFailedOfflineActions()[0];
  assert.equal(failed.id, action.id); assert.equal(failed.payload.progressEpoch, 0);
  await queue.pushToOfflineQueue('complete-lesson', { lessonId: 'legacy', score: 73 }, owner);
  h.saveProgress = async () => { throw new Error('legacy must not dispatch'); };
  await h.value().reloadProgress(); await h.settle();
  assert.equal(queue.getFailedOfflineActions()[1].payload.progressEpoch, undefined);
  const restarted = await offlineProgressHarness(h.snapshot());
  assert.equal(restarted.load('queue').getFailedOfflineActions()[0].payload.progressEpoch, 0);
});
test('Phase 6A: reset ack advances once locally and old receipt/ack cannot clear new progress', async () => {
  const h = await offlineProgressHarness(); const owner = `registered_${A}`;
  const queue = h.load('queue'), store = h.load('storage');
  await h.value().resetProgress(); await h.settle();
  assert.equal(store.getOwnerProgressEpoch(owner), 0);
  assert.throws(() => queue.epochForNewProgress(owner), /reset acknowledgement/);
  const reset = copy(queue.getOfflineQueue()[0]);
  await h.online();
  assert.equal(store.getOwnerProgressEpoch(owner), 1);
  await h.value().completeLesson('new', 50, 73, 'en'); await h.settle();
  assert.equal(h.value().progress.totalXp, 50);
  const key = `linguaai_offline_queue_${encodeURIComponent(owner)}`;
  const state = JSON.parse(h.localStorage.getItem(key)); state.actions = [reset];
  h.localStorage.setItem(key, JSON.stringify(state));
  await queue.processOfflineQueue(A);
  assert.equal(store.loadProgress(owner, 'English').totalXp, 50);
  store.acknowledgeCompletion(owner, { lessonId: 'old', targetLanguage: 'English', _lessonLanguageBound: true }, { newTotalXp: 999, progressEpoch: 0 });
  assert.equal(store.loadProgress(owner, 'English').totalXp, 50);
  assert.equal(store.getOwnerProgressEpoch(owner), 1);
});

test('Phase 6C: terminal completion is retained and never appears as completed progress', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('one', 50, 73, 'en');
  await h.settle();
  assert.equal(h.value().progress.totalXp, 50);
  h.saveProgress = async () => { throw { response: { status: 400 } }; }; await h.online();
  assert.equal(h.load('queue').getOfflineQueue().length, 0);
  assert.equal(h.load('queue').getFailedOfflineActions().length, 1);
  assert.equal(h.value().progress.totalXp, 0); assert.equal(h.value().progress.completedLessonIds.length, 0);
});
test('Phase 6C: pending reset hides cache only optimistically; terminal failure restores it without advancing epoch', async () => {
  const h = await offlineProgressHarness(), owner = `registered_${A}`, store = h.load('storage');
  h.serverProgress = { ...progress(50), completedLessonIds: ['one'], lessonScores: { one: 73 } };
  await h.online(); h.isOffline = true; h.child.render(); await h.settle();
  await h.value().resetProgress(); await h.settle();
  assert.equal(h.value().progress.totalXp, 0); assert.equal(store.loadProgress(owner, 'en').totalXp, 50);
  h.resetProgress = async () => { throw { response: { status: 403 } }; }; await h.online();
  assert.equal(h.value().progress.totalXp, 50);
  assert.deepEqual(copy(h.value().progress.completedLessonIds), ['one']);
  assert.equal(store.getOwnerProgressEpoch(owner), 0);
  assert.equal(h.load('queue').getFailedOfflineActions().length, 1);
  h.resetProgress = async () => { h.serverProgress = progress(0); };
  await h.value().resetProgress(); await h.settle();
  assert.equal(store.getOwnerProgressEpoch(owner), 1);
  assert.equal(h.load('queue').getFailedOfflineActions().length, 1);
  await h.value().completeLesson('two', 80, 90, 'en'); await h.settle();
  assert.equal(h.value().progress.totalXp, 80);
});
test('Phase 6C: stale English completion is rejected while English work already queued still replays', async () => {
  const h = await offlineProgressHarness(), owner = `registered_${A}`, store = h.load('storage');
  const finishingLesson = h.value().completeLesson;
  store.saveProgress(owner, 'de', { ...progress(200), completedLessonIds: ['german'], lessonScores: { german: 80 } });
  await finishingLesson('one', 50, 73, 'en'); await h.settle();
  h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render(); await h.settle();
  await assert.rejects(finishingLesson('two', 80, 90, 'en'), /Lesson language/);
  await assert.rejects(h.value().completeLesson('two', 80, 90, 'en'), /Lesson language/);
  assert.equal(h.load('queue').getOfflineQueue().length, 1);
  assert.equal(h.load('queue').getOfflineQueue()[0].payload.targetLanguage, 'en');
  assert.equal(h.value().progress.totalXp, 200);
  h.fetchProgress = async () => ({ ...progress(200), completedLessonIds: ['german'], lessonScores: { german: 80 } });
  await h.online();
  assert.equal(store.loadProgress(owner, 'en').totalXp, 50);
  assert.equal(store.loadProgress(owner, 'en').lessonScores.one, 73);
  assert.equal(store.loadProgress(owner, 'de').totalXp, 200);
});
test('Phase 6C: higher, equal and lower retakes submit safely with one XP award and max score', async () => {
  const h = await offlineProgressHarness(); await h.value().completeLesson('one', 50, 73, 'en'); await h.online();
  for (const score of [91, 91, 20]) {
    await h.value().completeLesson('one', 50, score, 'en'); await h.settle();
    assert.equal(h.value().progress.totalXp, 50);
    assert.equal(h.value().progress.completedLessonIds.length, 1);
    assert.equal(h.value().progress.lessonScores.one, 91);
  }
  assert.deepEqual(h.sent.map(request => request.score), [73, 91, 91, 20]);
});
test('Phase 6C: corrupt cache stays unavailable until server reconciliation while owner pending work survives', async () => {
  const h = await offlineProgressHarness(), owner = `registered_${A}`;
  h.localStorage.setItem(`progress_${owner}_English`, 'bad JSON');
  await h.value().reloadProgress(); await h.settle(); assert.equal(h.value().progress.available, false);
  await h.value().completeLesson('one', 50, 73, 'en'); await h.settle();
  assert.equal(h.value().progress.totalXp, 50);
  assert.equal(h.localStorage.getItem(`progress_${owner}_English`), 'bad JSON');
  h.serverProgress = { ...progress(80), completedLessonIds: ['two'], lessonScores: { two: 90 } };
  h.saveProgress = async () => { throw { response: { status: 503 } }; }; await h.online();
  assert.equal(h.value().progress.available, true); assert.equal(h.value().progress.totalXp, 130);
  assert.equal(h.load('queue').getOfflineQueue().length, 1);
  assert.equal(h.load('storage').loadProgress(owner, 'en').totalXp, 80);
});
test('Phase 6C: obsolete queued epoch contributes neither XP nor completion over newer cache', async () => {
  const h = await offlineProgressHarness(), owner = `registered_${A}`, store = h.load('storage');
  await h.value().completeLesson('one', 50, 73, 'en'); await h.settle();
  store.acknowledgeProgressEpoch(owner, 1);
  store.saveProgress(owner, 'en', { ...progress(80), progressEpoch: 1, completedLessonIds: ['two'], lessonScores: { two: 90 } });
  await h.value().reloadProgress(); await h.settle();
  assert.equal(h.value().progress.totalXp, 80);
  assert.deepEqual(copy(h.value().progress.completedLessonIds), ['two']);
  assert.equal(h.load('queue').getOfflineQueue()[0].payload.progressEpoch, 0);
});
test('Phase 6C: GET failures preserve acknowledged progress and expose their existing retry category', async () => {
  const h = await offlineProgressHarness(); h.serverProgress = { ...progress(50), completedLessonIds: ['one'] }; await h.online();
  for (const [status, category] of [[503, 'backend'], [401, 'authentication'], [400, 'validation']]) {
    h.fetchProgress = async () => { throw { response: { status } }; };
    await h.value().reloadProgress(); await h.settle();
    assert.equal(h.value().progress.totalXp, 50); assert.equal(h.value().progressError.category, category);
  }
});
test('Phase 6C: trusted cached lesson repairs old UI-language metadata without changing epoch or operation ID', async () => {
  const h = await offlineProgressHarness(), queue = h.load('queue');
  h.localStorage.setItem('linguaai_lessons_English', timelineEnvelope(JSON.parse(JSON.stringify([{ id: 'one', targetLanguage: 'en', xpReward: 50 }]))));
  await queue.pushToOfflineQueue('complete-lesson', { lessonId: 'one', score: 73, xpReward: 50,
    targetLanguage: 'German', progressEpoch: 0 }, `registered_${A}`);
  const id = queue.getOfflineQueue()[0].id;
  h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render(); await h.settle();
  assert.equal(h.value().progress.totalXp, 0);
  assert.equal(queue.getOfflineQueue()[0].id, id);
  assert.equal(queue.getOfflineQueue()[0].payload.progressEpoch, 0);
  assert.equal(queue.getOfflineQueue()[0].payload.targetLanguage, 'en');
});
test('10C profile language captures provenance before persisting an optimistic preference', async () => {
  const h = harness(); h.mountAuth(); await h.login(A);
  h.mount('target', 'TargetLanguageProvider'); await h.settle();
  const before = h.localStorage.getItem('linguaai_target_language');
  const timeline = require('./helpers/timelineFixture.cjs').isolatedTimeline.dataTimeline;
  const capture = timeline.capture;
  let requests = 0;
  h.api.updateProfile = async () => { requests++; return user(A); };
  try {
    timeline.capture = () => { throw new Error('Timeline unavailable'); };
    await h.child.result.props.value.setTargetLanguage('German');
    assert.equal(h.localStorage.getItem('linguaai_target_language'), before);
    assert.equal(requests, 0);
  } finally { timeline.capture = capture; }
});

test('Phase 6C: invalid newer snapshot cannot advance epoch or erase valid cache', async () => {
  const h = await offlineProgressHarness(), owner = `registered_${A}`, queue = h.load('queue'), store = h.load('storage');
  store.saveProgress(owner, 'en', { ...progress(50), completedLessonIds: ['one'] });
  assert.equal(await queue.saveServerProgress(owner, 'English', queue.getProgressQueueRevision(owner),
    { ...progress(-1), progressEpoch: 1 }), false);
  assert.equal(store.getOwnerProgressEpoch(owner), 0);
  assert.equal(store.loadProgress(owner, 'en').totalXp, 50);
});
test('Phase 6C: unverified legacy language is not optimistic and authoritative acknowledgement supplies binding', async () => {
  const h = await offlineProgressHarness(), owner = `registered_${A}`;
  await h.load('queue').pushToOfflineQueue('complete-lesson', { lessonId: 'one', score: 73,
    xpReward: 50, targetLanguage: 'German', progressEpoch: 0 }, owner);
  h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render(); await h.settle();
  assert.equal(h.value().progress.completedLessonIds.length, 0);
  h.fetchProgress = async () => progress(0); await h.online();
  assert.equal(h.load('storage').loadProgress(owner, 'en').totalXp, 50);
  assert.equal(h.load('storage').loadProgress(owner, 'de').totalXp, 0);
});
const communityFeed = (owner = A, text = 'current', language = 'English') => ({ items: [{ _id: 'post', userId: owner,
  userName: owner, text, learningLanguage: language, likes: [], likesCount: 0, likedByMe: false,
  createdAt: '', updatedAt: '' }], page: 1, limit: 50, total: 1, hasMore: false });
async function communityHarness() {
  const h = harness(); h.mountAuth(); await h.settle(); await h.login(A); h.isOffline = false;
  return h;
}
for (const boundary of ['account', 'language', 'language ABA', 'unmount']) {
  test(`Community late response cannot update state/cache after ${boundary}`, async () => {
    const h = await communityHarness(), old = deferred();
    let count = 0;
    h.fetchCommunity = async () => ++count === 1 ? old.promise : communityFeed(B, 'new feed');
    h.mount('community', 'CommunityPage'); await h.settle();
    if (boundary === 'account') await h.switchToB();
    else if (boundary === 'unmount') h.child.unmount();
    else {
      h.child.exposed.setSelectedLanguage('German'); h.child.render(); await h.settle();
      if (boundary === 'language ABA') { h.child.exposed.setSelectedLanguage('English'); h.child.render(); await h.settle(); }
    }
    const before = h.snapshot(), posts = copy(h.child.exposed.posts), writes = h.child.writes;
    old.resolve(communityFeed(A, 'old feed')); await h.settle();
    assert.deepEqual(h.snapshot(), before); assert.deepEqual(copy(h.child.exposed.posts), posts);
    assert.equal(h.child.writes, writes, 'stale response schedules no state writes');
  });
}
for (const failure of ['network', '401', 'server', 'malformed']) {
  test(`Community ${failure} failure keeps prior snapshots hidden`, async () => {
    const h = await communityHarness(), cache = h.load('communityCache');
    cache.writeCommunityFeed(cache.communityQuery(`registered_${A}`), communityFeed(A, 'own cache'));
    h.fetchCommunity = async () => {
      if (failure === 'malformed') return {};
      throw failure === 'network' ? { code: 'ERR_NETWORK' } : { response: { status: failure === '401' ? 401 : 503 } };
    };
    h.mount('community', 'CommunityPage'); await h.settle();
    assert.equal(h.child.exposed.posts.length, 0);
    assert.notEqual(h.child.exposed.error, null);
  });
}
test('tokenless Community makes no request and never reads a previous backend cache', async () => {
  const h = await communityHarness(), cache = h.load('communityCache');
  cache.writeCommunityFeed(cache.communityQuery(`registered_${A}`), communityFeed());
  await h.auth().logout(); h.authRunner.render();
  let calls = 0; h.fetchCommunity = async () => { calls++; return communityFeed(); };
  h.mount('community', 'CommunityPage'); await h.settle();
  assert.equal(calls, 0); assert.equal(h.child.exposed.posts.length, 0);
});
test('Community old draft callback cannot dispatch after silent atomic account replacement', async () => {
  const h = await communityHarness(); h.fetchCommunity = async () => communityFeed();
  h.mount('community', 'CommunityPage'); await h.settle();
  h.child.exposed.setNewPostText('A draft'); h.child.render();
  const oldSubmit = h.child.exposed.handleCreatePost;
  await h.load('authStorage').replaceStoredSession(user(B), `test-${B}`);
  await oldSubmit({ preventDefault() {} });
  assert.equal(h.calls.filter(c => c[0] === 'community-create').length, 0);
  h.authRunner.render(); h.child.render(); await h.settle();
  assert.equal(h.child.exposed.newPostText, '');
});
for (const operation of ['send', 'clear']) for (const boundary of ['language', 'account', 'language ABA']) {
  test(`AI ${operation} ignores callbacks after ${boundary} switch`, async () => {
    const h = await communityHarness(), pending = deferred();
    h.getChatHistory = async () => [{ role: 'assistant', message: 'current history' }];
    h.sendMessage = () => pending.promise; h.clearChatHistory = () => pending.promise;
    h.mount('coach', 'AiCoachPage'); await h.settle();
    const work = operation === 'send' ? h.child.exposed.handleSend('old question') : h.child.exposed.handleClearChat();
    if (boundary === 'account') await h.switchToB();
    else {
      h.language = 'German'; h.localStorage.setItem('linguaai_target_language', 'German'); h.child.render(); await h.settle();
      if (boundary === 'language ABA') { h.language = 'English'; h.localStorage.setItem('linguaai_target_language', 'English'); h.child.render(); await h.settle(); }
    }
    const before = copy(h.child.exposed.messages), writes = h.child.writes;
    pending.resolve({ reply: 'old reply' }); await work; await h.settle();
    assert.deepEqual(copy(h.child.exposed.messages), before); assert.equal(h.child.writes, writes);
    assert.equal(h.child.exposed.isTyping, false); assert.equal(h.child.exposed.historyLoading, false);
  });
}
test('Community cannot read replacement owner cache before that session becomes visible', async () => {
  const h = await communityHarness(), cache = h.load('communityCache');
  cache.writeCommunityFeed(cache.communityQuery(`registered_${B}`), communityFeed(B, 'B private cache'));
  h.fetchCommunity = async () => communityFeed(A, 'A feed');
  h.mount('community', 'CommunityPage'); await h.settle();
  h.child.exposed.setNewPostText('A draft'); h.child.render();
  await h.load('authStorage').replaceStoredSession(user(B), `test-${B}`);
  h.isOffline = true;
  h.child.render(); // AuthProvider still renders A; atomic storage already holds B.
  assert.equal(h.auth().user.id, A);
  assert.equal(h.child.exposed.posts.some(post => post.text === 'B private cache'), false);
  h.authRunner.render(); h.child.render(); await h.settle();
  assert.deepEqual(copy(h.child.exposed.posts), []);
  assert.equal(h.child.exposed.newPostText, '');
});
for (const operation of ['create', 'edit', 'delete', 'like']) {
  for (const boundary of ['account', 'language']) {
    test(`Community ${operation} completion cannot mutate replacement ${boundary} state/cache`, async () => {
      const h = await communityHarness(), pending = deferred();
      h.fetchCommunity = async () => communityFeed(h.auth().user.id, 'visible feed');
      h.communityMutation = () => pending.promise;
      h.mount('community', 'CommunityPage'); await h.settle();
      if (operation === 'create') { h.child.exposed.setNewPostText('A draft'); h.child.render(); }
      if (operation === 'edit') { h.child.exposed.startEditing(h.child.exposed.posts[0]); h.child.render(); }
      const work = operation === 'create' ? h.child.exposed.handleCreatePost({ preventDefault() {} })
        : operation === 'edit' ? h.child.exposed.handleUpdatePost('post')
        : operation === 'delete' ? h.child.exposed.handleDeletePost('post') : h.child.exposed.handleToggleLike('post');
      if (boundary === 'account') await h.switchToB();
      else { h.child.exposed.setSelectedLanguage('German'); h.child.render(); await h.settle(); }
      const posts = copy(h.child.exposed.posts), writes = h.child.writes;
      const cache = h.load('communityCache'), otherOwner = copy(cache.readCommunityFeed(cache.communityQuery(`registered_${B}`)) || null);
      pending.resolve({ likesCount: 99, likedByMe: true }); await work; await h.settle();
      assert.deepEqual(copy(h.child.exposed.posts), posts); assert.equal(h.child.writes, writes);
      assert.deepEqual(copy(cache.readCommunityFeed(cache.communityQuery(`registered_${B}`)) || null), otherOwner);
    });
  }
}
test('Community serializes rapid likes and sends the next explicit state after acknowledgement', async () => {
  const h = await communityHarness(), old = deferred(), next = deferred(); let count = 0;
  h.fetchCommunity = async () => communityFeed(); h.communityMutation = () => ++count === 1 ? old.promise : next.promise;
  h.mount('community', 'CommunityPage'); await h.settle();
  const first = h.child.exposed.handleToggleLike('post'); h.child.render();
  await h.child.exposed.handleToggleLike('post');
  assert.equal(count, 1);
  old.resolve({ likesCount: 1, likedByMe: true }); await first; await h.settle();
  const second = h.child.exposed.handleToggleLike('post');
  next.resolve({ likesCount: 0, likedByMe: false }); await second; await h.settle();
  assert.deepEqual(h.calls.filter(call => call[0] === 'community-like').map(call => call[2]), [true, false]);
  assert.equal(h.child.exposed.posts[0].likesCount, 0); assert.equal(h.child.exposed.posts[0].likedByMe, false);
});


test('9D Community UI delegates identity to durable API and preserves draft until acknowledgement', async () => {
  const h = await communityHarness();
  h.fetchCommunity = async () => communityFeed();
  let attempts = 0;
  h.communityMutation = async () => { if (++attempts === 1) throw new Error('Lost acknowledgement'); return {}; };
  h.mount('community', 'CommunityPage'); await h.settle();
  h.child.exposed.setNewPostText('draft'); h.child.render();
  await h.child.exposed.handleCreatePost({ preventDefault() {} }); await h.settle();
  await h.child.exposed.handleCreatePost({ preventDefault() {} }); await h.settle();
  const calls = h.calls.filter(call => call[0] === 'community-create');
  assert.equal(calls[0][2], calls[1][2]);
  h.child.exposed.setNewPostText('draft'); h.child.render();
  await h.child.exposed.handleCreatePost({ preventDefault() {} }); await h.settle();
  assert.equal(h.calls.filter(call => call[0] === 'community-create').length, 3);
  assert.ok(h.calls.filter(call => call[0] === 'community-create').every(call => call[2] === undefined));
});

test('7E AI lost clear ack -> later send -> clear retry reconciles later history with original clear ID', async () => {
  const h = await communityHarness(), clearKeys = [];
  let history = [{ role: 'assistant', message: 'old' }];
  let clears = 0;
  h.getChatHistory = async () => history;
  h.clearChatHistory = async (_language, id) => {
    clearKeys.push(id);
    if (++clears === 1) { history = []; throw new Error('Lost acknowledgement'); }
  };
  h.sendMessage = async () => {
    history = [{ role: 'user', message: 'later' }, { role: 'assistant', message: 'later reply' }];
    return { userMessage: history[0], assistantMessage: history[1], reply: 'later reply' };
  };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  await h.child.exposed.handleClearChat(); await h.settle();
  await h.child.exposed.handleSend('later'); await h.settle();
  await h.child.exposed.handleClearChat(); await h.settle();
  assert.equal(clearKeys[0], clearKeys[1]);
  assert.deepEqual(copy(h.child.exposed.messages), history);
});

test('9D AI UI delegates identity to durable API; retries render one user message', async () => {
  const h = await communityHarness(), keys = [];
  h.getChatHistory = async () => [];
  let sends = 0;
  h.sendMessage = async (_data, key) => { keys.push(key); if (++sends === 1) throw new Error('Lost acknowledgement'); return { reply: 'reply' }; };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  await h.child.exposed.handleSend('hello'); await h.settle();
  await h.child.exposed.handleSend('hello'); await h.settle();
  await h.child.exposed.handleSend('hello'); await h.settle();
  assert.deepEqual(keys, ['prepared-by-durable-api', 'prepared-by-durable-api', 'prepared-by-durable-api']);
  assert.equal(h.child.exposed.messages.filter(message => message.role === 'user').length, 2);
});

test('9D old Community acknowledgement cannot clear a newer draft', async () => {
  const h = await communityHarness(), older = deferred();
  h.fetchCommunity = async () => communityFeed();
  let attempts = 0;
  h.communityMutation = () => ++attempts === 1 ? older.promise : Promise.reject(new Error('Lost acknowledgement'));
  h.mount('community', 'CommunityPage'); await h.settle();
  h.child.exposed.setNewPostText('older'); h.child.render();
  const oldWork = h.child.exposed.handleCreatePost({ preventDefault() {} });
  h.child.exposed.setNewPostText('newer'); h.child.render();
  await h.child.exposed.handleCreatePost({ preventDefault() {} }); await h.settle();
  assert.equal(attempts, 1);
  older.resolve({}); await oldWork; await h.settle();
  assert.equal(h.child.exposed.newPostText, 'newer');
  await h.child.exposed.handleCreatePost({ preventDefault() {} });
  const calls = h.calls.filter(call => call[0] === 'community-create');
  assert.equal(calls[0][1].get('text'), 'older');
  assert.equal(calls[1][1].get('text'), 'newer');
  assert.equal(calls.length, 2);
});

test('9D Community UI passes original image bytes to the durable API rather than manufacturing keys', async () => {
  const h = await communityHarness();
  h.fetchCommunity = async () => communityFeed();
  h.communityMutation = async () => { throw new Error('Lost acknowledgement'); };
  h.mount('community', 'CommunityPage'); await h.settle();
  const { File } = require('node:buffer');
  const first = new File(['one'], 'same.png', { type: 'image/png', lastModified: 100 });
  const second = new File(['two'], 'same.png', { type: 'image/png', lastModified: 100 });
  h.child.exposed.setNewPostImage(first); h.child.render();
  await h.child.exposed.handleCreatePost({ preventDefault() {} }); await h.settle();
  await h.child.exposed.handleCreatePost({ preventDefault() {} }); await h.settle();
  h.child.exposed.setNewPostImage(second); h.child.render();
  await h.child.exposed.handleCreatePost({ preventDefault() {} });
  const keys = h.calls.filter(call => call[0] === 'community-create').map(call => call[2]);
  assert.deepEqual(keys, [undefined, undefined, undefined]);
  const forms = h.calls.filter(call => call[0] === 'community-create').map(call => call[1]);
  assert.equal(await forms[0].get('image').text(), 'one');
  assert.equal(await forms[2].get('image').text(), 'two');
});

test('7E AI send retains unresolved ID across connectivity loss and recovery', async () => {
  const h = await communityHarness(), keys = [];
  h.getChatHistory = async () => [];
  h.sendMessage = async (_payload, id) => { keys.push(id); if (keys.length === 1) throw new Error('Lost acknowledgement'); return { reply: 'reply' }; };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  await h.child.exposed.handleSend('hello'); await h.settle();
  h.isOffline = true; h.child.render(); await h.settle();
  h.isOffline = false; h.child.render(); await h.settle();
  await h.child.exposed.handleSend('hello');
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
});

test('7E connectivity recovery retains old clear receipt rather than erasing a later send', async () => {
  const h = await communityHarness(), keys = [];
  let history = [];
  h.getChatHistory = async () => history;
  h.clearChatHistory = async (_language, id) => { keys.push(id); if (keys.length === 1) throw new Error('Lost acknowledgement'); };
  h.sendMessage = async () => { history = [{ role: 'user', message: 'later' }, { role: 'assistant', message: 'reply' }]; return { reply: 'reply' }; };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  await h.child.exposed.handleClearChat(); await h.settle();
  h.isOffline = true; h.child.render(); await h.settle();
  h.isOffline = false; h.child.render(); await h.settle();
  await h.child.exposed.handleSend('later'); await h.settle();
  await h.child.exposed.handleClearChat(); await h.settle();
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
  assert.deepEqual(copy(h.child.exposed.messages), history);
});

test('7E same-render duplicate AI send dispatch cannot duplicate the displayed pair', async () => {
  const h = await communityHarness(), result = deferred(), started = deferred();
  h.getChatHistory = async () => [];
  let calls = 0;
  h.sendMessage = () => { calls++; started.resolve(); return result.promise; };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  const send = h.child.exposed.handleSend;
  const first = send('hello'), second = send('hello');
  await started.promise;
  assert.equal(calls, 1);
  result.resolve({ reply: 'reply' }); await Promise.all([first, second]); await h.settle();
  assert.equal(h.child.exposed.messages.length, 2);
});

test('a chat acknowledgement preserves the learner’s newer draft', async () => {
  const h = await communityHarness();
  const reply = deferred(), entered = deferred();
  h.getChatHistory = async () => [];
  h.sendMessage = async () => { entered.resolve(); return reply.promise; };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  h.child.exposed.updateInput('first turn'); await h.settle();
  const sending = h.child.exposed.handleSend('first turn');
  await entered.promise;
  h.child.exposed.updateInput('draft of the next turn'); await h.settle();
  reply.resolve({ reply: 'First answer' });
  await sending; await h.settle();
  assert.equal(h.child.exposed.input, 'draft of the next turn');
  assert.equal(h.child.exposed.messages.at(-1).message, 'First answer');
});

test('7E delayed clear acknowledgement cannot retire a later unresolved send ID', async () => {
  const h = await communityHarness(), keys = [];
  h.getChatHistory = async () => [];
  let clears = 0;
  h.clearChatHistory = async () => { if (++clears === 1) throw new Error('Lost clear acknowledgement'); };
  h.sendMessage = async (_payload, id) => { keys.push(id); if (keys.length === 1) throw new Error('Lost send acknowledgement'); return { reply: 'later reply' }; };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  await h.child.exposed.handleClearChat(); await h.settle();
  await h.child.exposed.handleSend('later'); await h.settle();
  await h.child.exposed.handleClearChat(); await h.settle();
  await h.child.exposed.handleSend('later');
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
});

test('7E receipt replay after history reconciliation applies the durable pair once', async () => {
  const h = await communityHarness(), keys = [];
  const pair = [{ _id: 'user-message', role: 'user', message: 'hello' }, { _id: 'assistant-message', role: 'assistant', message: 'reply' }];
  let history = [];
  h.getChatHistory = async () => history;
  h.sendMessage = async (_payload, id) => {
    keys.push(id);
    if (keys.length === 1) { history = pair; throw new Error('Lost acknowledgement'); }
    return { userMessage: pair[0], assistantMessage: pair[1], reply: 'reply' };
  };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  await h.child.exposed.handleSend('hello'); await h.settle();
  h.isOffline = true; h.child.render(); await h.settle();
  h.isOffline = false; h.child.render(); await h.settle();
  await h.child.exposed.handleSend('hello'); await h.settle();
  assert.equal(keys[0], keys[1]); assert.deepEqual(copy(h.child.exposed.messages), pair);
});

// Phase 9B: execute the real study handler and real owner-locked durable queue.
async function reviewHarness(offline = false) {
  const h = await onlineMutationHarness(); h.isOffline = offline; h.child.render();
  h.queue = h.load('queue');
  return h;
}
const queueKey = `linguaai_offline_queue_registered_${A}`;
function retryNow(h) {
  const state = JSON.parse(h.localStorage.getItem(queueKey));
  state.actions.forEach(action => { action.nextAttemptAt = new Date(0).toISOString(); });
  h.localStorage.setItem(queueKey, JSON.stringify(state));
}
test('9B online review persists before dispatch, acknowledges, and advances once', async () => {
  const h = await reviewHarness();
  const transport = h.transport;
  h.transport = (method, url, data, config) => {
    if (url.endsWith('/review')) {
      const pending = h.queue.getOfflineQueue();
      assert.equal(pending.length, 1);
      assert.equal(pending[0].id, config.headers['X-Idempotency-Key']);
      assert.equal(h.child.exposed.studyResults.length, 0);
    }
    return transport(method, url, data, config);
  };
  await h.child.exposed.handleStudyScore(4); await h.settle();
  assert.equal(h.queue.getOfflineQueue().length, 0);
  assert.deepEqual(copy(h.child.exposed.studyResults), [4]);
  const updated = h.child.exposed.allCards[0];
  assert.equal(updated.reviewCount, 1); assert.equal(updated.interval, 1); assert.equal(updated.easinessFactor, 2.5);
});
test('9B transient online review survives page disposal and reconnect with the same ID', async () => {
  const h = await reviewHarness(); h.failMutation = true;
  await h.child.exposed.handleStudyScore(4); await h.settle();
  const pending = h.queue.getOfflineQueue()[0];
  assert.equal(pending.lastErrorCategory, 'network');
  assert.deepEqual(copy(h.child.exposed.studyResults), [4], 'advance only after durable persistence');
  h.child.unmount(); h.failMutation = false; retryNow(h);
  assert.equal(await h.queue.processOfflineQueue(A), true);
  assert.equal(h.mutations.length, 2);
  assert.ok(h.mutations.every(call => call.config.headers['X-Idempotency-Key'] === pending.id));
  assert.equal(h.queue.getOfflineQueue().length, 0);
});
test('9B offline review queues without HTTP; reconnect sends the original operation', async () => {
  const h = await reviewHarness(true);
  await h.child.exposed.handleStudyScore(2); await h.settle();
  const pending = h.queue.getOfflineQueue()[0];
  assert.equal(h.mutations.length, 0); assert.equal(pending.payload.score, 2);
  assert.equal(h.child.exposed.allCards[0].reviewCount, 1); assert.equal(h.child.exposed.allCards[0].interval, 1);
  assert.equal(pending.payload.expectedRevision, 0);
  assert.equal(await h.queue.processOfflineQueue(A), true);
  assert.equal(h.mutations[0].config.headers['X-Idempotency-Key'], pending.id);
});
test('9B lost review acknowledgement replays one logical history entry', async () => {
  const h = await reviewHarness(); const receipts = new Map(); let history = 0;
  h.transport = async (method, url, data, config) => {
    const id = config.headers['X-Idempotency-Key'];
    if (!receipts.has(id)) { receipts.set(id, { score: data.score }); history++; throw new Error('lost acknowledgement'); }
    assert.equal(receipts.get(id).score, data.score);
    return { data: card(A) };
  };
  await h.child.exposed.handleStudyScore(5); await h.settle();
  const id = h.queue.getOfflineQueue()[0].id; retryNow(h);
  assert.equal(await h.queue.processOfflineQueue(A), true);
  assert.equal(history, 1); assert.equal(receipts.size, 1); assert.ok(receipts.has(id));
});
test('9B owner switch never dispatches A pending review under B credentials', async () => {
  const h = await reviewHarness(true);
  await h.child.exposed.handleStudyScore(4); await h.settle();
  const saved = h.localStorage.getItem(queueKey);
  await h.switchToB(); assert.equal(await h.queue.processOfflineQueue(B), true);
  assert.equal(h.mutations.length, 0); assert.equal(h.localStorage.getItem(queueKey), saved);
  assert.equal(h.queue.getOfflineQueue().length, 0);
});
for (const status of [400, 409]) test(`9B permanent review ${status} is retained in quarantine and surfaced`, async () => {
  const h = await reviewHarness();
  h.transport = async () => { throw { response: { status, data: { code: 'INVALID_REVIEW' } } }; };
  await h.child.exposed.handleStudyScore(4); await h.settle();
  assert.equal(h.queue.getOfflineQueue().length, 0);
  assert.equal(h.queue.getFailedOfflineActions().length, 1);
  assert.equal(h.queue.getFailedOfflineActions()[0].payload.score, 4);
  assert.equal(h.child.exposed.studyResults.length, 0);
  const rendered = JSON.stringify(h.child.result);
  assert.match(rendered, /retained for inspection/);
  assert.match(rendered, /will not retry automatically/);
  const calls = h.calls.length; await h.queue.processOfflineQueue(A);
  assert.equal(h.calls.length, calls);
});
test('9B unavailable durable storage prevents study advancement and HTTP', async () => {
  const h = await reviewHarness(); const save = h.localStorage.setItem;
  h.localStorage.setItem = (key, value) => { if (key === queueKey) throw new Error('quota'); save(key, value); };
  await h.child.exposed.handleStudyScore(4); await h.settle();
  assert.equal(h.mutations.length, 0); assert.equal(h.child.exposed.studyResults.length, 0);
  assert.match(h.child.exposed.error, /could not be saved/);
});
test('9B matching acknowledgement preserves a concurrently appended pending review', async () => {
  const h = await reviewHarness(); const entered = deferred(), release = deferred();
  h.transport = async () => { entered.resolve(); await release.promise; return { data: card(A) }; };
  const first = h.child.exposed.handleStudyScore(4); await entered.promise;
  const firstId = h.queue.getOfflineQueue()[0].id;
  // Same-render duplicate clicks cannot start another logical review.
  await h.child.exposed.handleStudyScore(4);
  await h.queue.pushToOfflineQueue('review-flashcard', { cardId: 'another-card', score: 3 }, `registered_${A}`);
  const secondId = h.queue.getOfflineQueue()[1].id;
  release.resolve(); await first; await h.settle();
  const pending = h.queue.getOfflineQueue(); assert.equal(pending.length, 1);
  assert.equal(pending[0].id, secondId); assert.notEqual(secondId, firstId);
  assert.deepEqual(copy(h.child.exposed.studyResults), [4]);
});

test('9B a review sync notification cannot replace the active deck or skip its next card', async () => {
  const h = await reviewHarness();
  const transport = h.transport;
  h.transport = (method, ...args) => method === 'get'
    ? Promise.resolve({ data: [card(A), { ...card(A), _id: 'second-card' }] }) : transport(method, ...args);
  await h.child.exposed.fetchCards(); await h.settle();
  h.child.exposed.startStudy(); h.child.render();
  await h.child.exposed.handleStudyScore(4); await h.settle();
  assert.equal(h.child.exposed.currentStudyIndex, 1);
  const gets = h.calls.filter(([method]) => method === 'get').length;
  h.syncRevision = 1; h.child.render(); await h.settle();
  assert.equal(h.calls.filter(([method]) => method === 'get').length, gets);
  assert.equal(h.child.exposed.dueCards[1]._id, 'second-card');
  await h.child.exposed.handleStudyScore(5); await h.settle();
  assert.deepEqual(copy(h.child.exposed.studyResults), [4, 5]);
  assert.equal(h.child.exposed.studyFinished, true);
  assert.equal(h.mutations[1].url, '/flashcards/second-card/review');
});

test('rating the last card first leaves skipped cards in the session', async () => {
  const h = await reviewHarness(true);
  h.transport = async () => ({ data: [card(A), { ...card(A), _id: 'second-card' }] });
  await h.child.exposed.fetchCards(); await h.settle();
  h.child.exposed.startStudy(); h.child.render();
  h.child.exposed.handleNextCard(); h.child.render();
  await h.child.exposed.handleStudyScore(4); await h.settle();
  assert.equal(h.child.exposed.studyFinished, false);
  assert.equal(h.child.exposed.currentStudyIndex, 0);
  await h.child.exposed.handleStudyScore(3); await h.settle();
  assert.equal(h.child.exposed.studyFinished, true);
  assert.deepEqual(copy(h.child.exposed.studyResults), [4, 3]);
});

test('9B corrupt review storage is preserved, surfaced, and cannot advance study or dispatch', async () => {
  const h = await reviewHarness();
  h.localStorage.setItem(queueKey, '{invalid');
  h.child.unmount(); h.mount('cards', 'FlashcardsPage'); await h.settle();
  assert.match(JSON.stringify(h.child.result), /Saved review work cannot be read/);
  await h.child.exposed.handleStudyScore(4); await h.settle();
  assert.equal(h.child.exposed.studyResults.length, 0); assert.equal(h.mutations.length, 0);
  assert.equal(h.localStorage.getItem(queueKey), '{invalid');
});


test('9D AI preparation failure cannot dispatch or replace the original pending bubble with a different draft', async () => {
  const h = await communityHarness();
  h.getChatHistory = async () => [];
  let sends = 0;
  h.sendMessage = async () => { sends++; throw new Error('Lost acknowledgement'); };
  h.prepareSendMessage = async data => {
    if (data.message !== 'original') throw new Error('Saved action needs recovery');
    return { id: 'durable-operation' };
  };
  h.mount('coach', 'AiCoachPage'); await h.settle();
  await h.child.exposed.handleSend('original'); await h.settle();
  assert.equal(h.child.exposed.messages.length, 1);
  assert.equal(h.child.exposed.messages[0]._id, 'pending:durable-operation');
  await h.child.exposed.handleSend('different draft'); await h.settle();
  assert.equal(sends, 1); assert.equal(h.child.exposed.messages.length, 1);
  assert.equal(h.child.exposed.messages[0].message, 'original');
});
