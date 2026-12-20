const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const file = fs.readFileSync(path.join(__dirname, "../src/utils/soundService.ts"), "utf8");
const source = ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function load({ sound = true, haptics = true } = {}) {
  const calls = [];
  let time = 0;
  let players = 0;
  const speech = { speaking: false, pending: false };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports, URL,
    performance: { now: () => time },
    localStorage: { getItem: key => String(key === "sound_enabled" ? sound : haptics) },
    navigator: { vibrate: n => calls.push(["haptic", n]) },
    window: { speechSynthesis: speech, location: { href: "http://localhost/" } },
    Audio: class {
      constructor() { players++; }
      pause() { calls.push(["pause"]); }
      play() { calls.push(["audio", new URL(this.src).pathname]); return Promise.resolve(); }
    },
  });
  return { ...module.exports, calls, speech, advance: n => { time += n; }, players: () => players };
}

test("feedback coalesces duplicate taps and celebrates one acknowledged outcome", () => {
  const h = load();
  h.playFeedback("select");
  h.playFeedback("select");
  h.advance(100);
  h.playFeedback("levelUp");
  h.advance(150);
  h.playFeedback("lessonComplete");
  assert.deepEqual(h.calls.filter(([kind]) => kind === "audio"), [
    ["audio", "/sounds/click.wav"], ["audio", "/sounds/achievement.wav"],
  ]);
  assert.equal(h.calls.filter(([kind]) => kind === "haptic").length, 2);
  assert.equal(h.players(), 1);
});

test("preferences are independent and media guards nest without resuming early", () => {
  const h = load({ sound: false });
  h.playFeedback("tap");
  assert.deepEqual(h.calls, [["haptic", 8]]);
  h.soundService.setHaptics(false);
  h.soundService.setEnabled(true);
  const endMic = h.suspendFeedback();
  const endPlayback = h.suspendFeedback();
  endMic();
  h.advance(100);
  h.playFeedback("confirm");
  endPlayback();
  h.speech.pending = true;
  h.playFeedback("confirm");
  h.speech.pending = false;
  h.playFeedback("confirm");
  assert.deepEqual(h.calls.filter(([kind]) => kind === "audio"), [["audio", "/sounds/correct.wav"]]);
  assert.deepEqual(h.calls.filter(([kind]) => kind === "haptic"), [["haptic", 8], ["haptic", 0]]);
});
