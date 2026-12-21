const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");
const ts = require("typescript");

function load(file, mocks = {}) {
  const filename = resolve(__dirname, "../src", file);
  const source = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  new Function("exports", "require", source)(exports, name => mocks[name] ?? require(name));
  return exports;
}

test("identity takes Unicode graphemes from safe public names", () => {
  const { profileInitials } = load("utils/profileIdentity.ts");
  assert.equal(profileInitials("  Çağla Naz Öztürk "), "ÇÖ");
  assert.equal(profileInitials("عَلي أحمد"), "عَأ");
  assert.equal(profileInitials("E\u0301lodie"), "E\u0301");
  assert.equal(profileInitials("ßeta"), "ß");
  assert.equal(profileInitials("learner@example.test"), "");
  assert.equal(profileInitials("123 👋"), "");
  assert.equal(profileInitials(), "");
});

function profileFixture(t) {
  const { window } = new JSDOM('<main></main>', { url: "http://localhost/" });
  global.window = window;
  global.document = window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createElement: el, act, createContext, useContext } = require("react");
  const { createRoot } = require("react-dom/client");
  const { createMemoryRouter, RouterProvider, Link } = require("react-router-dom");
  const DialogState = createContext();
  const fixtureOwner = "owner";
  let current = true;
  let updates = 0;
  let calls = 0;
  let saved = 0;
  let reject, resolveSave;
  const { EditProfile } = load("components/profile/EditProfile.tsx", {
    "../../context/AuthContext": { useAuth: () => ({
      user: { id: fixtureOwner }, isGuest: false, token: fixtureOwner,
      updateUser: async () => { updates++; },
    }) },
    "../../context/LanguageContext": { useLanguage: () => ({ t: key => key, language: "en" }) },
    "../../api/authApi": { updateProfile: () => {
      calls++;
      return new Promise((resolve, fail) => { resolveSave = resolve; reject = fail; });
    } },
    "../../utils/useSessionGuard": { useSessionGuard: () => () => () => current },
    "../../utils/userKey": { getUserProgressKey: () => "test" },
    "../../design/motion": { useMediaQuery: () => false },
    "../../design/motion-boundary": { FeedbackMessage: ({ children }) => el("span", { role: "alert" }, children) },
    "../../utils/soundService": { playFeedback() {} },
    "../ui/button": { Button: ({ variant, ...props }) => el("button", props) },
    "../ui/dialog": {
      Dialog: ({ onOpenChange, children }) => el(DialogState.Provider, { value: onOpenChange }, children),
      DialogTrigger: ({ children }) => el(Trigger, null, children.props.children),
      DialogContent: ({ open, role, children }) => open ? el("section", { role }, children) : null,
      DialogTitle: "h2", DialogDescription: "p",
    },
    "../ui/input": { Input: "input" },
    "../common/LuganiIcon": { LuganiIcon: () => null },
    "./profileCopy": load("components/profile/profileCopy.ts"),
  });
  function Trigger({ children }) {
    const toggle = useContext(DialogState);
    return el("button", { onClick: () => toggle(true) }, children);
  }

  const router = createMemoryRouter([
    { path: "/settings", element: el("h1", null, "Settings") },
    { path: "/profile", element: el("div", null,
      el(Link, { to: "/settings" }, "Open account settings"),
      el(EditProfile, { name: "Learner", onSaved: () => { saved++; } })) },
    { path: "/progress", element: el("h1", null, "Progress") },
    { path: "/login", element: el("h1", null, "Sign in") },
  ], { initialEntries: ["/settings", "/profile", "/progress"], initialIndex: 1 });
  const root = createRoot(document.querySelector("main"));
  t.after(() => {
    act(() => root.unmount());
    router.dispose();
    window.close();
  });
  const click = label => act(async () => {
    const control = [...document.querySelectorAll("button, a")].find(node => node.textContent === label);
    assert.ok(control, label);
    control.click();
  });
  const draft = () => document.querySelector("input");
  const form = () => document.querySelector("form");
  const submit = () => form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  const edit = value => act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(draft(), value);
    draft().dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  const alert = () => document.querySelector('[role="alertdialog"]');
  const beforeUnload = () => {
    const event = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  act(() => root.render(el(RouterProvider, { router })));
  return {
    act, click, draft, edit, submit, alert, beforeUnload,
    path: () => router.state.location.pathname,
    navigate: (to, options) => act(async () => router.navigate(to, options)),
    failSave: () => act(async () => reject(new Error("simulated save failure"))),
    resolveSave: () => act(async () => resolveSave({ id: fixtureOwner, name: "New name" })),
    expire: () => { current = false; },
    saves: () => ({ calls, updates, saved }),
  };
}

