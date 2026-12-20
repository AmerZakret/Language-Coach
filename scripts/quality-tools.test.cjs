const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { forbiddenPath } = require('./check-hygiene.cjs');
const { novel, fingerprints } = require('./lint-ratchet.cjs');
const { mutationDetails } = require('./quality-check.cjs');
test('artifact gate blocks runtime/config/signing paths and permits source examples/assets', () => {
  for (const path of ['a/__pycache__/main.pyc', 'a/model-cache/weights.bin', 'a/.env', 'a/.env.staging', 'a/key.properties',
    'a/private.pem', 'lingua_ai_backend/uploads/image.png', 'a/node_modules/x.js']) assert.equal(forbiddenPath(path), true, path);
  for (const path of ['a/.env.example', 'a/.env.production.example', 'a/config.py', 'a/assets/audio/source.wav']) assert.equal(forbiddenPath(path), false, path);
});
test('lint ratchet permits moved historical diagnostics, rejects new/duplicated diagnostics', () => {
  const result = line => ({ messages: [{ ruleId: 'test-rule', severity: 2, message: 'unsafe', line }] });
  const before = fingerprints(result(1), 'old();');
  const moved = fingerprints(result(2), '// comment\nold();');
  assert.equal(novel(moved, before).length, 0);
  assert.equal(novel([...moved, ...moved], before).length, 1);
  assert.equal(novel(fingerprints(result(1), 'new();'), before).length, 1);
});

test('mutation diagnostics escape control characters and omit sensitive filename patterns and file contents', () => {
  const before = {files: new Map([['removed.txt', 'old-hash']]), index: new Map([['staged.txt', 'old-index']])};
  const sensitive = 'fixture/' + 'x'.repeat(45);
  const after = {files: new Map([['one\ntwo', 'new-hash'], [sensitive, 'other-hash']]), index: new Map([['staged.txt', 'new-index']])};
  assert.deepEqual(mutationDetails(before, after), [
    'worktree added: "(redacted filename)"',
    'worktree added: "one\\ntwo"',
    'worktree removed: "removed.txt"',
    'index modified: "staged.txt"',
  ]);
  assert.deepEqual(mutationDetails(before, before), []);
});

test('Flutter quality gate attributes mutations to individual commands and still exits with failure', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'lugani-quality-mutation-'));
  const git = (...args) => execFileSync('git', args, {cwd: fixture, stdio: 'pipe'});
  const write = (name, source) => fs.writeFileSync(path.join(fixture, name), source);
  const cleanup = () => {
    const location = fs.realpathSync(fixture);
    if (path.dirname(location) !== fs.realpathSync(os.tmpdir()) || !path.basename(location).startsWith('lugani-quality-mutation-'))
      throw new Error('Unexpected temporary fixture path');
    fs.rmSync(location, {recursive: true, force: true});
  };
  try {
    git('init', '--quiet');
    for (const name of ['scripts', 'lingua_ai', 'bin']) fs.mkdirSync(path.join(fixture, name));
    fs.copyFileSync(path.join(__dirname, 'quality-check.cjs'), path.join(fixture, 'scripts', 'quality-check.cjs'));
    write('.gitignore', 'ignored.out\n');
    write('lingua_ai/modified.txt', 'original content\n');
    write('lingua_ai/removed.txt', 'original content\n');
    git('add', '--', '.gitignore', 'lingua_ai/modified.txt', 'lingua_ai/removed.txt');
    write('bin/commands.cjs', `
      const fs = require('node:fs');
      if (process.argv[2] === 'pub') {
        fs.writeFileSync('modified.txt', 'changed content marker\\n');
        fs.writeFileSync('ignored.out', 'generated content marker\\n');
      } else if (process.argv[2] === 'test') {
        fs.writeFileSync('added.txt', 'new content marker\\n');
      } else if (process.argv[2] === 'analyze') {
        fs.unlinkSync('removed.txt');
      }
    `);
    const win = process.platform === 'win32';
    const launcher = path.join('bin', win ? 'flutter.bat' : 'flutter');
    write(launcher, win
      ? '@echo off\r\n"%LUGANI_TEST_NODE%" "%~dp0commands.cjs" %*\r\n'
      : '#!/bin/sh\nexec "$LUGANI_TEST_NODE" "$(dirname "$0")/commands.cjs" "$@"\n');
    if (!win) fs.chmodSync(path.join(fixture, launcher), 0o755);
    const result = spawnSync(process.execPath, ['scripts/quality-check.cjs', 'flutter'], {
      cwd: fixture, encoding: 'utf8', timeout: 30000,
      env: {...process.env, PATH: path.join(fixture, 'bin') + path.delimiter + process.env.PATH,
        LUGANI_TEST_NODE: process.execPath},
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Flutter pub changed:\s+worktree modified: "lingua_ai\/modified.txt"/);
    assert.match(result.stderr, /Flutter test changed:\s+worktree added: "lingua_ai\/added.txt"/);
    assert.match(result.stderr, /Flutter analyze changed:\s+worktree removed: "lingua_ai\/removed.txt"/);
    assert.match(result.stderr, /Quality checks mutated source\/index or left unignored artifacts/);
    assert.doesNotMatch(result.stderr, /content marker|ignored\.out/);
    assert.ok(fs.existsSync(path.join(fixture, 'lingua_ai', 'added.txt')));
  } finally {
    cleanup();
  }
});

test('new quality tooling and real DOM regression use read-only core ESLint checks', async () => {
  const { ESLint } = require('../lingua_ai_backend/node_modules/eslint');
  const js = require('../lingua_ai_backend/node_modules/@eslint/js');
  const globals = require('../lingua_ai_backend/node_modules/globals');
  const eslint = new ESLint({ overrideConfigFile: true, fix: false,
    overrideConfig: [js.configs.recommended, { languageOptions: { globals: { ...globals.node, ...globals.browser } } }] });
  const results = await eslint.lintFiles(['scripts/*.cjs', 'lingua_ai_web/test/react-runtime.test.cjs']);
  assert.equal(results.reduce((count, result) => count + result.errorCount + result.warningCount, 0), 0,
    JSON.stringify(results.flatMap(result => result.messages)));
});

test('historical lint tree is isolated and cleanup preserves current dependencies', () => {
  const { baselineTree } = require('./lint-ratchet.cjs');
  const { readFileSync, existsSync } = require('node:fs');
  const { resolve } = require('node:path');
  const fixture = baselineTree('backend'); const temporary = fixture.cwd;
  try {
    const old = readFileSync(resolve(temporary, 'src/config/runtime-config.ts'), 'utf8');
    assert.doesNotMatch(old, /CLIENT_PROTOCOL_POLICY/);
    assert.match(readFileSync(resolve(__dirname, '../lingua_ai_backend/src/config/runtime-config.ts'), 'utf8'), /CLIENT_PROTOCOL_POLICY/);
    assert.ok(existsSync(resolve(temporary, 'node_modules/typescript')));
  } finally { fixture.cleanup(); }
  assert.equal(existsSync(temporary), false);
  assert.ok(existsSync(resolve(__dirname, '../lingua_ai_backend/node_modules/typescript')));
});
