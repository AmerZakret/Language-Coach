'use strict';
const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const scan = require('./secret-scan.cjs');
const { checkedArchive, extractBinary, lock } = require('./secret-tool.cjs');
const { install } = require('./install-secret-hooks.cjs');
const root = path.resolve(__dirname, '..');
const fixtureParent = path.join(root, '.release-validation');
const fixtures = [];
after(() => {
  const parent = fs.realpathSync(fixtureParent);
  for (const directory of fixtures) {
    const resolved = fs.realpathSync(directory);
    if (path.dirname(resolved) !== parent || !/^secret-fixture-[A-Za-z0-9]{6}$/.test(path.basename(resolved))) {
      throw new Error('Unsafe scanner fixture cleanup path.');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
const projectIndexBefore = scan.git(root, ['ls-files', '--stage', '-z']);
const projectRefsBefore = scan.git(root, ['show-ref']);
const policy = () => ({ schema: 1, reviewedCommit: '', historical: [], fixtures: [] });
const noise = () => crypto.randomBytes(32).toString('base64url');
const assignment = (name, value) => name + '=' + value + '\n';
const record = (value, extra = {}) => ({ path: 'candidate.js', scope: 'current', bytes: Buffer.from(value), ...extra });
const blocked = (value, extra) => scan.scanRecords([record(value, extra)], policy()).findings.length > 0;
function fixture() {
  fs.mkdirSync(fixtureParent, { recursive: true });
  const cwd = fs.mkdtempSync(path.join(fixtureParent, 'secret-fixture-'));
  fixtures.push(cwd);
  const hooks = path.join(cwd, 'empty-hooks'); fs.mkdirSync(hooks);
  const config = path.join(cwd, 'empty.config'); fs.writeFileSync(config, '');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_|SECRET|TOKEN|PASSWORD|MONGODB_URI|API_KEY/.test(name)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config });
  const git = (args, input) => execFileSync('git', ['-c', 'core.hooksPath=' + hooks, '-c', 'user.name=Synthetic security fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd, env, input, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  git(['init', '--initial-branch=fixture', '--template=' + hooks]);
  fs.mkdirSync(path.join(cwd, '.git/hooks'), { recursive: true });
  // Read-only alternates expose reviewed object identities to CLI validation.
  // No project object/index/ref is written or historical secret blob copied.
  fs.writeFileSync(path.join(cwd, '.git/objects/info/alternates'), path.join(root, '.git/objects').replaceAll('\\', '/') + '\n');
  function commit(files, parents = []) {
    git(['read-tree', '--empty']);
    for (const [name, value] of Object.entries(files)) {
      const oid = git(['hash-object', '-w', '--stdin'], value);
      git(['update-index', '--add', '--cacheinfo', '100644,' + oid + ',' + name]);
    }
    return git(['commit-tree', git(['write-tree']), ...parents.flatMap(sha => ['-p', sha]), '-m', 'Synthetic scanner fixture']);
  }
  const base = commit({}); git(['update-ref', 'refs/heads/fixture', base]);
  return { cwd, git, commit, base, env };
}

test('generic signing values are rejected regardless of entropy or fixture path', () => {
  for (const value of [noise(), 'x']) {
    assert.equal(blocked(assignment('JWT_SECRET', value)), true);
    assert.equal(blocked(JSON.stringify({ JWT_SECRET: value }), { path: 'test/safe-looking.spec.ts' }), true);
    const bracket = 'process.env[' + JSON.stringify('JWT_SECRET') + '] = ' + JSON.stringify(value);
    assert.equal(blocked(bracket), true);
    assert.equal(blocked('const ' + ['JWT', '_SECRET'].join('') + ': string = ' + JSON.stringify(value)), true);
    for (const name of ['JWT_SIGNING_KEY', 'signingKey', 'jwtKey']) assert.equal(blocked(JSON.stringify({ [name]: value })), true);
  }
});
test('R2 journal HMAC keys are rejected in environment and literal configuration', () => {
  const name = 'EFFECT_JOURNAL_HMAC_KEY';
  const value = crypto.randomBytes(32).toString('hex');
  const findings = source => scan.genericFindings(source, 'candidate.js');
  for (const source of [
    assignment(name, value),
    JSON.stringify({ [name]: value }),
    JSON.stringify({ hmacKey: value }),
  ]) {
    assert.deepEqual(findings(source), [{ rule: 'generic-credential', line: 1 }]);
  }
  assert.deepEqual(scan.genericFindings(assignment(name, ''), '.env.r2.example'), []);
});
test('database password URIs and quoted generic credentials are blocked', () => {
  for (const protocol of ['mongodb', 'mongodb+srv', 'postgresql', 'postgres']) {
    const value = protocol + '://' + 'synthetic:' + noise() + '@db.example.invalid/test';
    assert.equal(blocked(value), true);
  }
  for (const name of ['password', 'apiKey', 'accessToken', 'secretOrKey', 'STAGING_JWT_SECRET']) assert.equal(blocked(JSON.stringify({ [name]: noise() })), true);
});
test('maintained provider rules reject unissued keys generated only in memory', () => {
  const google = ['AI', 'za'].join('') + noise().slice(0, 35);
  const github = ['gh', 'p_'].join('') + crypto.randomBytes(18).toString('hex');
  for (const value of [google, github]) assert.equal(scan.providerFindings(value).length > 0, true);
});
test('private key material and synthetic JWT tokens are rejected', () => {
  const header = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  assert.equal(blocked(header + '\n' + noise()), true);
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = part({ alg: 'HS256', typ: 'JWT' }) + '.' + part({ sub: 'synthetic-fixture' });
  const token = body + '.' + crypto.createHmac('sha256', noise()).update(body).digest('base64url');
  assert.equal(blocked(token), true);
});
test('ordinary documentation, injected keys and approved replacement templates pass', () => {
  const value = ['JWT_SECRET is supplied externally.', 'const x = process.env.JWT_SECRET;', assignment('JWT_SECRET', '<GENERATE_LOCALLY>'), 'Authorization: `Bearer ${token}`'].join('\n');
  assert.equal(blocked(value, { path: 'README.md' }), false);
  assert.equal(blocked(assignment('JWT_SECRET', 'CHANGE_ME'), { path: '.env.example' }), false);
  assert.equal(blocked(assignment('JWT_SECRET', 'CHANGE_ME'), { path: 'production.conf' }), true);
});
test('interpolation-looking signing strings in literal configuration are blocked', () => {
  const value = '$' + '{not_an_expanded_value}';
  assert.equal(blocked(JSON.stringify({ JWT_SECRET: value }), { path: 'production.json' }), true);
  const literal = 'process.env.' + ['JWT', '_SECRET'].join('') + ' = ' + JSON.stringify(value);
  assert.equal(blocked(literal), true);
});
test('template markers do not exempt literal constants or JavaScript dollar text', () => {
  const name = ['JWT', '_SECRET'].join(''), value = String.fromCharCode(120).repeat(2);
  const bodies = ['$' + 'notExpandedInJavaScript', '$' + '{' + JSON.stringify(value) + '}'];
  for (const body of bodies) assert.equal(blocked('const ' + name + ' = `' + body + '`;'), true);
  assert.equal(blocked('const ' + name + ' = `' + '$' + '{runtimeKey}' + '`;'), false);
});
test('only the exact English and Turkish labels in the two localization files are allowed', () => {
  const locations = [
    ['lingua_ai/lib/core/localization/app_strings.dart', '  static const Map<String, Map<String, String>> strings = {', '    ', "'"],
    ['lingua_ai_web/src/context/LanguageContext.tsx', 'const translations: Record<InterfaceLanguage, Record<string, string>> = {', '  ', ''],
  ];
  for (const [path, start, indent, quote] of locations) {
    for (const [locale, label] of [['en', 'Password'], ['tr', 'Şifre']]) {
      const line = `${indent}  ${quote}password${quote}: '${label}',`;
      const dictionary = entry => `${start}\n${indent}${quote}${locale}${quote}: {\n${entry}\n${indent}},\n${indent.slice(2)}};`;
      const source = dictionary(line);
      assert.equal(blocked(source, { path }), false);
      assert.equal(blocked(source, { path: path + '.txt' }), true);
      assert.equal(blocked(line, { path }), true);
      assert.equal(blocked(dictionary(line + ' // changed'), { path }), true);
      assert.equal(blocked(dictionary(line + '\n' + line), { path }), true);
      assert.equal(blocked(Buffer.from(source).toString('base64'), { path }), true);
    }
    for (const name of ['password', 'JWT_SECRET', 'R2_SECRET_ACCESS_KEY', 'HMAC_KEY', 'API_KEY']) {
      assert.equal(blocked(assignment(name, noise()), { path }), true);
    }
    const uri = ['mongo', 'db'].join('') + '://fixture:' + noise() + '@example.test/local';
    assert.equal(blocked(uri, { path }), true);
  }
});
const authUi = {
  web: 'lingua_ai_web/src/components/auth/authValidation.ts',
  flutter: 'lingua_ai/lib/screens/welcome/entry_flow.dart',
  webToggle: 'lingua_ai_web/src/components/auth/AuthPage.tsx',
  flutterToggle: 'lingua_ai/lib/widgets/lugani_auth_form.dart',
};
// Minimal copies of the reviewed structures. The web suite checks the real files.
const authSource = (name, q = name.endsWith('.dart') ? "'" : '"') => ({
  [authUi.web]: [
    'export type FieldErrors = Partial<Record<Field, WelcomeCopyKey>>;',
    'export function validateAuthInput(mode: "login" | "register", values: { name: string; email: string; password: string }): FieldErrors {',
    '  const errors: FieldErrors = {};',
    `  if (!values.password) errors.password = ${q}passwordRequired${q};`,
    `  else if (values.password.length > 128) errors.password = ${q}passwordLong${q};`,
    `  else if (mode === "register" && values.password.length < 6) errors.password = ${q}passwordShort${q};`,
    '  return errors;', '}', ''],
  [authUi.flutter]: [
    'Map<String, String> validateAuthInput(', '  AuthMode mode, {', '  required String password,', '}) {',
    '  final errors = <String, String>{};',
    '  if (password.isEmpty) {', `    errors['password'] = ${q}passwordRequired${q};`,
    '  } else if (password.length > 128) {', `    errors['password'] = ${q}passwordLong${q};`,
    '  } else if (register && password.length < 6) {', `    errors['password'] = ${q}passwordShort${q};`,
    '  }', '  return errors;', '}', ''],
  [authUi.webToggle]: [
    '                <button type="button" className="auth-reveal" onClick={() => setShowPassword(!showPassword)}',
    '                  aria-pressed={showPassword} aria-controls="auth-password"',
    `                  aria-label={c(showPassword ? ${q}hidePassword${q} : ${q}showPassword${q})}>`, ''],
  [authUi.flutterToggle]: [
    '        suffixIcon: password', '            ? IconButton(',
    `                tooltip: welcomeCopy(_visible ? ${q}hidePassword${q} : ${q}showPassword${q}),`, ''],
})[name].join('\n');
const swap = (source, from, to) => {
  assert.equal(source.split(from).length, 2, 'mutation target must occur exactly once: ' + from);
  return source.replace(from, () => to);
};
const local = (source, name) => scan.genericFindings(source, name);
test('authentication UI identifiers are accepted only in their reviewed files and structure', () => {
  for (const name of Object.values(authUi)) {
    const source = authSource(name);
    assert.deepEqual(local(source, name), []);
    assert.equal(blocked(source.replace(/\n/g, '\r\n'), { path: name }), false);
    for (const other of [name + '.txt', 'test/' + name, path.posix.basename(name), 'constructor', '__proto__']) {
      assert.equal(local(source, other).length > 0, true);
    }
  }
});
test('credential values in the reviewed authentication contexts are still reported', () => {
  for (const name of [authUi.web, authUi.flutter]) {
    const source = authSource(name);
    for (const code of ['passwordRequired', 'passwordLong', 'passwordShort']) {
      // Random, short, look-alike and misplaced-but-known values all fail.
      for (const value of [noise(), 'x', code + '1', 'passwordOther', code === 'passwordLong' ? 'passwordShort' : 'passwordLong']) {
        assert.equal(local(swap(source, code, value), name).length > 0, true, `${name} ${code}`);
      }
    }
  }
  for (const name of [authUi.webToggle, authUi.flutterToggle]) {
    const source = authSource(name);
    for (const value of [noise(), 'x', 'hidePassword']) assert.equal(local(swap(source, 'showPassword' + (name.endsWith('.tsx') ? '")' : "')"), value + (name.endsWith('.tsx') ? '")' : "')")), name).length > 0, true);
  }
});
test('unexpected structure around authentication identifiers is reported', () => {
  const changed = (name, from, to) => assert.equal(local(swap(authSource(name), from, to), name).length > 0, true, `${name}: ${from}`);
  // Declared type, map declaration, enclosing function and guarding condition.
  changed(authUi.web, 'Partial<Record<Field, WelcomeCopyKey>>;', 'Partial<Record<Field, string>>;');
  changed(authUi.web, '  const errors: FieldErrors = {};', '  const errors: any = {};');
  changed(authUi.web, 'export function validateAuthInput(', 'export function configure(');
  changed(authUi.web, 'values.password.length > 128', 'values.password.length > 1');
  changed(authUi.flutter, '  final errors = <String, String>{};', '  final errors = settings;');
  changed(authUi.flutter, 'Map<String, String> validateAuthInput(', 'Map<String, String> configure(');
  changed(authUi.flutter, 'password.length > 128', 'password.length > 1');
  changed(authUi.webToggle, 'className="auth-reveal"', 'className="other"');
  changed(authUi.flutterToggle, '            ? IconButton(', '            ? Text(');
  // Trailing content, duplicated lines, and lines moved outside the function.
  for (const [name, code] of [[authUi.web, 'passwordRequired'], [authUi.flutter, 'passwordRequired']]) {
    const source = authSource(name), line = source.split('\n').find(text => text.includes(code));
    assert.equal(local(swap(source, line, line + ' // changed'), name).length > 0, true);
    assert.equal(local(swap(source, line, line + '\n' + line), name).length > 0, true);
    assert.equal(local(swap(source, line + '\n', '') + '\n' + line + '\n', name).length > 0, true);
    assert.equal(local(line, name).length > 0, true);
  }
});
test('reviewed authentication and localization files gain no wider exemption', () => {
  const localization = ['lingua_ai/lib/core/localization/app_strings.dart', 'lingua_ai_web/src/context/LanguageContext.tsx',
    'lingua_ai_web/src/components/welcome/welcomeCopy.ts', 'lingua_ai/lib/screens/welcome/welcome_copy.dart'];
  const tests = ['lingua_ai_web/test/auth-onboarding.test.cjs', 'lingua_ai/test/welcome_onboarding_test.dart', 'lingua_ai/test/protocol_compatibility_test.dart'];
  const github = ['gh', 'p_'].join('') + crypto.randomBytes(18).toString('hex');
  for (const name of [...Object.values(authUi), ...localization, ...tests]) {
    const source = Object.values(authUi).includes(name) ? authSource(name) : 'ordinary content';
    assert.deepEqual(local(source, name), []);
    const additions = [...['password', 'token', 'apiKey', 'accessToken'].map(key => JSON.stringify({ [key]: noise() })),
      JSON.stringify(Object.fromEntries([['password', 'passwordShort']])), assignment('JWT_SECRET', noise())];
    for (const addition of additions) {
      assert.equal(local(source + '\n' + addition, name).length, 1, name);
      assert.equal(local(source + '\n' + Buffer.from(addition).toString('base64'), name).some(hit => hit.rule.startsWith('encoded-')), true, name);
    }
    // Provider findings are merged independently of contextual classification.
    assert.equal(scan.scanRecords([record(source, { path: name })], policy(), () => [{ rule: 'gitleaks-synthetic', line: 1 }]).findings.length, 1);
  }
  assert.equal(blocked(authSource(authUi.web) + '\n// ' + github, { path: authUi.web }), true);
  // An encoded copy of an accepted file has no reviewed structure.
  assert.equal(blocked(Buffer.from(authSource(authUi.web)).toString('base64'), { path: authUi.web }), true);
});
test('staged and publication scans reject altered authentication identifiers', () => {
  const f = fixture(), source = authSource(authUi.web);
  const good = f.commit({ [authUi.web]: source }, [f.base]);
  assert.equal(scan.run('staged', { cwd: f.cwd, policy: policy() }).findings.length, 0);
  assert.equal(scan.run('publication', { cwd: f.cwd, policy: policy(), base: f.base, tip: good }).findings.length, 0);
  const bad = f.commit({ [authUi.web]: swap(source, 'passwordShort', noise()) }, [good]);
  assert.equal(scan.run('staged', { cwd: f.cwd, policy: policy() }).findings.length > 0, true);
  const input = `refs/heads/other ${bad} refs/heads/other ${good}\n`;
  assert.equal(scan.run('publication', { cwd: f.cwd, policy: policy(), base: good, tip: bad }).findings.length > 0, true);
  assert.equal(scan.run('pre-push', { cwd: f.cwd, policy: policy(), input }).findings.length > 0, true);
});
test('gitleaks allow comments and arbitrary ignore files cannot suppress new secrets', () => {
  const value = assignment('JWT_SECRET', noise()) + '// gitleaks:allow\n';
  assert.equal(blocked(value), true);
});
test('NULs, UTF-16LE and UTF-16BE cannot hide signing credentials', () => {
  const value = assignment('JWT_SECRET', noise());
  const variants = [Buffer.concat([Buffer.from([0]), Buffer.from(value)]), Buffer.concat([Buffer.from([255, 254]), Buffer.from(value, 'utf16le')]), Buffer.concat([Buffer.from([254, 255]), Buffer.from(value, 'utf16le').swap16()])];
  for (const bytes of variants) assert.equal(scan.scanRecords([record('', { bytes })], policy()).findings.length > 0, true);
});
test('sensitive local config paths fail even if the body is empty', () => {
  assert.equal(blocked('', { path: '.env' }), true);
  assert.equal(blocked('', { path: 'signing.p12' }), true);
});
test('file size bounds fail closed instead of skipping oversized data', () => {
  assert.throws(() => scan.scanRecords([record('', { bytes: Buffer.alloc(16 * 1024 * 1024 + 1) })], policy()), /bound/);
});
test('multiline signing literals are rejected without an entropy threshold', () => {
  const name = ['JWT', '_SECRET'].join(''), value = String.fromCharCode(120).repeat(2);
  const forms = [
    'const ' + name + ' = `' + '\n' + value + '\n`;',
    name + ' = ' + '"'.repeat(3) + '\n' + value + '\n' + '"'.repeat(3),
    name + ' = ' + "'".repeat(3) + '\n' + value + '\n' + "'".repeat(3),
  ];
  for (const source of forms) assert.equal(blocked(source), true);
});
test('bounded Base64/base64url decoding also applies to generic signing assignments', () => {
  const text = assignment(['JWT', '_SECRET'].join(''), String.fromCharCode(120).repeat(2));
  for (const encoding of ['base64', 'base64url']) {
    let value = text;
    for (let depth = 0; depth < 3; depth++) {
      value = Buffer.from(value).toString(encoding);
      assert.equal(blocked(JSON.stringify({ configuration: value })), true);
    }
  }
});
test('fixture exceptions require exact path, full blob, rule and line', () => {
  const value = assignment('JWT_SECRET', noise()), bytes = Buffer.from(value);
  const hit = scan.genericFindings(value, 'candidate.js')[0];
  const allowed = { ...policy(), fixtures: [{ path: 'candidate.js', blob: scan.objectId(bytes), findings: [hit] }] };
  assert.equal(scan.scanRecords([record(value)], allowed, () => []).findings.length, 0);
  assert.equal(scan.scanRecords([record(value + '\n' + assignment('JWT_SECRET', noise()))], allowed, () => []).findings.length > 0, true);
  assert.equal(scan.scanRecords([record(value, { path: 'copy.js' })], allowed, () => []).findings.length > 0, true);
  assert.equal(scan.scanRecords([record('\n' + value)], allowed, () => []).findings.length > 0, true);
});
test('historical identity applies only to original commit/path/blob, never index/current', () => {
  const value = assignment('JWT_SECRET', noise()), blob = scan.objectId(Buffer.from(value)), original = 'a'.repeat(40);
  const allowed = { ...policy(), historical: [{ commit: original, path: 'candidate.js', blob }] };
  assert.equal(scan.scanRecords([record(value, { scope: 'history', commit: original, blob })], allowed).findings.length, 0);
  for (const scope of ['staged', 'current', 'publication-tip']) assert.equal(scan.scanRecords([record(value, { scope, commit: original, blob })], allowed).findings.length > 0, true);
  assert.equal(scan.scanRecords([record(value, { scope: 'history', commit: 'b'.repeat(40), blob })], allowed).findings.length > 0, true);
});
test('actual index is scanned even when working file was replaced with safe text', () => {
  const f = fixture(), value = assignment('JWT_SECRET', noise());
  f.commit({ 'candidate.js': value }, [f.base]);
  fs.writeFileSync(path.join(f.cwd, 'candidate.js'), 'ordinary documentation');
  assert.equal(scan.run('staged', { cwd: f.cwd, policy: policy() }).findings.length > 0, true);
});
test('deleted worktree files and renamed publication paths cannot hide index/history secrets', () => {
  const f = fixture(), value = assignment('JWT_SECRET', noise());
  const bad = f.commit({ 'old.js': value }, [f.base]);
  fs.writeFileSync(path.join(f.cwd, 'old.js'), value); fs.unlinkSync(path.join(f.cwd, 'old.js'));
  assert.equal(scan.run('staged', { cwd: f.cwd, policy: policy() }).findings.length > 0, true);
  const renamed = f.commit({ 'renamed.js': value }, [bad]);
  assert.equal(scan.run('publication', { cwd: f.cwd, policy: policy(), base: bad, tip: renamed }).findings.length > 0, true);
  const deleted = f.commit({}, [renamed]);
  assert.equal(scan.run('publication', { cwd: f.cwd, policy: policy(), base: f.base, tip: deleted }).findings.length > 0, true);
});
test('replacement objects cannot change the bytes inspected by staged or publication scans', () => {
  const f = fixture(), value = assignment('JWT_SECRET', noise());
  const bad = f.commit({ 'candidate.js': value }, [f.base]);
  const original = f.git(['rev-parse', bad + ':candidate.js']);
  const replacement = f.git(['hash-object', '-w', '--stdin'], 'ordinary documentation');
  f.git(['update-ref', 'refs/replace/' + original, replacement]);
  assert.equal(scan.run('staged', { cwd: f.cwd, policy: policy() }).findings.length > 0, true);
  assert.equal(scan.run('publication', { cwd: f.cwd, policy: policy(), base: f.base, tip: bad }).findings.length > 0, true);
});
test('real LF and CRLF checkouts preserve approved identities but still reject edits', () => {
  const f = fixture(), value = assignment('JWT_SECRET', noise()), blob = scan.objectId(Buffer.from(value));
  f.commit({ 'candidate.js': value }, [f.base]);
  const approved = scan.scanRecords([record(value)], policy()).findings.map(({ rule, line }) => ({ rule, line }));
  const allowed = { ...policy(), fixtures: [{ path: 'candidate.js', blob, findings: approved }] };
  for (const mode of ['true', 'false']) {
    f.git(['-c', 'core.autocrlf=' + mode, 'checkout-index', '--all', '--force']);
    const actual = fs.readFileSync(path.join(f.cwd, 'candidate.js'));
    assert.equal(actual.includes(Buffer.from('\r\n')), mode === 'true');
    assert.equal(scan.run('current', { cwd: f.cwd, policy: allowed }).findings.length, 0);
    fs.appendFileSync(path.join(f.cwd, 'candidate.js'), assignment('JWT_SECRET', noise()));
    assert.equal(scan.run('current', { cwd: f.cwd, policy: allowed }).findings.length > 0, true);
  }
});
test('publication catches introduce-then-remove credentials and merge changes', () => {
  const f = fixture(), secret = assignment('JWT_SECRET', noise());
  const introduced = f.commit({ 'candidate.js': secret }, [f.base]);
  const removed = f.commit({}, [introduced]);
  assert.equal(scan.run('publication', { cwd: f.cwd, policy: policy(), base: f.base, tip: removed }).findings.length > 0, true);
  const other = f.commit({}, [f.base]);
  const merge = f.commit({ 'candidate.js': secret }, [removed, other]);
  assert.equal(scan.run('publication', { cwd: f.cwd, policy: policy(), base: removed, tip: merge }).findings.length > 0, true);
});
test('pre-push scans every negotiated tip, including a branch not checked out', () => {
  const f = fixture(), bad = f.commit({ 'candidate.js': assignment('JWT_SECRET', noise()) }, [f.base]);
  const input = 'refs/heads/other ' + bad + ' refs/heads/other ' + f.base + '\n';
  assert.equal(scan.run('pre-push', { cwd: f.cwd, policy: policy(), input }).findings.length > 0, true);
  assert.equal(scan.run('pre-push', { cwd: f.cwd, policy: policy(), input: 'refs/heads/old ' + '0'.repeat(40) + ' refs/heads/old ' + f.base }).findings.length, 0);
});
test('new branch publication scans its full tip even if the reviewed range is empty', () => {
  const f = fixture(), bad = f.commit({ 'candidate.js': assignment('JWT_SECRET', noise()) });
  const ownPolicy = { ...policy(), reviewedCommit: bad };
  const input = 'refs/heads/new ' + bad + ' refs/heads/new ' + '0'.repeat(40);
  assert.equal(scan.run('pre-push', { cwd: f.cwd, policy: ownPolicy, input }).findings.length > 0, true);
});
test('CLI failure is redacted even with a malicious ignore file and secret filename', () => {
  const f = fixture(), key = noise(), providerKey = ['gh', 'p_'].join('') + crypto.randomBytes(18).toString('hex');
  const tip = f.commit({ [providerKey + '.txt']: assignment('JWT_SECRET', key) }, [f.base]);
  fs.writeFileSync(path.join(f.cwd, '.gitleaksignore'), '*\n');
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/secret-scan.cjs'), 'publication', '--base', f.base, '--tip', tip], { cwd: f.cwd, env: f.env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  for (const value of [key, providerKey]) assert.equal((result.stdout + result.stderr).includes(value), false);
});
test('invalid refs, malformed push input and missing provider tooling fail closed', () => {
  const f = fixture();
  assert.throws(() => scan.run('publication', { cwd: f.cwd, policy: policy(), base: '--all', tip: f.base }));
  assert.throws(() => scan.run('pre-push', { cwd: f.cwd, policy: policy(), input: 'invalid' }));
  assert.throws(() => scan.scanRecords([record('ordinary')], policy(), () => { throw new Error('tool missing'); }));
});
test('CLI tool execution failure returns a blocking code and redacts raw diagnostics', () => {
  const f = fixture(), key = noise(), tip = f.commit({ 'candidate.js': assignment('JWT_SECRET', key) }, [f.base]);
  const preload = path.join(f.cwd, 'fail-provider.cjs');
  fs.writeFileSync(preload, "const fs=require('node:fs');const original=fs.readFileSync;fs.readFileSync=function(name,...args){if(String(name).includes('.secret-tools'))throw Error('Synthetic scanner failure');return original.call(this,name,...args);};");
  const result = spawnSync(process.execPath, ['--require', preload, path.join(root, 'scripts/secret-scan.cjs'), 'publication', '--base', f.base, '--tip', tip], { cwd: f.cwd, env: f.env, encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal((result.stdout + result.stderr).includes(key), false);
  assert.equal((result.stdout + result.stderr).includes('Synthetic scanner failure'), false);
});
test('missing, malformed or inconsistent provider reports fail closed', () => {
  assert.equal(typeof scan.parseProviderReport, 'function');
  const row = { RuleID: 'synthetic-rule', StartLine: 1, Secret: noise() };
  for (const result of [
    { status: 0, stdout: '' }, { status: 23, stdout: '[]' },
    { status: 0, stdout: JSON.stringify([row]) }, { status: 23, stdout: 'invalid' },
    { status: 2, stdout: '[]' }, { status: 0, stdout: '[]', signal: 'SIGTERM' },
  ]) assert.throws(() => scan.parseProviderReport(result));
  const parsed = scan.parseProviderReport({ status: 23, stdout: JSON.stringify([row]) });
  assert.equal(JSON.stringify(parsed).includes(row.Secret), false);
});
test('tool archive substitution is rejected without running it', () => {
  assert.equal(lock.version, '8.30.1');
  assert.throws(() => checkedArchive(crypto.randomBytes(128)));
});
test('Linux/macOS tar extraction is in memory and selects only the named executable', () => {
  const content = Buffer.from('non-executable synthetic archive payload');
  const header = Buffer.alloc(512); header.write('gitleaks');
  header.write(content.length.toString(8).padStart(11, '0') + '\0', 124);
  const archive = require('node:zlib').gzipSync(Buffer.concat([header, content, Buffer.alloc(512 - content.length), Buffer.alloc(1024)]));
  assert.equal(extractBinary(archive, 'gitleaks_linux_x64.tar.gz').equals(content), true);
  assert.throws(() => extractBinary(archive, 'gitleaks_windows_x64.zip'));
});
test('CI scans push, PR, new-branch and dispatch ranges including removed leaks', () => {
  const f = fixture(), introduced = f.commit({ 'candidate.js': assignment('JWT_SECRET', noise()) }, [f.base]);
  const removed = f.commit({}, [introduced]); f.git(['update-ref', 'refs/heads/fixture', removed]);
  const eventPath = path.join(f.cwd, 'event.json'), previous = process.env.GITHUB_EVENT_PATH;
  try {
    process.env.GITHUB_EVENT_PATH = eventPath;
    for (const event of [{ before: f.base }, { pull_request: { base: { sha: f.base } } }, { before: '0'.repeat(40) }, {}]) {
      fs.writeFileSync(eventPath, JSON.stringify(event));
      assert.equal(scan.run('ci', { cwd: f.cwd, policy: { ...policy(), reviewedCommit: f.base } }).findings.length > 0, true);
    }
  } finally {
    if (previous === undefined) delete process.env.GITHUB_EVENT_PATH; else process.env.GITHUB_EVENT_PATH = previous;
  }
});
test('reviewed policy cannot be expanded to whitelist newly introduced fixture blobs', () => {
  const f = fixture(), key = noise(), value = assignment('JWT_SECRET', key);
  const blob = f.git(['hash-object', '-w', '--stdin'], value);
  // The real checked-in policy is validated against its immutable reviewed tree.
  const loaded = scan.loadPolicy(root);
  const altered = structuredClone(loaded);
  altered.fixtures.push({ path: 'README.md', blob, findings: [{ rule: 'jwt-signing-secret', line: 1 }], reason: 'Unapproved fixture' });
  assert.throws(() => scan.validatePolicy(f.cwd, altered));
  altered.reviewedCommit = f.base;
  assert.throws(() => scan.validatePolicy(f.cwd, altered));
  const tip = f.commit({ 'candidate.js': value }, [f.base]);
  const history = structuredClone(loaded);
  history.historical.push({ commit: tip, path: 'candidate.js', blob, reason: 'Unapproved historical exception' });
  assert.throws(() => scan.validatePolicy(f.cwd, history));
});
test('staging compose accepts required substitutions without defaults or literal messages', () => {
  const name = 'deployment/staging/compose.json';
  const value = '"JWT_SECRET": "${STAGING_JWT_SECRET:?}"';
  assert.deepEqual(scan.genericFindings(value, name), []);
  assert.equal(scan.genericFindings(value, 'other/compose.json').length, 1);
  assert.equal(scan.genericFindings(value.replace(':?', ':-' + noise()), name).length, 1);
  assert.equal(scan.genericFindings(value.replace(':?', ':?' + noise()), name).length, 1);
});
test('explicit hook installer is idempotent and does not change Git config', () => {
  const f = fixture(), before = fs.readFileSync(path.join(f.cwd, '.git/config'));
  assert.equal(install(f.cwd).status, 'READY');
  assert.equal(install(f.cwd).status, 'READY');
  assert.equal(fs.readFileSync(path.join(f.cwd, '.git/config')).equals(before), true);
  assert.match(fs.readFileSync(path.join(f.cwd, '.git/hooks/pre-commit'), 'utf8'), /secret-scan\.cjs.*staged/);
});
test('hook installer preserves conflicting hooks and configured hook paths', () => {
  const f = fixture(), hook = path.join(f.cwd, '.git/hooks/pre-commit');
  fs.writeFileSync(hook, 'existing hook');
  assert.throws(() => install(f.cwd));
  assert.equal(fs.readFileSync(hook, 'utf8'), 'existing hook');
  f.git(['config', 'core.hooksPath', 'somewhere']);
  assert.throws(() => install(f.cwd));
});
test('installed hooks actually reject staged and negotiated unpublished secrets', () => {
  const f = fixture(), value = assignment('JWT_SECRET', noise()), tip = f.commit({ 'candidate.js': value }, [f.base]);
  fs.symlinkSync(path.join(root, 'scripts'), path.join(f.cwd, 'scripts'), process.platform === 'win32' ? 'junction' : 'dir');
  install(f.cwd);
  const staged = spawnSync('git', ['hook', 'run', 'pre-commit'], { cwd: f.cwd, env: f.env, encoding: 'utf8' });
  assert.equal(staged.status, 1);
  const input = path.join(f.cwd, 'push-input');
  fs.writeFileSync(input, 'refs/heads/other ' + tip + ' refs/heads/other ' + f.base + '\n');
  const pushed = spawnSync('git', ['hook', 'run', '--to-stdin=' + input, 'pre-push'], { cwd: f.cwd, env: f.env, encoding: 'utf8' });
  assert.equal(pushed.status, 1);
});
test('workflow security gate is unconditional and all quality jobs depend on it', () => {
  const value = fs.readFileSync(path.join(root, '.github/workflows/quality.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(value, / {2}push:\s*\n {2}pull_request:\s*\n {2}workflow_dispatch:/);
  assert.match(value, / {2}secret-security:[\s\S]*?persist-credentials: false/);
  assert.match(value, /node scripts\/quality-check\.cjs security/);
  for (const name of ['backend', 'web', 'flutter', 'pronunciation', 'release-hygiene']) assert.equal(value.includes('  ' + name + ':\n    needs: secret-security'), true);
  assert.equal(/continue-on-error:|id-token:|contents: write|pull_request_target:/.test(value), false);
});
test('all synthetic Git/index/hook mutations remain outside the project repository', () => {
  assert.equal(scan.git(root, ['ls-files', '--stage', '-z']).equals(projectIndexBefore), true);
  assert.equal(scan.git(root, ['show-ref']).equals(projectRefsBefore), true);
});