test("profile form holds a failed draft, fences duplicate saves and ignores stale completion", async t => {
  const { act, click, draft, edit, submit, alert, failSave, resolveSave, expire, saves } = profileFixture(t);
  await click("Edit profile");
  edit("New name");
  assert.equal(draft().value, "New name");
  await click("cancel");
  assert.match(alert().textContent, /Discard unsaved changes/);
  await click("Keep editing");
  act(() => { submit(); submit(); });
  assert.equal(saves().calls, 1);
  await failSave();
  assert.equal(draft().value, "New name");
  assert.match(document.querySelector('[role="alert"]').textContent, /profile_save_failed/);
  act(submit);
  expire();
  await resolveSave();
  assert.deepEqual(saves(), { calls: 2, updates: 0, saved: 0 });
});

test("Back and Forward keep the browser entry and draft until discard is confirmed", async t => {
  const { click, edit, draft, navigate, alert, path, beforeUnload } = profileFixture(t);
  await click("Edit profile");
  assert.equal(beforeUnload(), false);
  edit("Unsent profile");
  assert.equal(beforeUnload(), true);
  await navigate(-1);
  assert.equal(path(), "/profile");
  assert.equal(document.querySelectorAll('[role="alertdialog"]').length, 1);
  assert.equal(document.activeElement.textContent, "Keep editing");
  await click("Keep editing");
  assert.equal(draft().value, "Unsent profile");
  assert.equal(document.activeElement, draft());
  await navigate(1);
  assert.equal(path(), "/profile");
  assert.ok(alert());
  await click("Discard changes");
  assert.equal(path(), "/progress");
  await navigate(-1);
  assert.equal(path(), "/profile");
  await click("Edit profile");
  await navigate(-1);
  assert.equal(path(), "/settings");
  assert.equal(alert(), null);
});

test("application links wait for a decision and acknowledged saving clears a pending navigation", async t => {
  const { act, click, edit, draft, submit, alert, path, beforeUnload, resolveSave, saves } = profileFixture(t);
  await click("Edit profile");
  edit("New name");
  await click("Open account settings");
  assert.ok(alert());
  await click("Keep editing");
  assert.equal(draft().value, "New name");
  act(submit);
  await click("Open account settings");
  assert.equal(path(), "/profile");
  assert.equal(alert(), null);
  await resolveSave();
  assert.deepEqual(saves(), { calls: 1, updates: 1, saved: 1 });
  assert.equal(alert(), null);
  assert.equal(beforeUnload(), false);
  await click("Open account settings");
  assert.equal(path(), "/settings");
});

test("a stale session allows the sign-in redirect even with a pending discard prompt", async t => {
  const { click, edit, navigate, alert, expire, path, beforeUnload } = profileFixture(t);
  await click("Edit profile");
  edit("Old owner draft");
  await navigate(-1);
  assert.ok(alert());
  expire();
  assert.equal(beforeUnload(), false);
  await navigate("/login", { replace: true });
  assert.equal(path(), "/login");
  assert.equal(alert(), null);
  assert.doesNotMatch(document.body.textContent, /Old owner draft/);
});
