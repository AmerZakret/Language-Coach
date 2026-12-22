'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { toolPath } = require('./secret-tool.cjs');
const toolRoot = path.resolve(__dirname, '..');
const MAX_BYTES = 16 * 1024 * 1024;
const REVIEWED_COMMIT = '70d330b9039c615432a21646258f123bd57580e7';
const safeEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:PATH|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(name)));
function git(cwd, args, input, env = process.env) {
  try { return execFileSync('git', ['--no-replace-objects', '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', ...args], { cwd, env, input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 64 * 1024 * 1024 }); }
  catch { throw new Error('Git scan input unavailable; raw diagnostics suppressed.'); }
}
const gitText = (cwd, args) => git(cwd, args).toString('utf8').trim();
function resolveCommit(cwd, ref) {
  if (typeof ref !== 'string' || !ref || ref.includes('\0')) throw new Error('A valid commit reference is required.');
  const value = gitText(cwd, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']);
  if (!/^[a-f0-9]{40,64}$/.test(value)) throw new Error('Invalid resolved commit.');
  return value;
}
function canonical(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error('Scan input exceeds the 16 MiB per-file bound; review required.');
  if (bytes[0] === 255 && bytes[1] === 254) return bytes.subarray(2).toString('utf16le').replace(/\r\n/g, '\n');
  if (bytes[0] === 254 && bytes[1] === 255) return Buffer.from(bytes.subarray(2)).swap16().toString('utf16le').replace(/\r\n/g, '\n');
  // NULs must not make a credential-bearing file invisible to the engine.
  if (bytes.includes(0)) return bytes.toString('latin1').replace(/\0/g, '\n');
  return bytes.toString('utf8').replace(/\r\n/g, '\n');
}
function objectId(bytes) { return crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'); }
function sensitivePath(name) {
  const base = path.posix.basename(name);
  return (/^\.env(?:\.|$)/i.test(base) && !/\.example$/i.test(base)) || /\.(?:p12|pfx|jks|keystore|key)$/i.test(base) || /^(?:id_rsa|id_ed25519)$/i.test(base);
}
function isPasswordLabel(value, name, match) {
  if (match[1] !== 'password' || match[2] !== "'" || !['Password', 'Şifre'].includes(match[3])) return false;
  const dictionary = {
    'lingua_ai/lib/core/localization/app_strings.dart': {
      start: "  static const Map<String, Map<String, String>> strings = {",
      end: '  };', indent: '    ', quote: "'",
    },
    'lingua_ai_web/src/context/LanguageContext.tsx': {
      start: 'const translations: Record<InterfaceLanguage, Record<string, string>> = {',
      end: '};', indent: '  ', quote: '',
    },
  }[name];
  if (!dictionary) return false;
  const { start, end, indent, quote } = dictionary;
  const locale = match[3] === 'Password' ? 'en' : 'tr';
  const label = `${indent}  ${quote}password${quote}: '${match[3]}',`;
  const index = match.index + match[0].indexOf('password');
  const lines = value.split('\n');
  const line = value.slice(0, index).split('\n').length - 1;
  const mapStart = lines.indexOf(start);
  const mapEnd = lines.indexOf(end, mapStart + 1);
  const localeStart = lines.indexOf(`${indent}${quote}${locale}${quote}: {`, mapStart + 1);
  const localeEnd = lines.findIndex((entry, i) =>
    i > localeStart && (entry === `${indent}},` || entry === `${indent}}`));
  return mapStart >= 0 && localeStart > mapStart && localeEnd < mapEnd &&
    line > localeStart && line < localeEnd && lines[line] === label &&
    lines.indexOf(label, localeStart + 1) === lines.lastIndexOf(label, localeEnd - 1);
}
// Authentication UI identifiers that only look like credential assignments:
// copy keys stored in a field-error map, and the show/hide label conditional
// (whose first branch reads as a quoted object key). Every entry is bound to one
// file, exact full lines and the enclosing structure; anything else is reported.
const AUTH_UI_CONTEXTS = {
  'lingua_ai_web/src/components/auth/authValidation.ts': {
    kind: 'validation', quote: '"',
    once: ['export type FieldErrors = Partial<Record<Field, WelcomeCopyKey>>;'],
    start: 'export function validateAuthInput(mode: "login" | "register", values: { name: string; email: string; password: string }): FieldErrors {',
    declaration: '  const errors: FieldErrors = {};',
    entries: [
      ['passwordRequired', (code, quote) => [`  if (!values.password) errors.password = ${quote}${code}${quote};`]],
      ['passwordLong', (code, quote) => [`  else if (values.password.length > 128) errors.password = ${quote}${code}${quote};`]],
      ['passwordShort', (code, quote) => [`  else if (mode === "register" && values.password.length < 6) errors.password = ${quote}${code}${quote};`]],
    ],
  },
  'lingua_ai/lib/screens/welcome/entry_flow.dart': {
    kind: 'validation', quote: "'",
    once: [],
    start: 'Map<String, String> validateAuthInput(',
    declaration: '  final errors = <String, String>{};',
    entries: [
      ['passwordRequired', (code, quote) => ['  if (password.isEmpty) {', `    errors['password'] = ${quote}${code}${quote};`]],
      ['passwordLong', (code, quote) => ['  } else if (password.length > 128) {', `    errors['password'] = ${quote}${code}${quote};`]],
      ['passwordShort', (code, quote) => ['  } else if (register && password.length < 6) {', `    errors['password'] = ${quote}${code}${quote};`]],
    ],
  },
  'lingua_ai_web/src/components/auth/AuthPage.tsx': {
    kind: 'visibility-label',
    block: (hide, show) => [
      '                <button type="button" className="auth-reveal" onClick={() => setShowPassword(!showPassword)}',
      '                  aria-pressed={showPassword} aria-controls="auth-password"',
      `                  aria-label={c(showPassword ? "${hide}" : "${show}")}>`,
    ],
  },
  'lingua_ai/lib/widgets/lugani_auth_form.dart': {
    kind: 'visibility-label',
    block: (hide, show) => [
      '        suffixIcon: password',
      '            ? IconButton(',
      `                tooltip: welcomeCopy(_visible ? '${hide}' : '${show}'),`,
    ],
  },
};
function isAuthUiIdentifier(value, name, match) {
  const context = Object.hasOwn(AUTH_UI_CONTEXTS, name) ? AUTH_UI_CONTEXTS[name] : undefined;
  if (!context) return false;
  const lines = value.split('\n');
  const line = value.slice(0, match.index + match[0].indexOf(match[1])).split('\n').length - 1;
  const only = text => lines.indexOf(text) >= 0 && lines.indexOf(text) === lines.lastIndexOf(text);
  // The reviewed lines must end at the finding and occur once in the file.
  const endsHere = block => only(block.at(-1)) &&
    block.every((text, offset) => lines[line - block.length + 1 + offset] === text);
  if (context.kind === 'visibility-label') {
    return match[1] === 'hidePassword' && match[3] === 'showPassword' && endsHere(context.block(match[1], match[3]));
  }
  const entry = context.entries.find(([code]) => code === match[3]);
  if (match[1] !== 'password' || !entry || ![...context.once, context.start, context.declaration].every(only)) return false;
  const start = lines.indexOf(context.start), end = lines.indexOf('}', start + 1);
  const declaration = lines.indexOf(context.declaration);
  return start < declaration && declaration < line && line < end && endsHere(entry[1](entry[0], context.quote));
}
function genericFindings(value, name, depth = 0, budget = { remaining: MAX_BYTES }) {
  const found = [];
  const add = (rule, index) => found.push({ rule, line: value.slice(0, index).split('\n').length });
  const template = (candidate, delimiter = '') => {
    const body = candidate.replace(/^Bearer\s+/, '');
    const braces = /^\$\{([^\r\n]+)\}$/.exec(body);
    const expression = braces?.[1].trim();
    const bracedReference = !!expression && /^[A-Za-z_$]/.test(expression) && !/^(?:true|false|null|undefined|NaN|Infinity)\b/.test(expression);
    const dollarReference = /^\$[a-zA-Z_]\w*(?:\.\w+)*$/.test(body);
    // Compose's required substitution has no fallback value or free-form message.
    if (depth === 0 && name === 'deployment/staging/compose.json' && delimiter === '"' &&
        /^\$\{STAGING_[A-Z][A-Z0-9_]*:\?\}$/.test(candidate)) return true;
    const reference = bracedReference || dollarReference;
    const documentation = /(?:\.md|\.example)$/i.test(name);
    const languageReference = (delimiter === '`' && bracedReference) || (name.endsWith('.dart') && reference);
    return (reference && (documentation || languageReference)) || (documentation && /^<[A-Z_ -]+>$/.test(candidate)) || (/\.example$/.test(name) && /^(?:CHANGE_ME(?:_[A-Z_]+)?|REPLACE_ME|your_[a-z_]+)$/.test(candidate));
  };
  const patterns = [
    ['credential-uri', /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?):\/\/[^\s'"`<>/@]+:[^\s'"`<>@]+@[^\s'"`<>]+/gi],
    ['private-key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/g],
    ['jwt-token', /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g],
  ];
  for (const [rule, regex] of patterns) for (const match of value.matchAll(regex)) add(rule, match.index);
  const environmentNames = '(?:[A-Z][A-Z0-9_]*_)?(?:SECRET|PASSWORD|TOKEN|API_KEY|ACCESS_KEY|SIGNING_KEY|PRIVATE_KEY|HMAC_KEY)(?:_[A-Z0-9]+)*';
  const names = '(?:' + environmentNames + '|passwordHash|password|secret|token|apiKey|accessToken|secretAccessKey|secretOrKey|jwtSecret|jwt_secret|signingKey|jwtKey|hmacKey|authorization|Authorization|[a-z]\\w*(?:Secret|Password|Token|ApiKey|AccessKey|HmacKey))';
  const prefix = '(?:^|[\\s{,;.(\\[])[\\x22\\x27]?(' + names + ')[\\x22\\x27]?(?:\\s*\\])?(?:\\s*:\\s*(?:string|String))?\\s*[:=]\\s*';
  const quoted = new RegExp(prefix + '([\\x22\\x27\\x60])((?:(?!\\2)[\\s\\S])+)\\2', 'gm');
  for (const match of value.matchAll(quoted)) {
    if (depth === 0 && (isPasswordLabel(value, name, match) || isAuthUiIdentifier(value, name, match))) continue;
    if (!template(match[3], match[2])) add(/JWT|signing|secretOrKey/i.test(match[1]) ? 'jwt-signing-secret' : 'generic-credential', match.index);
  }
  const triple = new RegExp(prefix + '([\\x22]{3}|[\\x27]{3})([\\s\\S]+?)\\2', 'gm');
  for (const match of value.matchAll(triple)) if (match[3].trim() && !template(match[3])) add(/JWT|signing|secretOrKey/i.test(match[1]) ? 'jwt-signing-secret' : 'generic-credential', match.index);
  const env = new RegExp('^[ \\t]*(?:export[ \\t]+)?(' + environmentNames + ')[ \\t]*=[ \\t]*([^\\r\\n#]+)', 'gm');
  for (const match of value.matchAll(env)) {
    const candidate = match[2].trim();
    if (candidate && !/^["'`]/.test(candidate) && !template(candidate)) add(/JWT/i.test(match[1]) ? 'jwt-signing-secret' : 'generic-credential', match.index);
  }
  const fallback = /\bJWT_SECRET['"]\s*\)\s*(?:\|\||\?\?)\s*(['"])([^'"\r\n]+)\1/g;
  for (const match of value.matchAll(fallback)) add('jwt-signing-secret', match.index);
  // Apply generic rules to bounded encoded literals as well as provider rules.
  // Only losslessly valid Base64/base64url tokens are decoded. The originating
  // line is retained; decoded values never enter reports or exception files.
  if (depth < 3) for (const match of value.matchAll(/[A-Za-z0-9+/_-]{16,}={0,2}/g)) {
    const encoded = match[0].replace(/-/g, '+').replace(/_/g, '/');
    if (encoded.length % 4 === 1) continue;
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) continue;
    budget.remaining -= bytes.length;
    if (budget.remaining < 0) throw new Error('Decoded credential scan exceeds its bounded budget.');
    const decoded = canonical(bytes);
    for (const hit of genericFindings(decoded, name, depth + 1, budget)) add('encoded-' + hit.rule, match.index);
  }
  return found;
}
function parseProviderReport(result) {
  if (result.error || result.signal || ![0, 23].includes(result.status) || typeof result.stdout !== 'string' || !result.stdout.trim()) throw new Error('Pinned provider scanner failed; raw diagnostics suppressed.');
  let rows;
  try { rows = JSON.parse(result.stdout); } catch { throw new Error('Provider scanner returned invalid output; raw diagnostics suppressed.'); }
  if (!Array.isArray(rows) || (result.status === 23) !== (rows.length > 0)) throw new Error('Provider scanner returned an inconsistent report.');
  return rows.map(row => {
    if (!/^[a-zA-Z0-9_-]+$/.test(row.RuleID) || !Number.isSafeInteger(row.StartLine) || row.StartLine < 1) throw new Error('Provider finding metadata invalid.');
    return { rule: 'gitleaks-' + row.RuleID, line: row.StartLine };
  });
}
function providerFindings(value) {
  const result = spawnSync(toolPath(), ['stdin', '--config', path.join(toolRoot, '.security/gitleaks.toml'), '--ignore-gitleaks-allow', '--gitleaks-ignore-path', os.devNull, '--redact=100', '--no-banner', '--no-color', '--log-level=error', '--max-decode-depth=3', '--timeout=30', '--exit-code=23', '--report-format=json', '--report-path=-'], { cwd: toolRoot, env: safeEnv(), input: value, encoding: 'utf8', timeout: 35000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return parseProviderReport(result);
}
function validatePolicy(cwd, policy) {
  if (policy.schema !== 1 || policy.reviewedCommit !== REVIEWED_COMMIT || !Array.isArray(policy.fixtures) || !Array.isArray(policy.historical)) throw new Error('Invalid secret-scan policy.');
  resolveCommit(cwd, policy.reviewedCommit);
  const tree = new Map(git(cwd, ['ls-tree', '-r', '-z', policy.reviewedCommit]).toString('utf8').split('\0').filter(Boolean).map(record => { const [meta, name] = record.split('\t'); return [name, meta.split(' ')[2]]; }));
  for (const entry of policy.fixtures) if (tree.get(entry.path) !== entry.blob || !Array.isArray(entry.findings) || !entry.reason) throw new Error('Fixture exception is not anchored in the reviewed tree.');
  for (const entry of policy.historical) {
    if (resolveCommit(cwd, entry.commit) !== entry.commit || gitText(cwd, ['rev-parse', entry.commit + ':' + entry.path]) !== entry.blob || !entry.reason) throw new Error('Historical baseline identity is invalid.');
    git(cwd, ['merge-base', '--is-ancestor', entry.commit, policy.reviewedCommit]);
  }
  return policy;
}
function loadPolicy(cwd) { return validatePolicy(cwd, JSON.parse(fs.readFileSync(path.join(toolRoot, '.security/secret-policy.json'), 'utf8'))); }
function scanRecords(records, policy, provider = providerFindings) {
  const findings = [], prepared = [], historical = [];
  let exceptions = 0, binary = 0;
  for (const record of records) {
    if (record.scope === 'history' && policy.historical.some(entry => entry.commit === record.commit && entry.path === record.path && entry.blob === record.blob)) { historical.push({ path: record.path, commit: record.commit }); continue; }
    if (sensitivePath(record.path)) findings.push({ path: record.path, rule: 'sensitive-config-path', line: 1, ...(record.commit ? { commit: record.commit } : {}) });
    if (record.bytes.includes(0)) binary++;
    const value = canonical(record.bytes);
    prepared.push({ ...record, value, canonicalBlob: objectId(Buffer.from(value)), local: genericFindings(value, record.path) });
  }
  // Batch source through stdin only. No credential-bearing copy/report is made.
  for (let start = 0; start < prepared.length;) {
    let value = '', lines = 1; const spans = [];
    while (start < prepared.length && (!spans.length || Buffer.byteLength(value) + Buffer.byteLength(prepared[start].value) < MAX_BYTES)) {
      const record = prepared[start++], count = record.value.split('\n').length;
      spans.push({ record, first: lines, last: lines + count - 1 });
      value += record.value + '\n// SECURITY_SCAN_FILE_BOUNDARY\n'; lines += count + 1;
    }
    for (const hit of provider(value)) {
      const span = spans.find(item => hit.line >= item.first && hit.line <= item.last);
      if (!span) throw new Error('Provider finding crossed a file boundary.');
      span.record.local.push({ rule: hit.rule, line: hit.line - span.first + 1 });
    }
  }
  for (const record of prepared) {
    const fixture = policy.fixtures.find(entry => entry.path === record.path && entry.blob === record.canonicalBlob);
    const unique = [...new Map(record.local.map(hit => [`${hit.rule}:${hit.line}`, hit])).values()];
    for (const hit of unique) {
      if (fixture?.findings.some(allowed => allowed.rule === hit.rule && allowed.line === hit.line)) { exceptions++; continue; }
      findings.push({ path: record.path, rule: hit.rule, line: hit.line, ...(record.commit ? { commit: record.commit } : {}) });
    }
  }
  return { findings, records: records.length, text: prepared.length, binary, fixtureExceptions: exceptions, historicalExceptions: historical };
}
function currentRecords(cwd, includeUntracked = false) {
  const args = ['ls-files', '-z', '--cached', ...(includeUntracked ? ['--others', '--exclude-standard'] : [])];
  return [...new Set(git(cwd, args).toString('utf8').split('\0').filter(Boolean))].flatMap(name => {
    const target = path.resolve(cwd, name);
    if (!fs.existsSync(target)) return [];
    const stat = fs.lstatSync(target);
    return [{ path: name, scope: 'current', bytes: stat.isSymbolicLink() ? Buffer.from(fs.readlinkSync(target)) : fs.readFileSync(target) }];
  });
}
function stagedRecords(cwd) {
  if (gitText(cwd, ['ls-files', '--unmerged'])) throw new Error('Resolve index conflicts before scanning.');
  const names = git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--cached', '--name-only', '--diff-filter=ACMRT', '-z']).toString('utf8').split('\0').filter(Boolean);
  return names.map(name => ({ path: name, scope: 'staged', bytes: git(cwd, ['show', ':' + name]) }));
}
function rangeRecords(cwd, base, tip, historical = []) {
  const first = resolveCommit(cwd, base), last = resolveCommit(cwd, tip);
  const commits = gitText(cwd, ['rev-list', '--reverse', last, '--not', first]).split('\n').filter(Boolean);
  const records = [];
  for (const commit of commits) {
    const names = [...new Set(git(cwd, ['diff-tree', '--no-ext-diff', '--no-textconv', '--root', '-m', '-r', '--no-commit-id', '--name-only', '--diff-filter=ACMRT', '-z', commit]).toString('utf8').split('\0').filter(Boolean))];
    for (const name of names) {
      const blob = gitText(cwd, ['rev-parse', commit + ':' + name]);
      const known = historical.some(entry => entry.commit === commit && entry.path === name && entry.blob === blob);
      records.push({ path: name, commit, scope: 'history', blob, bytes: known ? Buffer.alloc(0) : git(cwd, ['cat-file', 'blob', blob]) });
    }
    records.push({ path: '(commit message)', commit, scope: 'history', bytes: git(cwd, ['log', '-1', '--format=%B', commit]) });
  }
  return records;
}
function run(mode, options = {}) {
  const cwd = options.cwd || gitText(process.cwd(), ['rev-parse', '--show-toplevel']);
  const policy = options.policy || loadPolicy(cwd);
  let records;
  if (mode === 'staged') records = stagedRecords(cwd);
  else if (mode === 'current') records = currentRecords(cwd, options.includeUntracked);
  else if (mode === 'publication') records = rangeRecords(cwd, options.base || '@{upstream}', options.tip || 'HEAD', policy.historical);
  else if (mode === 'ci') {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const base = event.pull_request?.base?.sha || (/^[a-f0-9]{40,64}$/.test(event.before || '') && !/^0+$/.test(event.before) ? event.before : policy.reviewedCommit);
    records = [...currentRecords(cwd), ...rangeRecords(cwd, base, 'HEAD', policy.historical)];
  } else if (mode === 'pre-push') {
    records = [];
    for (const line of (options.input ?? fs.readFileSync(0, 'utf8')).trim().split('\n').filter(Boolean)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length !== 4 || ![parts[1], parts[3]].every(sha => /^[a-f0-9]{40,64}$/.test(sha))) throw new Error('Invalid negotiated push input.');
      if (/^0+$/.test(parts[1])) continue;
      const base = /^0+$/.test(parts[3]) ? policy.reviewedCommit : parts[3];
      // Scan each pushed tip tree, never only the currently checked-out branch.
      for (const entry of git(cwd, ['ls-tree', '-r', '-z', parts[1]]).toString('utf8').split('\0').filter(Boolean)) {
        const [meta, name] = entry.split('\t'); if (meta.split(' ')[1] !== 'blob') continue;
        records.push({ path: name, scope: 'publication-tip', bytes: git(cwd, ['cat-file', 'blob', meta.split(' ')[2]]) });
      }
      records.push(...rangeRecords(cwd, base, parts[1], policy.historical));
    }
  } else throw new Error('Use staged, current, publication, ci or pre-push.');
  return scanRecords(records, policy, options.provider);
}
function main(args) {
  const [mode, ...rest] = args; const options = {};
  for (let index = 0; index < rest.length; index++) {
    if (rest[index] === '--include-untracked') options.includeUntracked = true;
    else if (rest[index] === '--base' && rest[index + 1]) options.base = rest[++index];
    else if (rest[index] === '--tip' && rest[index + 1]) options.tip = rest[++index];
    else throw new Error('Invalid secret-scan option.');
  }
  const result = run(mode, options);
  // Deliberately exclude Match, Secret, fingerprint, snippets, supplied refs and
  // all subprocess errors. JSON escapes path control characters/annotations.
  const displayPath = name => [...name].some(character => character.codePointAt(0) < 32) || /:\/\/|(?:gh[pousr]_|AIza)|[A-Za-z0-9_+=]{40,}/.test(name) ? '(redacted filename)' : name;
  console.log(JSON.stringify({ status: result.findings.length ? 'FAIL' : 'PASS', mode, ...result, findings: result.findings.map(row => ({ ...row, path: displayPath(row.path) })), historicalExceptions: result.historicalExceptions.map(row => ({ ...row, path: displayPath(row.path) })) }));
  return result.findings.length ? 1 : 0;
}
if (require.main === module) { try { process.exitCode = main(process.argv.slice(2)); } catch { console.error('Secret scan BLOCKED; input, policy or pinned tool unavailable. Raw details suppressed.'); process.exitCode = 2; } }
module.exports = { genericFindings, providerFindings, parseProviderReport, scanRecords, run, git, resolveCommit, objectId, loadPolicy, validatePolicy, currentRecords, stagedRecords, rangeRecords, main };
