const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync, existsSync } = require("node:fs");
const { resolve, dirname } = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");
const ts = require("typescript");

// Loads production TypeScript with relative imports resolved recursively; named mocks replace modules.
function loader(mocks = {}) {
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const local = name => {
      if (name in mocks) return mocks[name];
      if (name.endsWith(".css")) return {};
      if (!name.startsWith(".")) return require(name);
      const base = resolve(dirname(filename), name);
      const file = [".ts", ".tsx", "/index.ts"].map(ext => base + ext).find(existsSync);
      if (!file) throw new Error(`Cannot resolve ${name} from ${filename}`);
      const key = name.replace(/^(\.\.\/)+|^\.\//, "");
      return mocks[key] ?? load(file);
    };
    new Function("exports", "require", "module", output)(module.exports, local, module);
    return module.exports;
  }
  return file => load(resolve(__dirname, "../src", file));
}

function browser(url = "http://localhost/") {
  const dom = new JSDOM("<main id=root></main>", { url, pretendToBeVisual: true });
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true }))
    Object.defineProperty(global, key, { value, configurable: true, writable: true });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.requestAnimationFrame = callback => setTimeout(callback, 0);
  return dom;
}

const ID_A = "507f1f77bcf86cd799439011";
const ID_B = "507f1f77bcf86cd799439012";

test("entry destinations accept only trusted internal routes", () => {
  browser();
  const { safeDestination } = loader()("components/welcome/entry.ts");
  for (const [input, expected] of [
    ["/lessons/es_1", "/lessons/es_1"], ["/progress", "/progress"], ["/settings", "/settings"],
    ["/lessons/learning/c1/u1/lesson/l1", "/lessons/learning/c1/u1/lesson/l1"], ["/flashcards?tab=review", "/flashcards?tab=review"],
    ["//evil.example", "/"], ["https://evil.example/", "/"], ["/\\evil.example", "/"], ["/login", "/"], ["/welcome", "/"],
    ["/onboarding", "/"], ["/lessons/%2e%2e", "/"], ["/lessons/../admin", "/"], ["javascript:alert(1)", "/"],
    [undefined, "/"], [42, "/"], ["/progress?next=https://evil.example", "/progress"], ["/".repeat(400), "/"],
  ]) assert.equal(safeDestination(input), expected, String(input));
});

test("onboarding drafts keep only validated non-sensitive choices", () => {
  browser();
  const entry = loader()("components/welcome/entry.ts");
  assert.equal(entry.readOnboardingDraft(), undefined);
  const typed = randomUUID();
  entry.writeOnboardingDraft({ step: "feedback", path: "setup", language: "es", password: typed, email: "x@y" });
  assert.equal(localStorage.getItem("lugani_onboarding_v1").includes(typed), false);
  const raw = JSON.parse(localStorage.getItem("lugani_onboarding_v1"));
  assert.deepEqual(Object.keys(raw).sort(), ["language", "path", "step"]);
  assert.deepEqual(entry.readOnboardingDraft(), { step: "feedback", path: "setup", language: "es" });
  localStorage.setItem("lugani_onboarding_v1", JSON.stringify({ step: "admin", path: "setup" }));
  assert.equal(entry.readOnboardingDraft(), undefined);
  localStorage.setItem("lugani_onboarding_v1", JSON.stringify({ step: "ready", path: "other", language: "klingon" }));
  assert.deepEqual(entry.readOnboardingDraft(), { step: "ready", path: "setup" });
  localStorage.setItem("lugani_onboarding_v1", "{not json");
  assert.equal(entry.readOnboardingDraft(), undefined);
  entry.clearOnboardingDraft();
  assert.equal(localStorage.getItem("lugani_onboarding_v1"), null);
  assert.deepEqual(entry.STEPS_BY_PATH, { setup: ["language", "feedback", "ready"], guest: ["language"] });
});

