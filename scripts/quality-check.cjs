const { execFileSync, spawnSync } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const { readFileSync, existsSync } = require("node:fs");
const { resolve, join } = require("node:path");
const root = resolve(__dirname, "..");
const qualityBuildId = process.env.QUALITY_BUILD_ID || "quality-check";
if (!/^[A-Za-z0-9._-]{1,96}$/.test(qualityBuildId))
  throw new Error("QUALITY_BUILD_ID must be a bounded public identifier.");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const flutter = process.platform === "win32" ? "flutter.bat" : "flutter";
const git = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });
function snapshot(cwd = root) {
  const names = git([
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ], cwd).split("\0").filter(Boolean);
  const files = new Map();
  for (const name of names) {
    const file = join(cwd, name);
    if (existsSync(file)) {
      files.set(name, createHash("sha256").update(readFileSync(file)).digest("hex"));
    }
  }
  const index = new Map();
  for (const entry of git(["ls-files", "--stage", "-z"], cwd).split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const name = entry.slice(tab + 1);
    // Include modes, blob identities and any unmerged stages without reading staged content.
    index.set(name, (index.get(name) || "") + entry.slice(0, tab) + "\n");
  }
  return { files, index };
}
function mutationDetails(before, after) {
  const details = [];
  for (const [scope, previous, current] of [
    ["worktree", before.files, after.files],
    ["index", before.index, after.index],
  ]) {
    for (const name of [...new Set([...previous.keys(), ...current.keys()])].sort()) {
      if (previous.get(name) === current.get(name)) continue;
      const action = !previous.has(name) ? "added" : !current.has(name) ? "removed" : "modified";
      const display = /:\/\/|(?:gh[pousr]_|AIza)|[A-Za-z0-9_+=]{40,}/.test(name)
        ? "(redacted filename)" : name;
      details.push(`${scope} ${action}: ${JSON.stringify(display)}`);
    }
  }
  return details;
}
// Never pass inherited application credentials/configuration into quality checks.
const safeEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !/^(APPLICATION_PG_.*|APPLICATION_DATABASE_URL|OBJECT_STORAGE_.*|EFFECT_JOURNAL_.*|UPLOAD_STORAGE_BACKEND|UPLOAD_MIGRATION_STATE|TIMELINE_AUTHORITY_.*|AUTHORITY_.*|DEPLOYMENT_PROFILE|DATA_TIMELINE_ID|DATA_WRITE_MODE|CLIENT_PROTOCOL_POLICY|RELEASE_BUILD_ID|NODE_ENV|MONGODB_URI|JWT_SECRET|GEMINI_.*|AI_ENABLED|PRONUNCIATION_.*|WHISPER_.*|CORS_ORIGINS|UPLOAD_ROOT|VITE_.*|ALLOW_LOCAL_.*|TRUST_PROXY)$/.test(
        name,
      ),
  ),
);
// Keep disposable Mongo binaries in the ignored test dependency cache, not in
// a developer database directory. CI may download only this test server binary.
safeEnv.MONGOMS_DOWNLOAD_DIR ||= join(
  root,
  "lingua_ai_backend/node_modules/.cache/mongodb-memory-server",
);
function run(command, args, cwd = root, env = {}) {
  console.log(
    `\n> ${command} ${args.join(" ")} [${cwd === root ? "." : cwd.slice(root.length + 1)}]`,
  );
  // cmd.exe is needed only for fixed npm/flutter .cmd/.bat launchers on Windows.
  const result = spawnSync(command, args, {
    cwd,
    env: { ...safeEnv, ...env },
    stdio: "inherit",
    shell: process.platform === "win32" && /\.(cmd|bat)$/.test(command),
  });
  if (result.error || result.status !== 0)
    throw new Error(
      `Quality command failed (${result.status ?? result.error?.code}).`,
    );
}
const python =
  process.env.QUALITY_PYTHON ||
  (existsSync(
    join(root, "lingua_ai_pronunciation_service/venv/Scripts/python.exe"),
  )
    ? join(root, "lingua_ai_pronunciation_service/venv/Scripts/python.exe")
    : process.platform === "win32"
      ? "python"
      : "python3");
