const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

test('lesson checkpoints restore feedback only for the same owner, history, epoch and question set', () => {
  const values = new Map();
  let timeline = 'first';
  let epoch = 0;
  const exports = {};
  const source = readFileSync(resolve(__dirname, '../src/utils/lessonCheckpoint.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports,
    localStorage: {
      getItem: key => values.get(key),
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    require: name => {
      if (name === './dataTimeline') return { dataTimeline: { snapshot: () => ({ lastConfirmed: timeline }) } };
      if (name === './progressStorage') return { getOwnerProgressEpoch: () => epoch };
      throw new Error(`Unexpected import ${name}`);
    },
  });

  const { restoreCheckpoint, saveCheckpoint, checkpointTime } = exports;
  const lesson = {
    id: 'first-lesson', targetLanguage: 'en',
    questions: [{ id: 'q1', question: 'Greeting?', options: ['Hello', 'Goodbye'], correctAnswer: 'Hello' }],
  };
  saveCheckpoint('owner-a', lesson, { index: 0, selected: 0, submitted: true, score: 1 });
  assert.equal(restoreCheckpoint('owner-a', lesson).submitted, true);
  assert.equal(restoreCheckpoint('owner-a', lesson).score, 1);
  assert.ok(checkpointTime('owner-a', lesson) > 0);
  assert.equal(restoreCheckpoint('owner-b', lesson), null);
  assert.equal(restoreCheckpoint('owner-a', { ...lesson, targetLanguage: 'fr' }), null);
  assert.equal(restoreCheckpoint('owner-a', { ...lesson, questions: [{ ...lesson.questions[0], correctAnswer: 'Goodbye' }] }), null);
  timeline = 'second';
  assert.equal(restoreCheckpoint('owner-a', lesson), null);
  timeline = 'first';
  epoch = 1;
  assert.equal(restoreCheckpoint('owner-a', lesson), null);
  epoch = 0;
  saveCheckpoint('owner-a', lesson, null);
  assert.equal(checkpointTime('owner-a', lesson), 0);
});
