const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const ts = require("typescript");

function setup(stillCurrent = true) {
  const output = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../src/api/learningApi.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const posts = [];
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(output, {
    exports: module.exports, module,
    require: name => {
      if (name === "./apiClient") return { post: async (...args) => { posts.push(JSON.parse(JSON.stringify(args))); return { data: {} }; } };
      if (name.endsWith("/dataTimeline")) return { dataTimeline: {
        capture: () => { calls.push("capture"); return { dataTimelineId: "original-timeline" }; },
        ensureDiscovered: async () => { calls.push("discover"); },
      } };
      if (name.endsWith("/queueSession")) return {
        getSessionRequestConfig: () => ({ sessionSnapshot: { owner: "learner" } }),
        isSessionCurrent: () => stillCurrent,
      };
      throw new Error(name);
    },
  });
  return { api: module.exports, calls, posts };
}

test("managed check submits only a typed choice under the captured timeline", async () => {
  const { api, calls, posts } = setup();
  await api.checkExercise("attempt-id", { id: "question", revision: 1, kind: "single_choice", correctChoice: 0 }, 1);
  assert.deepEqual(calls, ["capture","discover"]);
  assert.deepEqual(posts[0], [
    "/progress/learning/attempts/attempt-id/answer",
    {exerciseId:"question",revision:1,kind:"single_choice",choice:1},
    { sessionSnapshot:{owner:"learner"}, dataTimelineId:"original-timeline" },
  ]);
});

test("account change stops a captured learning mutation and score display preserves precision", async () => {
  const { api, posts } = setup(false);
  await assert.rejects(api.finishAttempt("old-account-attempt"), /session changed/);
  assert.deepEqual(posts, []);
  assert.equal(api.formatScore(7999), "79.99%");
});