test("learning, interface and new-account languages stay independent", () => {
  browser();
  const entry = loader()("components/welcome/entry.ts");
  localStorage.setItem("linguaai_interface_language", "tr");
  localStorage.setItem("linguaai_target_language", "French");
  assert.equal(entry.storedLearningLanguage(), "fr");
  assert.equal(localStorage.getItem("linguaai_interface_language"), "tr");
  entry.markNewAccountLanguage("not-an-id");
  assert.equal(entry.hasNewAccountLanguage("not-an-id"), false);
  entry.markNewAccountLanguage(ID_A);
  assert.equal(entry.hasNewAccountLanguage(ID_A), true);
  // Another account (for example an existing account signing in) never adopts it.
  assert.equal(entry.hasNewAccountLanguage(ID_B), false);
  assert.equal(entry.takeNewAccountLanguage(ID_B), undefined);
  assert.equal(entry.takeNewAccountLanguage(ID_A), "fr");
  assert.equal(entry.takeNewAccountLanguage(ID_A), undefined, "adopted once");
  localStorage.removeItem("linguaai_target_language");
  entry.markNewAccountLanguage(ID_A);
  assert.equal(entry.hasNewAccountLanguage(ID_A), false, "no device choice, nothing to adopt");
});

test("the first lesson respects existing lock rules", () => {
  browser();
  const entry = loader()("components/welcome/entry.ts");
  const lessons = [
    { id: "a2", level: "Elementary", targetLanguage: "es", title: "Later", questions: [] },
    { id: "a1", level: "Beginner", targetLanguage: "es", title: "First", questions: [] },
  ];
  assert.equal(entry.firstAvailableLesson(lessons)?.id, "a1");
  assert.equal(entry.firstAvailableLesson([]), undefined);
});

test("invitation dismissal and sign-out entry are scoped and validated", () => {
  browser();
  const entry = loader()("components/welcome/entry.ts");
  assert.equal(entry.invitationDismissed(`guest_${ID_A}`), false);
  entry.dismissInvitation(`guest_${ID_A}`);
  assert.equal(entry.invitationDismissed(`guest_${ID_A}`), true);
  assert.equal(entry.invitationDismissed(`guest_${ID_B}`), false);
  sessionStorage.setItem("lugani_signout_entry_v1", "https://evil.example");
  assert.equal(entry.peekSignOutEntry(), undefined);
  entry.setSignOutEntry("/register");
  assert.equal(entry.peekSignOutEntry(), "/register");
  entry.clearSignOutEntry();
  assert.equal(entry.peekSignOutEntry(), undefined);
  entry.setPendingDestination("//evil.example");
  assert.equal(entry.peekPendingDestination(), "/");
  entry.setPendingDestination("/lessons/es_1");
  assert.equal(entry.peekPendingDestination(), "/lessons/es_1");
});

test("authentication identifiers accepted by the secret scanner are real copy keys, and values there stay blocked", () => {
  const { genericFindings } = require("../../scripts/secret-scan.cjs");
  const source = name => readFileSync(resolve(__dirname, "../..", name), "utf8").replace(/\r\n/g, "\n");
  const copies = ["lingua_ai_web/src/components/welcome/welcomeCopy.ts", "lingua_ai/lib/screens/welcome/welcome_copy.dart"].map(source);
  for (const key of ["passwordRequired", "passwordLong", "passwordShort", "hidePassword", "showPassword"])
    for (const copy of copies) assert.match(copy, new RegExp(`^ {2}'?${key}'?: \\[`, "m"));
  for (const [name, key] of [
    ["lingua_ai_web/src/components/auth/authValidation.ts", "passwordShort"], ["lingua_ai/lib/screens/welcome/entry_flow.dart", "passwordShort"],
    ["lingua_ai_web/src/components/auth/AuthPage.tsx", '"showPassword"'], ["lingua_ai/lib/widgets/lugani_auth_form.dart", "'showPassword'"],
  ]) {
    const text = source(name), quote = /^\W/.test(key) ? key[0] : "";
    assert.deepEqual(genericFindings(text, name), [], name);
    assert.equal(text.split(key).length, 2, name);
    assert.equal(genericFindings(text.replace(key, quote + randomUUID() + quote), name).length, 1, name);
  }
});

