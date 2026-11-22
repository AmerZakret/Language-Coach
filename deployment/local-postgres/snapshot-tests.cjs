// LOCAL disposable validation only. Read-only host source -> verified tmpfs.
// No test substitution, timeout changes, environment endpoint or live data input.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
async function main() {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== "true" ||
    process.env.LC_LOCAL_STAGING !== "disposable-m6d-only"
  )
    throw Error("DISPOSABLE_SNAPSHOT_REQUIRED");
  const label = process.argv[2];
  if (!/^[a-z0-9-]+$/.test(label)) throw Error("LABEL_REFUSED");
  const source = "/workspace",
    target = fs.mkdtempSync("/tmp/lc-m6d-source-");
  const names = [];
  function list(relative) {
    const file = path.join(source, relative),
      stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw Error("SOURCE_SYMLINK_REFUSED");
    if (stat.isDirectory())
      for (const name of fs.readdirSync(file).sort()) {
        if (/^\.env(?:\.|$)/i.test(name)) continue;
        list(path.join(relative, name));
      }
    else if (stat.isFile()) names.push(relative);
    else throw Error("SOURCE_TYPE_REFUSED");
  }
  for (const relative of [
    "lingua_ai_backend/src",
    "lingua_ai_backend/migrations",
    "lingua_ai_backend/tsconfig.json",
    "lingua_ai_backend/package.json",
    "deployment/application-postgres",
    "deployment/staging/authority-schema.sql",
    "deployment/local-postgres",
  ])
    list(relative);
  if (
    process.env.LC_WP2_VALIDATION === "disposable-effects-only" &&
    process.env.WP2_ASR_BINDING
  )
    list("asr-source");
  const digest = (bytes) =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  const hashes = {};
  for (const name of names.sort()) {
    const bytes = fs.readFileSync(path.join(source, name));
    hashes[name] = digest(bytes);
    const destination = path.join(target, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    // Negative tests deliberately modify their own copied SQL fixtures. Keep
    // copy permissions compatible, and verify all original inputs after Jest.
    fs.writeFileSync(destination, bytes, { flag: "wx", mode: 0o644 });
  }
  for (const name of names)
    if (
      digest(fs.readFileSync(path.join(source, name))) !== hashes[name] ||
      digest(fs.readFileSync(path.join(target, name))) !== hashes[name]
    )
      throw Error("SOURCE_CHANGED_DURING_SNAPSHOT");
  fs.writeFileSync(
    "/results/" + label + "-source.json",
    JSON.stringify(
      { format: "LC-M6D-VERIFIED-SOURCE-1", files: hashes },
      null,
      2,
    ),
    { flag: "wx" },
  );
  if (
    process.env.LC_WP2_VALIDATION !== undefined &&
    process.env.LC_WP2_VALIDATION !== "disposable-effects-only"
  )
    throw Error("UNSUPPORTED_SNAPSHOT_PROFILE");
  const selected =
    process.env.LC_WP2_VALIDATION === "disposable-effects-only"
      ? require("/workspace/deployment/application-postgres/jest.effects-validation.config.cjs")
      : require("/workspace/deployment/application-postgres/jest.cutover-validation.config.cjs");
  const config = {
    ...selected,
    rootDir: path.join(target, "lingua_ai_backend/src"),
  };
  // Workers inherit a local compiler config, rather than touching host mounts.
  process.env.TS_NODE_PROJECT = path.join(
    target,
    "lingua_ai_backend/tsconfig.json",
  );
  process.chdir(path.join(target, "lingua_ai_backend"));
  const result = require("node:child_process").spawnSync(
    process.execPath,
    [
      "/opt/m3a/node_modules/jest/bin/jest.js",
      "--runInBand",
      "--config",
      JSON.stringify(config),
      "--json",
      "--outputFile",
      "/results/" + label + ".json",
      ...process.argv.slice(3),
    ],
    { cwd: process.cwd(), env: process.env, stdio: "inherit" },
  );
  for (const name of names)
    if (
      digest(fs.readFileSync(path.join(source, name))) !== hashes[name] ||
      digest(fs.readFileSync(path.join(target, name))) !== hashes[name]
    )
      throw Error("SOURCE_CHANGED_DURING_TESTS");
  fs.writeFileSync(
    "/results/" + label + "-source-verified.json",
    JSON.stringify({ unchanged: true, files: names.length }),
    { flag: "wx" },
  );
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
main().catch(() => {
  console.error("LOCAL_SOURCE_SNAPSHOT_FAILED");
  process.exitCode = 1;
});
