'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const root = path.resolve(__dirname, '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, '.security/gitleaks-lock.json'), 'utf8'));
const platform = `${process.platform}-${process.arch}`;
const cache = path.join(root, '.secret-tools', `gitleaks-${lock.version}`, platform);
const executable = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const requireTrue = value => { if (!value) throw new Error('Secret scanner tool integrity check failed.'); };
function extractBinary(archive, file) {
  const expectedName = file.includes('_windows_') ? 'gitleaks.exe' : 'gitleaks';
  if (file.endsWith('.zip')) {
    let end = archive.length - 22;
    while (end >= Math.max(0, archive.length - 65557) && archive.readUInt32LE(end) !== 0x06054b50) end--;
    requireTrue(end >= 0);
    let offset = archive.readUInt32LE(end + 16);
    for (let index = 0; index < archive.readUInt16LE(end + 10); index++) {
      requireTrue(archive.readUInt32LE(offset) === 0x02014b50);
      const size = archive.readUInt32LE(offset + 20), nameLength = archive.readUInt16LE(offset + 28);
      const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
      if (name === expectedName) {
        const local = archive.readUInt32LE(offset + 42);
        requireTrue(archive.readUInt32LE(local) === 0x04034b50);
        const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
        const packed = archive.subarray(start, start + size), method = archive.readUInt16LE(offset + 10);
        requireTrue(method === 0 || method === 8);
        return method === 8 ? zlib.inflateRawSync(packed, { maxOutputLength: 64 * 1024 * 1024 }) : packed;
      }
      offset += 46 + nameLength + archive.readUInt16LE(offset + 30) + archive.readUInt16LE(offset + 32);
    }
  } else {
    const tar = zlib.gunzipSync(archive, { maxOutputLength: 64 * 1024 * 1024 });
    for (let offset = 0; offset + 512 <= tar.length;) {
      const name = tar.subarray(offset, offset + 100).toString('utf8').split('\0')[0];
      const size = parseInt(tar.subarray(offset + 124, offset + 136).toString('ascii').replace(/\0/g, '').trim() || '0', 8);
      requireTrue(Number.isSafeInteger(size) && size >= 0 && offset + 512 + size <= tar.length);
      if (name === expectedName) return tar.subarray(offset + 512, offset + 512 + size);
      offset += 512 + Math.ceil(size / 512) * 512;
    }
  }
  throw new Error('Pinned scanner archive has no expected executable.');
}
function checkedArchive(archive) {
  const asset = lock.assets[platform];
  requireTrue(asset && archive.length < 64 * 1024 * 1024 && sha256(archive) === asset.sha256);
  return extractBinary(archive, asset.file);
}
function noLinks() {
  for (const directory of [path.join(root, '.secret-tools'), path.dirname(cache), cache, path.join(cache, 'archive'), path.join(cache, executable)]) {
    if (fs.existsSync(directory)) requireTrue(!fs.lstatSync(directory).isSymbolicLink());
  }
}
function toolPath() {
  noLinks();
  const binary = checkedArchive(fs.readFileSync(path.join(cache, 'archive'))), target = path.join(cache, executable);
  requireTrue(!fs.lstatSync(target).isSymbolicLink() && sha256(fs.readFileSync(target)) === sha256(binary));
  return target;
}
async function install() {
  const asset = lock.assets[platform]; requireTrue(asset);
  noLinks();
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  let archive;
  if (fs.existsSync(path.join(cache, 'archive'))) archive = fs.readFileSync(path.join(cache, 'archive'));
  else {
    const url = `https://github.com/${lock.repository}/releases/download/v${lock.version}/${asset.file}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
    requireTrue(response.ok && new URL(response.url).protocol === 'https:' && ['github.com', 'release-assets.githubusercontent.com'].includes(new URL(response.url).hostname));
    archive = Buffer.from(await response.arrayBuffer());
  }
  const binary = checkedArchive(archive);
  if (!fs.existsSync(path.join(cache, 'archive'))) fs.writeFileSync(path.join(cache, 'archive'), archive, { mode: 0o600, flag: 'wx' });
  if (!fs.existsSync(path.join(cache, executable))) fs.writeFileSync(path.join(cache, executable), binary, { mode: 0o700, flag: 'wx' });
  fs.chmodSync(path.join(cache, executable), 0o700);
  toolPath();
  console.log(`Pinned Gitleaks ${lock.version} installed in the ignored repository cache; scanning is offline.`);
}
if (require.main === module) {
  if (process.argv[2] !== 'install') { console.error('Usage: node scripts/secret-tool.cjs install'); process.exitCode = 2; }
  else install().catch(() => { console.error('Scanner installation failed; raw network/path diagnostics suppressed.'); process.exitCode = 2; });
}
module.exports = { toolPath, extractBinary, checkedArchive, sha256, lock };