test("authentication input mirrors backend DTO limits", () => {
  const { validateAuthInput } = loader()("components/auth/authValidation.ts");
  // Each row: mode, name, email, typed input, exact [field, copy key] errors.
  const typed = length => randomUUID().repeat(4).slice(0, length);
  const spaces = " ".repeat(6);
  for (const [mode, name, email, password, expected, reason] of [
    ["login", "", "", "", [["email", "emailInvalid"], ["password", "passwordRequired"]]],
    ["login", "", "a@b.co", typed(3), [], "login never imposes registration length"],
    ["register", " ", "a@b.co", typed(5), [["name", "nameRequired"], ["password", "passwordShort"]]],
    ["register", "n".repeat(101), "a@b.co", typed(129), [["name", "nameTooLong"], ["password", "passwordLong"]]],
    ["register", "Çağla", `${"a".repeat(250)}@b.co`, `  ${typed(3)}  `, [["email", "emailInvalid"]]],
    ["register", "عَلي", "a@b.co", spaces, [], "spaces are valid password characters"],
  ]) assert.deepEqual(validateAuthInput(mode, { name, email, password }), Object.fromEntries(expected), reason);
});

test("authentication failures map to fixed copy without raw server text", () => {
  const { authErrorKey } = loader()("components/auth/authValidation.ts");
  const response = (status, message) => ({ response: { status, data: { message } } });
  assert.equal(authErrorKey("login", response(401, "Invalid credentials")), "invalidCredentials");
  assert.equal(authErrorKey("login", response(400, ["email must be an email"])), "invalidCredentials", "no extra login differences");
  assert.equal(authErrorKey("register", response(409, "Email already registered")), "emailTaken");
  assert.equal(authErrorKey("register", response(400, "This email domain is reserved for guest sessions")), "emailReserved");
  assert.equal(authErrorKey("register", response(400, ["password too short"])), "fixFields");
  assert.equal(authErrorKey("login", response(429, "Too many")), "rateLimited");
  assert.equal(authErrorKey("register", response(503, "stack trace")), "server");
  assert.equal(authErrorKey("login", new Error("Network Error")), "network");
  assert.equal(authErrorKey("login", new Error("Session changed before login completed")), "sessionChanged");
  assert.equal(authErrorKey("login", null), "network");
});