const jobs = {
  security() {
    run(process.execPath, ["--test", "scripts/secret-scan.test.cjs"]);
    run(process.execPath, [
      "scripts/secret-scan.cjs",
      "current",
      "--include-untracked",
    ]);
    if (process.env.GITHUB_ACTIONS === "true")
      run(process.execPath, ["scripts/secret-scan.cjs", "ci"]);
    else {
      const policy = JSON.parse(
        readFileSync(join(root, ".security/secret-policy.json"), "utf8"),
      );
      run(process.execPath, [
        "scripts/secret-scan.cjs",
        "publication",
        "--base",
        policy.reviewedCommit,
      ]);
    }
  },
  backend() {
    const cwd = join(root, "lingua_ai_backend");
    run(npm, ["run", "build"], cwd);
    run(npm, ["test"], cwd);
    run(npm, ["run", "test:e2e"], cwd);
    run(process.execPath, ["scripts/check-release-contract.cjs"]);
    run(process.execPath, ["scripts/lint-ratchet.cjs", "backend"]);
    run(process.execPath, ["scripts/check-release-artifacts.cjs", "backend"]);
  },
  web() {
    const cwd = join(root, "lingua_ai_web");
    run(npm, ["ls"], cwd);
    run(npm, ["test"], cwd);
    run(npm, ["run", "build"], cwd, {
      VITE_API_URL: "https://api.example.invalid",
      VITE_BUILD_ID: qualityBuildId,
    });
    run(process.execPath, ["scripts/check-release-contract.cjs"]);
    run(process.execPath, ["scripts/lint-ratchet.cjs", "web"]);
    run(process.execPath, ["scripts/check-release-artifacts.cjs", "web"]);
  },
  flutter() {
    const cwd = join(root, "lingua_ai");
    for (const args of [
      ["pub", "get", "--enforce-lockfile"],
      ["test", `--dart-define=BUILD_ID=${qualityBuildId}`],
      ["analyze"],
    ]) {
      const before = snapshot();
      try {
        run(flutter, args, cwd);
      } finally {
        const details = mutationDetails(before, snapshot());
        if (details.length) console.error(`Flutter ${args[0]} changed:\n${details.join("\n")}`);
      }
    }
  },
  pronunciation() {
    const cwd = join(root, "lingua_ai_pronunciation_service");
    run(
      python,
      ["-B", "-m", "unittest", "-v", "test_service", "test_durable_jobs"],
      cwd,
    );
    run(python, ["-B", join(root, "scripts/check-python.py")], cwd);
    run(python, ["-B", "-m", "pip", "check"], cwd);
    run(process.execPath, [
      "scripts/check-release-artifacts.cjs",
      "pronunciation",
    ]);
  },
  release() {
    const cwd = join(root, "lingua_ai_backend");
    run(npm, ["run", "build"], cwd);
    const env = {
      DATA_TIMELINE_ID: "11111111-1111-4111-8111-111111111111",
      DATA_WRITE_MODE: "CLOSED",
      CLIENT_PROTOCOL_POLICY: "ENFORCE_MUTATIONS",
      RELEASE_BUILD_ID: qualityBuildId,
      NODE_ENV: "production",
      MONGODB_URI: "mongodb://db.example.invalid/quality",
      JWT_SECRET: randomBytes(48).toString("base64"),
      AI_ENABLED: "false",
      PRONUNCIATION_ENABLED: "false",
      CORS_ORIGINS: "https://app.example.invalid",
      UPLOAD_ROOT: resolve(root, ".quality-upload-contract"),
    };
    run(npm, ["run", "validate:prod"], cwd, env);
    run(npm, ["run", "preflight:deploy"], cwd, env);
  },
  hygiene() {
    run(process.execPath, [
      "--test",
      "scripts/quality-tools.test.cjs",
      "scripts/release-artifacts.test.cjs",
        "scripts/render-web-config.test.cjs",
      "scripts/validate-staging-deployment.test.cjs",
      "scripts/application-pg-checkout.test.cjs",
    ]);
    run(process.execPath, ["scripts/validate-staging-deployment.cjs"]);
    run(process.execPath, ["scripts/check-hygiene.cjs"]);
  },
};
function main() {
  const selected = process.argv[2] || "all";
  if (selected !== "all" && !Object.hasOwn(jobs, selected))
    throw new Error("Unknown quality component.");
  const before = snapshot();
  let failure;
  try {
    for (const name of selected === "all" ? Object.keys(jobs) : [selected])
      jobs[name]();
  } catch (error) {
    failure = error;
  } finally {
    const details = mutationDetails(before, snapshot());
    if (details.length)
      failure = new Error(
        `${failure ? `${failure.message} ` : ""}Quality checks mutated source/index or left unignored artifacts. Inspect git status; nothing was discarded.\n${details.join("\n")}`,
      );
    run("git", ["diff", "--check"]);
  }
  if (failure) throw failure;
  console.log(
    "\nQuality checks passed; source/index and unignored file inventory unchanged. Infrastructure readiness is NOT proven.",
  );
}
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { snapshot, mutationDetails };
