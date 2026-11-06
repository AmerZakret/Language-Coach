'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { toolPath } = require('./secret-tool.cjs');
function install(cwd) {
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const configured = require('node:child_process').spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (![0, 1].includes(configured.status) || configured.stdout.trim()) throw new Error('Existing hooks configuration requires manual integration.');
  toolPath();
  const root = git(['rev-parse', '--show-toplevel']);
  const target = path.resolve(root, git(['rev-parse', '--git-path', 'hooks']));
  const names = ['pre-commit', 'pre-push'];
  const desired = new Map(names.map(name => [name, fs.readFileSync(path.join(__dirname, '../.githooks', name), 'utf8').replace(/\r\n/g, '\n')]));
  // Refuse all conflicts before writing any hook. Never replace existing hooks
  // or change local/global Git configuration. Setup is an explicit user action.
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new Error('Hook directory is a link; manual integration required.');
  for (const name of names) {
    const file = path.join(target, name);
    if (fs.existsSync(file) && (fs.lstatSync(file).isSymbolicLink() || fs.readFileSync(file, 'utf8') !== desired.get(name))) throw new Error('Existing hook requires manual integration.');
  }
  fs.mkdirSync(target, { recursive: true });
  for (const name of names) {
    const file = path.join(target, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, desired.get(name), { mode: 0o755, flag: 'wx' });
    fs.chmodSync(file, 0o755);
  }
  return { status: 'READY', hooks: names, gitConfigurationChanged: false };
}
if (require.main === module) { try { console.log(JSON.stringify(install(process.cwd()))); } catch { console.error('Hook setup blocked; pinned tool missing or existing hook/configuration needs manual integration. Raw details suppressed.'); process.exitCode = 2; } }
module.exports = { install };