test("copy has English and Turkish values with matching placeholders", () => {
  const source = readFileSync(resolve(__dirname, "../src/components/welcome/welcomeCopy.ts"), "utf8");
  const { welcomeCopy } = loader()("components/welcome/welcomeCopy.ts");
  const keys = [...source.matchAll(/^\s{2}(\w+): \[/gm)].map(match => match[1]);
  assert.ok(keys.length > 60);
  for (const key of keys) {
    const en = welcomeCopy("en", key), tr = welcomeCopy("tr", key);
    assert.ok(en && tr, key);
    assert.deepEqual((en.match(/\{\w+\}/g) || []).sort(), (tr.match(/\{\w+\}/g) || []).sort(), key);
  }
  assert.equal(welcomeCopy("tr", "stepOf", { n: 1, total: 3 }), "Adım 1 / 3");
  assert.doesNotMatch(welcomeCopy("en", "inviteBody"), /safe|sync|transfer(?!red)/i, "no unsupported transfer promise");
});

function renderHarness(reducedMotion) {
  const dom = browser();
  const React = require("react");
  const { act } = React;
  const { createRoot } = require("react-dom/client");
  const load = loader({
    "context/LanguageContext": { useLanguage: () => ({ language: "en", t: key => key }) },
    "design/motion": { luganiMotion: { page: { duration: 0.2, ease: [0, 0, 1, 1] } }, settled: { duration: 0 }, useLuganiMotion: () => reducedMotion },
    "motion/react": {
      AnimatePresence: ({ children }) => children,
      motion: new Proxy({}, { get: (_, tag) => ({ initial, animate, exit, transition, whileTap, ...props }) => React.createElement(tag, props) }),
    },
  });
  return { dom, React, act, createRoot, load };
}

test("illustrations rotate with a pause control and stay still under reduced motion", async () => {
  const { React, act, createRoot, load } = renderHarness(false);
  const { WelcomeArt } = load("components/welcome/WelcomeArt.tsx");
  const timers = [];
  window.setTimeout = (callback, ms) => { timers.push({ callback, ms }); return timers.length; };
  window.clearTimeout = id => { if (timers[id - 1]) timers[id - 1].cleared = true; };
  const root = createRoot(document.getElementById("root"));
  await act(async () => root.render(React.createElement(WelcomeArt)));
  const label = () => document.querySelector("svg.welcome-art-svg").getAttribute("aria-label");
  assert.equal(label(), "Everyday words at the café");
  const live = timers.filter(timer => !timer.cleared);
  assert.equal(live.length, 1);
  assert.ok(live[0].ms >= 5000 && live[0].ms <= 7000);
  await act(async () => live[0].callback());
  assert.equal(label(), "Speaking and listening");
  const pause = document.querySelector(".welcome-pause");
  assert.equal(pause.getAttribute("aria-pressed"), "false");
  await act(async () => pause.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  assert.equal(pause.getAttribute("aria-pressed"), "true");
  assert.equal(document.querySelector(".welcome-art").dataset.animating, "false");
  assert.equal(timers.filter(timer => !timer.cleared).length, 0, "paused art schedules nothing");
  const dots = document.querySelectorAll(".welcome-dot");
  await act(async () => dots[3].dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  assert.equal(label(), "A journey, lesson by lesson");
  assert.equal(dots[3].getAttribute("aria-current"), "true");
  await act(async () => root.unmount());

  const reduced = renderHarness(true);
  const { WelcomeArt: StillArt } = reduced.load("components/welcome/WelcomeArt.tsx");
  const reducedTimers = [];
  window.setTimeout = (callback, ms) => { reducedTimers.push(ms); return 1; };
  window.clearTimeout = () => {};
  const stillRoot = reduced.createRoot(document.getElementById("root"));
  await reduced.act(async () => stillRoot.render(reduced.React.createElement(StillArt)));
  assert.equal(reducedTimers.length, 0, "no automatic rotation");
  assert.equal(document.querySelector(".welcome-pause"), null);
  assert.equal(document.querySelectorAll(".welcome-dot").length, 4, "manual scene navigation remains");
  await reduced.act(async () => stillRoot.unmount());
});

test("entry redirect honours one validated destination and clears entry state", async () => {
  browser();
  const React = require("react");
  const { act } = React;
  const { createRoot } = require("react-dom/client");
  const { createMemoryRouter, RouterProvider } = require("react-router-dom");
  const load = loader();
  const { EntryRedirect } = load("components/welcome/EntryRedirect.tsx");
  const entry = load("components/welcome/entry.ts");
  entry.setPendingDestination("/lessons/es_1");
  entry.writeOnboardingDraft({ step: "ready", path: "setup", language: "es" });
  const router = createMemoryRouter([
    { path: "/onboarding", element: React.createElement(EntryRedirect) },
    { path: "*", element: React.createElement("p", null, "target") },
  ], { initialEntries: ["/onboarding"] });
  const root = createRoot(document.getElementById("root"));
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  assert.equal(router.state.location.pathname, "/lessons/es_1");
  assert.equal(sessionStorage.getItem("lugani_entry_destination_v1"), null);
  assert.equal(localStorage.getItem("lugani_onboarding_v1"), null);
  await act(async () => router.navigate("/onboarding"));
  assert.equal(router.state.location.pathname, "/", "consumed once; later visits go Home");
  await act(async () => root.unmount());
});

test("routes keep entry screens away from existing sessions and protect deep links", () => {
  const app = readFileSync(resolve(__dirname, "../src/App.tsx"), "utf8");
  for (const path of ["/welcome", "/onboarding", "/login", "/register"])
    assert.match(app, new RegExp(`path="${path}" element=\\{!user \\? <\\w+ /> : <EntryRedirect />\\}`), path);
  assert.match(app, /pathname === "\/"\s*\? <Navigate to="\/welcome" replace \/>/);
  assert.match(app, /<Navigate to="\/login" replace state=\{\{ from: `\$\{pathname\}\$\{search\}` \}\} \/>/);
  assert.match(app, /if \(loading\) \{[\s\S]*?return <StartupSplash \/>;/);
  const auth = readFileSync(resolve(__dirname, "../src/components/auth/AuthPage.tsx"), "utf8");
  assert.match(auth, /const from = safeDestination\(/, "post-login destination is validated");
  assert.match(auth, /if \(submitting\.current\) return;/, "duplicate submissions are ignored");
  assert.match(auth, /autoComplete=\{register \? "new-password" : "current-password"\}/);
  assert.doesNotMatch(auth, /onPaste|console\.|response\.data\.message\b(?![\s\S]*authValidation)/);
  assert.match(auth, /if \(register\) markNewAccountLanguage\(data\.user\.id\);/, "only new accounts adopt the device language");
});

async function renderInvitation({ isGuest, pending = 0, logout }) {
  const { React, act, createRoot } = renderHarness(true);
  const calls = { navigate: [] };
  const passthrough = tag => ({ asChild, variant, presentation, open, onOpenChange, ...props }) => React.createElement(tag, props);
  const scoped = loader({
    "context/LanguageContext": { useLanguage: () => ({ language: "en" }) },
    "context/AuthContext": { useAuth: () => ({ user: { id: ID_A }, isGuest, token: randomUUID(), logout }) },
    "design/motion": { luganiMotion: { page: {} }, settled: {}, useLuganiMotion: () => true },
    "design/motion-boundary": { FeedbackMessage: ({ children }) => React.createElement("p", { role: "alert" }, children) },
    "utils/offlineQueue": { getOfflineQueue: () => Array(pending).fill({}), getFailedOfflineActions: () => [], subscribeOfflineQueue: () => () => {} },
    "utils/useSessionGuard": { useSessionGuard: () => () => () => true },
    "react-router-dom": { useNavigate: () => path => calls.navigate.push(path) },
    "motion/react": { motion: new Proxy({}, { get: (_, tag) => ({ initial, animate, transition, ...props }) => React.createElement(tag, props) }) },
    "ui/button": { Button: passthrough("button") },
    "ui/dialog": { Dialog: ({ open, children }) => open ? React.createElement("div", { role: "dialog" }, children) : null,
      DialogClose: ({ children }) => children, DialogContent: passthrough("section"), DialogDescription: passthrough("p"), DialogTitle: passthrough("h2") },
  });
  const Invitation = scoped("components/welcome/AccountInvitation.tsx").AccountInvitation;
  const root = createRoot(document.getElementById("root"));
  await act(async () => root.render(React.createElement(Invitation)));
  const click = async text => act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === text)
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  return { root, act, click, calls };
}

test("account invitation is guest-only, honest, protects pending work and signs out once", async () => {
  let logouts = 0;
  const member = await renderInvitation({ isGuest: false, logout: async () => { logouts++; } });
  assert.equal(document.querySelector(".account-invite"), null, "registered members never see it");
  await member.act(async () => member.root.unmount());

  const blocked = await renderInvitation({ isGuest: true, pending: 2, logout: async () => { logouts++; } });
  await blocked.click("Create account");
  assert.match(document.querySelector("[role=dialog]").textContent, /waiting to sync/);
  assert.equal([...document.querySelectorAll("[role=dialog] button")].some(b => /Leave/.test(b.textContent)), false);
  await blocked.act(async () => blocked.root.unmount());

  let release;
  const guest = await renderInvitation({ isGuest: true, logout: () => { logouts++; return new Promise(done => { release = done; }); } });
  assert.match(document.querySelector(".account-invite").textContent, /aren't moved to an account automatically/);
  await guest.click("Create account");
  await guest.click("Leave and create account");
  await guest.click("Leave and create account");
  assert.equal(logouts, 1, "duplicate confirmation is ignored");
  assert.equal(sessionStorage.getItem("lugani_signout_entry_v1"), "/register");
  await guest.act(async () => { release(); });
  assert.deepEqual(guest.calls.navigate, ["/register"]);
  await guest.act(async () => guest.root.unmount());

  const dismiss = await renderInvitation({ isGuest: true, logout: async () => {} });
  await dismiss.click("Keep learning as a guest");
  assert.equal(document.querySelector(".account-invite"), null);
  assert.equal(localStorage.getItem("lugani_account_invitation_dismissed_v1"), `guest_${ID_A}`);
  await dismiss.act(async () => dismiss.root.unmount());
});

test("startup identity check is bounded and keeps the normal request policy elsewhere", async () => {
  browser();
  const configs = [];
  const user = { id: ID_A, name: "A", email: "a@example.test", isGuest: false, targetLanguage: "es" };
  const load = loader({
    "apiClient": { __esModule: true, default: { get: async (url, config) => { configs.push(config); return { data: user }; } } },
    "utils/dataTimeline": { dataTimeline: { capture: () => ({}) } },
    "utils/targetLanguage": { targetLanguageCode: value => value },
    "utils/queueSession": { getSessionRequestConfig: () => ({}) },
  });
  const api = load("api/authApi.ts");
  assert.ok(api.STARTUP_PROFILE_TIMEOUT_MS > 0 && api.STARTUP_PROFILE_TIMEOUT_MS <= 10_000);
  await api.fetchMe(undefined, api.STARTUP_PROFILE_TIMEOUT_MS);
  await api.fetchMe();
  assert.equal(configs[0].timeout, api.STARTUP_PROFILE_TIMEOUT_MS);
  assert.equal("timeout" in (configs[1] ?? {}), false, "other profile reads keep the client default");
  const context = readFileSync(resolve(__dirname, "../src/context/AuthContext.tsx"), "utf8");
  assert.match(context, /fetchMe\(session, STARTUP_PROFILE_TIMEOUT_MS\)/);
  // A timed-out check takes the existing failure path: only a 401 signs out.
  assert.match(context, /response\?\.status === 401\)\s*\n\s*await invalidateCurrentSession\(session\)/);
});

test("system notices are localized, keep internal identifiers private and confirm discards in a dialog", () => {
  const load = loader({});
  const { systemCopy, systemCopyKeys } = load("components/system/systemCopy.ts");
  for (const key of systemCopyKeys) {
    const en = systemCopy("en", key), tr = systemCopy("tr", key);
    assert.ok(en && tr, key);
    if (!["savedImage"].includes(key)) assert.notEqual(en, tr, `${key} has a Turkish translation`);
  }
  assert.equal(systemCopy("en", "version", { id: "abc" }), "Version abc");
  const recovery = readFileSync(resolve(__dirname, "../src/components/ClientRecoveryNotice.tsx"), "utf8");
  assert.doesNotMatch(recovery, /window\.confirm/);
  assert.match(recovery, /<DialogTitle>\{c\('discardTitle'\)\}/);
  for (const file of ["ClientRecoveryNotice", "TimelineBoundary", "ReleaseCompatibilityNotice"]) {
    const source = readFileSync(resolve(__dirname, `../src/components/${file}.tsx`), "utf8");
    assert.doesNotMatch(source, /#[0-9a-f]{6}/i, `${file} uses theme tokens`);
    assert.match(source, /SystemNotice/);
  }
});
