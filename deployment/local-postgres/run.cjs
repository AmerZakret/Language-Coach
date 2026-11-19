// LOCAL ONLY. No dotenv discovery, shell interpolation, prune, down, rm or -v.
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "../..");
const evidence = path.join(root, ".release-validation/migration-m6-d");
const docker = ["--context", "desktop-linux"];
const cleanEnv = (source = process.env) =>
  Object.fromEntries(
    Object.entries(source).filter(
      ([k]) =>
        !/^(COMPOSE_|DOCKER_|PG|M3A_|APPLICATION_|MONGODB|MONGOMS_|JWT_|TIMELINE_|AUTHORITY_|NODE_OPTIONS|NODE_ENV|NODE_PATH|OBJECT_|UPLOAD_|GEMINI_|AI_|PRONUNCIATION_|WHISPER_|DATA_|DEPLOYMENT_|CORS_|ALLOW_LOCAL_|TRUST_PROXY|RELEASE_|VITE_|LC_LOCAL_)/i.test(
          k,
        ),
    ),
  );
function exec(args, env = cleanEnv()) {
  return cp.execFileSync("docker", [...docker, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}
function json(args) {
  return JSON.parse(exec(args));
}
function composeArgs(project, file) {
  // Explicit even for the fully resolved plan: Compose otherwise discovers an
  // ambient .env in cwd/project directories and can inherit unrelated settings.
  return [
    "compose",
    "-p",
    project,
    "--env-file",
    path.join(root, "deployment/application-postgres/.env.example"),
    ...(file ? ["-f", file] : []),
  ];
}
function inventory() {
  const ids = exec(["ps", "-aq"]).trim().split(/\s+/).filter(Boolean);
  const containers = ids.length
    ? json(["inspect", ...ids]).map((c) => ({
        id: c.Id,
        name: c.Name,
        image: c.Config.Image,
        running: c.State.Running,
        restart: c.HostConfig.RestartPolicy.Name,
        project: c.Config.Labels?.["com.docker.compose.project"],
        service: c.Config.Labels?.["com.docker.compose.service"],
        networks: Object.keys(c.NetworkSettings.Networks),
        ports: c.HostConfig.PortBindings,
        mounts: c.Mounts.map((m) => ({
          type: m.Type,
          name: m.Name,
          source: m.Type === "bind" ? m.Source : undefined,
          destination: m.Destination,
          rw: m.RW,
        })),
      }))
    : [];
  const networks = exec(["network", "ls", "--format", "{{json .}}"])
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((s) => JSON.parse(s));
  const names = networks.map((n) => n.Name);
  return {
    containers,
    volumes: exec(["volume", "ls", "--format", "{{.Name}}"])
      .trim()
      .split(/\r?\n/)
      .filter(Boolean),
    networks: names.length
      ? json(["network", "inspect", ...names]).map((n) => ({
          id: n.Id,
          name: n.Name,
          internal: n.Internal,
          ipam: n.IPAM.Config,
          containers: Object.keys(n.Containers || {}),
        }))
      : [],
  };
}
function save(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), { flag: "wx" });
}
function logRun(dir, label, args) {
  assertFreshLabel(dir, label);
  if (!/^[a-z0-9-]+$/.test(label)) throw Error("LABEL_REFUSED");
  const fd = fs.openSync(path.join(dir, label + ".log"), "wx");
  let r;
  try {
    r = cp.spawnSync("docker", [...docker, ...args], {
      cwd: root,
      env: cleanEnv(),
      stdio: ["ignore", fd, fd],
    });
  } finally {
    fs.closeSync(fd);
  }
  save(path.join(dir, label + ".exit.json"), {
    exit: r.status,
    error: r.error?.code,
  });
  console.log(label + ": " + r.status);
  if (r.status !== 0) throw Error(label + "_FAILED");
}
function assertFreshLabel(dir, label) {
  if (!/^[a-z0-9-]+$/.test(label)) throw Error("LABEL_REFUSED");
  for (const suffix of [".log", ".json", ".exit.json", "-source.json"])
    if (fs.existsSync(path.join(dir, label + suffix)))
      throw Error("RETAINED_EVIDENCE_REFUSED");
}
function fixtures(dir) {
  const source = path.join(dir, "fixture-source");
  fs.mkdirSync(source); // Refuse to overwrite any retained extraction.
  const names = cp
    .execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, encoding: "utf8" },
    )
    .split("\0")
    .filter(Boolean);
  for (const name of names) {
    if (
      name
        .split(/[\\/]/)
        .some((n) => isDotenv(n) && !n.toLowerCase().endsWith(".example"))
    )
      throw Error("DOTENV_COPY_REFUSED");
    const target = path.join(source, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, name), target);
  }
  fs.symlinkSync(
    path.join(root, "lingua_ai_backend/node_modules"),
    path.join(source, "lingua_ai_backend/node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const env = {
    ...cleanEnv(),
    MONGOMS_DOWNLOAD_DIR: path.join(
      root,
      "lingua_ai_backend/node_modules/.cache/mongodb-memory-server",
    ),
    APPLICATION_PG_EXPORT_SYNTHETIC_PARITY: "true",
    APPLICATION_PG_EXPORT_PROGRESS_PARITY: "r1",
    APPLICATION_PG_EXPORT_FLASHCARD_PARITY: "r1",
    APPLICATION_PG_EXPORT_CHAT_PARITY: "true",
    APPLICATION_PG_EXPORT_COMMUNITY_PARITY: "true",
    APPLICATION_PG_EXPORT_M6_REHEARSAL: "true",
  };
  const fd = fs.openSync(path.join(dir, "fixture-export.log"), "wx");
  let r;
  try {
    r = cp.spawnSync(
      process.execPath,
      [
        "node_modules/jest/bin/jest.js",
        "--runInBand",
        "--testPathPatterns",
        "(users-lessons-mongo.parity|progress-mongo.parity|flashcards-mongo.parity|chat-mongo.parity|community-mongo.parity|synthetic-mongo-rehearsal).spec.ts$",
        "--json",
        "--outputFile",
        path.join(dir, "fixture-export.json"),
      ],
      {
        cwd: path.join(source, "lingua_ai_backend"),
        env,
        stdio: ["ignore", fd, fd],
      },
    );
  } finally {
    fs.closeSync(fd);
  }
  if (r.status !== 0) throw Error("FIXTURE_EXPORT_FAILED");
  jestComplete(path.join(dir, "fixture-export.json"));
  console.log(
    "Fresh synthetic Mongo parity and M6-A conversion artifacts retained.",
  );
}
function jestComplete(file) {
  const r = JSON.parse(fs.readFileSync(file));
  const suites = r.testResults;
  if (
    !r.success ||
    r.numFailedTests ||
    r.numPendingTests ||
    !r.numTotalTests ||
    r.numPassedTests !== r.numTotalTests ||
    r.numFailedTestSuites ||
    r.numRuntimeErrorTestSuites ||
    !Array.isArray(suites) ||
    !suites.length ||
    suites.length !== r.numTotalTestSuites ||
    r.numPassedTestSuites !== r.numTotalTestSuites ||
    suites.some(
      (t) =>
        t.status !== "passed" ||
        t.testExecError ||
        !Array.isArray(t.assertionResults) ||
        !t.assertionResults.length ||
        t.assertionResults.some((a) => a.status !== "passed"),
    ) ||
    suites.reduce((n, t) => n + t.assertionResults.length, 0) !==
      r.numTotalTests
  )
    throw Error("INCOMPLETE_JEST_EVIDENCE");
}
function fixtureMounts(dir) {
  const pairs = [
    "migration-m3-b1-r1",
    "migration-m3-b2-r1",
    "migration-m3-b3-r1",
    "migration-m3-b4",
    "migration-m3-b5",
  ].map((f, i) => [
    f + "/mongo-parity.json",
    "/workspace/b" + (i + 1) + "-mongo-parity.json",
  ]);
  pairs.push([
    "migration-m6-a/mongo-source.json",
    "/evidence/mongo-source.json",
  ]);
  return pairs.flatMap(([file, target]) => {
    const source = path.join(dir, "fixture-source/.release-validation", file);
    if (!fs.statSync(source).isFile()) throw Error("FRESH_FIXTURE_REQUIRED");
    return ["-v", source.replaceAll("\\", "/") + ":" + target + ":ro"];
  });
}
function isDotenv(name) {
  return /^\.env(?:\.|$)/i.test(name);
}
function ensureEvidenceRoot() {
  let dir = root;
  for (const name of [".release-validation", "migration-m6-d"]) {
    dir = path.join(dir, name);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    if (
      fs.lstatSync(dir).isSymbolicLink() ||
      !fs.lstatSync(dir).isDirectory() ||
      path.relative(fs.realpathSync(root), fs.realpathSync(dir)) !==
        path.relative(root, dir)
    )
      throw Error("EVIDENCE_ROOT_REFUSED");
  }
}
function createRunDirectory(project) {
  if (!/^lc-m6d-[a-f0-9]{12}$/.test(project)) throw Error("PROJECT_REFUSED");
  ensureEvidenceRoot();
  const dir = path.join(evidence, "run-" + project.slice(7));
  // Exclusive mkdir refuses existing directories and junctions before any write.
  fs.mkdirSync(dir);
  return insideRun(dir);
}
function assertSourceTree(file) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || isDotenv(path.basename(file)))
    throw Error("SOURCE_INPUT_REFUSED");
  if (stat.isDirectory())
    for (const name of fs.readdirSync(file))
      assertSourceTree(path.join(file, name));
  else if (!stat.isFile()) throw Error("SOURCE_INPUT_REFUSED");
}
function validateSourceBind(m, project) {
  const relative = path
    .relative(root, path.resolve(m.source))
    .replaceAll("\\", "/");
  if (m.target === "/results") {
    if (
      m.read_only !== false ||
      path.resolve(m.source) !== path.join(evidence, "run-" + project.slice(7))
    )
      throw Error("RESULTS_BIND_REFUSED");
    return;
  }
  // A safe-looking parent directory can still recursively expose .env or a
  // junction. Only source inputs with their expected container destination bind.
  const source =
    /^(?:lingua_ai_backend\/(?:src(?:\/.*)?|migrations\/(?:application|coordination(?:-resume|-recovery|-generation)?)(?:\/.*)?|tsconfig\.json|package\.json)|deployment\/application-postgres\/[^/]+\.(?:cjs|sql|sh)|deployment\/local-postgres(?:\/[^/]+\.cjs)?|deployment\/staging\/authority-schema\.sql)$/.test(
      relative,
    );
  const aliases = {
    "/docker-entrypoint-initdb.d/010-application.sh":
      "deployment/application-postgres/provision.sh",
    "/fixture/m4b-authority-entrypoint.sh":
      "deployment/application-postgres/m4b-authority-entrypoint.sh",
    "/docker-entrypoint-initdb.d/010-m4b-authority.sh":
      "deployment/application-postgres/m4b-authority-provision.sh",
    "/authority/authority-schema.sql":
      "deployment/staging/authority-schema.sql",
    "/fixture/m4e-witness-entrypoint.sh":
      "deployment/application-postgres/m4e-witness-entrypoint.sh",
    "/docker-entrypoint-initdb.d/010-witness.sh":
      "deployment/application-postgres/m4e-witness-provision.sh",
  };
  if (
    !source ||
    m.read_only !== true ||
    (m.target !== "/workspace/" + relative && aliases[m.target] !== relative)
  )
    throw Error("SOURCE_BIND_REFUSED");
  assertSourceTree(m.source);
}
function insideRun(dir) {
  const relative = path.relative(evidence, path.resolve(dir));
  if (!/^run-[a-f0-9]{12}$/.test(relative))
    throw Error("RUN_DIRECTORY_REFUSED");
  if (
    fs.lstatSync(dir).isSymbolicLink() ||
    path.relative(fs.realpathSync(root), fs.realpathSync(evidence)) !==
      path.join(".release-validation", "migration-m6-d") ||
    path.relative(fs.realpathSync(evidence), fs.realpathSync(dir)) !== relative
  )
    throw Error("RUN_SYMLINK_REFUSED");
  return path.resolve(dir);
}
function assertOwned(state, actual, config) {
  validateConfig(state.project, config);
  const baseline = new Set(state.before.containers.map((c) => c.id));
  const allowed = new Set(Object.keys(config.services));
  for (const c of actual.containers.filter(
    (c) => c.project === state.project,
  )) {
    if (
      baseline.has(c.id) ||
      !allowed.has(c.service) ||
      c.networks.some((n) => n !== state.project + "_application") ||
      Object.values(c.ports || {}).some((v) => v?.length) ||
      c.mounts.some(
        (m) =>
          m.type === "volume" &&
          !Object.values(config.volumes).some((v) => v.name === m.name),
      )
    )
      throw Error("RESOURCE_ISOLATION_REFUSED");
  }
  for (const c of state.before.containers) {
    const now = actual.containers.find((n) => n.id === c.id);
    // Another run's one-shot test process may naturally complete while this run
    // is active. Accept only that transition, with retained creation provenance;
    // all original user containers and all persistent services stay exact.
    let comparable = now;
    if (
      now &&
      c.running &&
      !now.running &&
      /^lc-m6d-[a-f0-9]{12}$/.test(c.project ?? "") &&
      ["tests", "staging-tests", "initialize"].includes(c.service)
    ) {
      const proofFile = path.join(
        evidence,
        "run-" + c.project.slice(7),
        "state.json",
      );
      if (fs.existsSync(proofFile)) {
        const proof = JSON.parse(fs.readFileSync(proofFile));
        if (
          proof.project === c.project &&
          !proof.before.containers.some((p) => p.id === c.id)
        )
          comparable = { ...now, running: true };
      }
    }
    if (!comparable || JSON.stringify(c) !== JSON.stringify(comparable))
      throw Error("EXISTING_CONTAINER_CHANGED");
  }
  if (state.before.volumes.some((v) => !actual.volumes.includes(v)))
    throw Error("EXISTING_VOLUME_MISSING");
  const network = actual.networks.find(
    (n) => n.name === state.project + "_application",
  );
  if (
    network &&
    (!network.internal ||
      network.containers.some(
        (id) =>
          !actual.containers.some(
            (c) => c.id === id && c.project === state.project,
          ),
      ))
  )
    throw Error("NETWORK_ISOLATION_REFUSED");
}
function validateConfig(project, config) {
  if (
    !/^lc-m6d-[a-f0-9]{12}$/.test(project) ||
    config.name !== project ||
    Object.keys(config.networks).join() !== "application" ||
    config.networks.application.name !== project + "_application" ||
    config.networks.application.internal !== true ||
    config.networks.application.external ||
    config.configs ||
    config.secrets ||
    Object.keys(config.services).sort().join() !==
      [
        "app-postgres",
        "authority-postgres",
        "witness-postgres",
        "tests",
        "initialize",
        "backend-a",
        "backend-b",
        "staging-tests",
      ]
        .sort()
        .join()
  )
    throw Error("CONFIG_ISOLATION_REFUSED");
  for (const [name, v] of Object.entries(config.volumes))
    if (v.name !== project + "_" + name || v.external || v.driver_opts)
      throw Error("VOLUME_IDENTITY_REFUSED");
  for (const [name, s] of Object.entries(config.services)) {
    if (
      s.ports?.length ||
      s.network_mode ||
      s.extra_hosts ||
      s.privileged ||
      s.pid ||
      s.ipc ||
      s.volumes_from ||
      s.env_file ||
      s.configs ||
      s.secrets ||
      s.devices ||
      s.restart !== "no" ||
      Object.keys(s.networks).join() !== "application" ||
      !["postgres:17.9-bookworm", project + "-tools:local"].includes(s.image) ||
      s.environment.MONGODB_URI ||
      s.environment.APPLICATION_DATABASE_URL ||
      s.cap_add?.some((c) => name !== "initialize" || c !== "CHOWN")
    )
      throw Error("SERVICE_ISOLATION_REFUSED");
    for (const m of s.volumes) {
      if (m.type === "volume") {
        if (!Object.hasOwn(config.volumes, m.source))
          throw Error("MOUNT_REFUSED");
      } else if (m.type === "bind") {
        validateSourceBind(m, project);
        const relative = path.relative(root, path.resolve(m.source));
        if (
          relative.startsWith("..") ||
          path.isAbsolute(relative) ||
          relative
            .split(/[\\/]/)
            .some(
              (n) =>
                /^\.env(?:\.|$)/i.test(n) ||
                [".git", ".aws", ".codex", ".agents"].includes(n.toLowerCase()),
            ) ||
          (fs.existsSync(m.source) &&
            path
              .relative(fs.realpathSync(root), fs.realpathSync(m.source))
              .startsWith("..")) ||
          (!m.read_only && m.target !== "/results") ||
          (m.target === "/results" &&
            !path.resolve(m.source).startsWith(evidence + path.sep))
        )
          throw Error("BIND_REFUSED");
      } else throw Error("MOUNT_REFUSED");
    }
    if (
      ["backend-a", "backend-b"].includes(name) &&
      Object.keys(s.environment).some(
        (k) =>
          k.startsWith("M3A_") &&
          ![
            "M3A_RUNTIME_PASSWORD",
            "M3A_OPERATOR_PASSWORD",
            "M3A_PROBE_PASSWORD",
          ].includes(k),
      )
    )
      throw Error("WEB_CREDENTIAL_REFUSED");
  }
}
function subnet(before) {
  function range(cidr) {
    const [ip, bits] = cidr.split("/");
    const n = ip.split(".").reduce((a, b) => a * 256 + Number(b), 0);
    return [n, n + 2 ** (32 - Number(bits)) - 1];
  }
  const used = before.networks
    .flatMap((n) => n.ipam || [])
    .filter((c) => c.Subnet?.includes("."))
    .map((c) => range(c.Subnet));
  for (let i = 2; i < 254; i++) {
    const cidr = "10.254." + i + ".0/24",
      [a, b] = range(cidr);
    if (!used.some(([x, y]) => a <= y && x <= b)) return cidr;
  }
  throw Error("NO_UNUSED_SUBNET");
}
function assertUnused(project, config, before) {
  if (
    before.containers.some(
      (c) => c.project === project || c.name.startsWith("/" + project + "-"),
    ) ||
    before.volumes.some((n) =>
      Object.values(config.volumes).some((v) => v.name === n),
    ) ||
    before.networks.some((n) => n.name === project + "_application")
  )
    throw Error("EXISTING_NAMESPACE_REFUSED");
}
function databaseStartTargets(containers, project) {
  const names = [
    "app-postgres",
    "authority-postgres",
    "witness-postgres",
  ].sort();
  const selected = containers.filter(
    (c) => c.project === project && names.includes(c.service),
  );
  if (
    selected.length !== names.length ||
    new Set(selected.map((c) => c.id)).size !== names.length ||
    selected.some((c) => c.running) ||
    JSON.stringify(selected.map((c) => c.service).sort()) !==
      JSON.stringify(names)
  )
    throw Error("DATABASE_START_STATE_REFUSED");
  return selected;
}
function configureFreshDatabaseResources(config) {
  // Fresh disposable clusters only. Retained clusters/configuration are never
  // resized or recreated. Full inventories can exceed Docker's 64 MiB shm default.
  const names = ["app-postgres", "authority-postgres", "witness-postgres"];
  if (names.some((name) => !config.services[name]))
    throw Error("DATABASE_RESOURCE_PROFILE_REFUSED");
  for (const name of names) {
    config.services[name].mem_limit = "768m";
    config.services[name].shm_size = "256m";
  }
}
function create() {
  const before = inventory(),
    project = "lc-m6d-" + crypto.randomBytes(6).toString("hex");
  if (
    before.containers.some((c) => c.project === project) ||
    before.volumes.some((v) => v.startsWith(project + "_")) ||
    before.networks.some((n) => n.name.startsWith(project + "_"))
  )
    throw Error("NAMESPACE_COLLISION");
  const dir = createRunDirectory(project);
  const env = cleanEnv();
  for (const role of [
    "ADMIN",
    "MIGRATOR",
    "RUNTIME",
    "REFERENCE",
    "PROBE",
    "OPERATOR",
    "AUDIT",
  ])
    env["M3A_" + role + "_PASSWORD"] =
      "synthetic-m3a-" +
      role.toLowerCase() +
      "-" +
      Array.from(crypto.randomBytes(24), (b) =>
        String.fromCharCode(97 + (b % 26)),
      ).join("");
  const args = composeArgs(project);
  for (const suffix of [
    "",
    ".community",
    ".coordination",
    ".intents",
    ".resume",
    ".recovery",
    ".generation",
    ".domains-fenced",
    ".adapters",
    ".rehearsal",
    ".cutover-validation",
  ])
    args.push(
      "-f",
      "deployment/application-postgres/compose" + suffix + ".json",
    );
  const config = JSON.parse(
    exec([...args, "--profile", "*", "config", "--format", "json"], env),
  );
  config.name = project;
  configureFreshDatabaseResources(config);
  config.networks.application = {
    name: project + "_application",
    internal: true,
    ipam: { config: [{ subnet: subnet(before) }] },
  };
  for (const s of Object.values(config.services)) {
    delete s.env_file;
    delete s.build;
    s.restart = "no";
  }
  config.services["authority-postgres"].environment = {
    ...config.services["authority-postgres"].environment,
    ...Object.fromEntries(
      Object.entries(env).filter(([k]) => k.startsWith("M3A_")),
    ),
  };
  config.services["witness-postgres"].environment = {
    ...config.services["witness-postgres"].environment,
    ...Object.fromEntries(
      Object.entries(env).filter(([k]) => k.startsWith("M3A_")),
    ),
  };
  for (const name of ["runtime-state", "object-data"])
    config.volumes[name] = { name: project + "_" + name };
  const mount = (source, target, read_only = true, type = "bind") => ({
    type,
    source,
    target,
    read_only,
  });
  const ts = [
    "node",
    "-r",
    "/opt/m3a/node_modules/ts-node/register/transpile-only",
    "src/persistence/local-staging.test-support.ts",
  ];
  const tool = config.services.tests;
  // Historical validation files are never a dependency of a fresh checkout.
  tool.volumes = tool.volumes.filter(
    (m) => !/^\/workspace\/b[1-5]-mongo-parity.json$/.test(m.target),
  );
  tool.environment.LC_LOCAL_STAGING = "disposable-m6d-only";
  tool.volumes.push(
    mount(
      path.join(root, "deployment/local-postgres").replaceAll("\\", "/"),
      "/workspace/deployment/local-postgres",
    ),
  );
  const shared = [
    ...tool.volumes,
    mount("runtime-state", "/staging", true, "volume"),
    mount("object-data", "/evidence", false, "volume"),
  ];
  const service = (command) => ({
    ...tool,
    profiles: ["local-staging"],
    environment: { ...tool.environment },
    volumes: shared,
    command,
    depends_on: {},
  });
  config.services.initialize = {
    ...service([...ts, "initialize"]),
    user: "root",
    cap_add: ["CHOWN"],
    volumes: shared.map((m) =>
      m.target === "/staging" ? { ...m, read_only: false } : m,
    ),
  };
  for (const name of ["backend-a", "backend-b"]) {
    const s = service([...ts, "serve"]);
    // Web containers receive only runtime, metadata and authority-reader credentials.
    s.environment = Object.fromEntries(
      Object.entries(s.environment).filter(
        ([k]) =>
          !k.startsWith("M3A_") ||
          [
            "M3A_RUNTIME_PASSWORD",
            "M3A_OPERATOR_PASSWORD",
            "M3A_PROBE_PASSWORD",
          ].includes(k),
      ),
    );
    s.volumes = shared.filter((m) => m.target !== "/evidence");
    s.healthcheck = {
      test: [
        "CMD",
        "node",
        "-e",
        "fetch('http://127.0.0.1:3000/lessons').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
      ],
      interval: "3s",
      timeout: "3s",
      retries: 30,
    };
    config.services[name] = s;
  }
  config.services["staging-tests"] = service([
    "node",
    "/opt/m3a/node_modules/jest/bin/jest.js",
    "--runInBand",
    "--config",
    "/workspace/deployment/local-postgres/jest.config.cjs",
    "--json",
    "--outputFile",
    "/results/staging.json",
  ]);
  config.services["staging-tests"].volumes.push(
    mount(dir.replaceAll("\\", "/"), "/results", false),
  );
  tool.volumes.push(
    mount(dir.replaceAll("\\", "/"), "/results", false),
    mount("object-data", "/evidence", false, "volume"),
  );
  // Every service uses a run-specific image tag; no existing image tag is replaced.
  for (const s of Object.values(config.services).filter(
    (s) => s.image === tool.image,
  ))
    s.image = project + "-tools:local";
  validateConfig(project, config);
  save(path.join(dir, "compose.json"), config);
  save(path.join(dir, "state.json"), {
    project,
    before,
    created: new Date().toISOString(),
  });
  console.log(dir);
}
function main() {
  ensureEvidenceRoot();
  const mode = process.argv[2];
  if (mode === "create") return create();
  const dir = insideRun(process.argv[3] || ""),
    state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"))),
    config = JSON.parse(fs.readFileSync(path.join(dir, "compose.json")));
  if (
    !/^lc-m6d-[a-f0-9]{12}$/.test(state.project) ||
    path.basename(dir) !== "run-" + state.project.slice(7) ||
    config.name !== state.project
  )
    throw Error("PROJECT_REFUSED");
  validateConfig(state.project, config);
  const compose = composeArgs(state.project, path.join(dir, "compose.json"));
  // Refuse before creating a test container, changing database admission, or
  // restarting anything if the retained topology no longer proves isolation.
  const current = inventory();
  assertOwned(state, current, config);
  if (mode === "up") {
    const beforeUp = current;
    assertUnused(state.project, config, beforeUp);
    if (
      exec([
        "image",
        "ls",
        "--filter",
        "reference=" + state.project + "-tools:local",
        "--format",
        "{{.ID}}",
      ]).trim()
    )
      throw Error("EXISTING_IMAGE_REFUSED");
    save(path.join(dir, "pre-up.json"), beforeUp);
    logRun(dir, "build-image", [
      "build",
      "-t",
      state.project + "-tools:local",
      "-f",
      "deployment/application-postgres/Dockerfile.tools",
      ".",
    ]);
    logRun(dir, "databases-up", [
      ...compose,
      "up",
      "-d",
      "--wait",
      "app-postgres",
      "authority-postgres",
      "witness-postgres",
    ]);
    logRun(dir, "initialize", [...compose, "run", "--no-deps", "initialize"]);
    logRun(dir, "backends-up", [
      ...compose,
      "up",
      "-d",
      "--wait",
      "backend-a",
      "backend-b",
    ]);
    const actual = inventory();
    assertOwned(state, actual, config);
    save(path.join(dir, "isolation-up.json"), actual);
  } else if (mode === "fixtures") fixtures(dir);
  else if (mode === "test") {
    const label = process.argv[4] || "staging";
    logRun(dir, label, [
      ...compose,
      "run",
      "--no-deps",
      "staging-tests",
      "node",
      "/opt/m3a/node_modules/jest/bin/jest.js",
      "--runInBand",
      "--config",
      "/workspace/deployment/local-postgres/jest.config.cjs",
      "--json",
      "--outputFile",
      "/results/" + label + ".json",
    ]);
    jestComplete(path.join(dir, label + ".json"));
  } else if (mode === "pg") {
    const label = process.argv[4] || "pg";
    logRun(dir, label, [
      ...compose,
      "run",
      "--no-deps",
      ...fixtureMounts(dir),
      "tests",
      "node",
      "/workspace/deployment/local-postgres/snapshot-tests.cjs",
      label,
      ...process.argv.slice(5),
    ]);
    jestComplete(path.join(dir, label + ".json"));
  } else if (
    mode === "inspect" ||
    mode === "stop" ||
    mode === "stop-backends" ||
    mode === "restart" ||
    mode === "start-databases"
  ) {
    const actual = inventory();
    assertOwned(state, actual, config);
    save(path.join(dir, mode + "-" + Date.now() + ".json"), actual);
    if (mode !== "inspect") {
      const selected =
        mode === "start-databases"
          ? databaseStartTargets(actual.containers, state.project)
          : actual.containers.filter(
              (c) =>
                c.project === state.project &&
                (mode === "stop"
                  ? c.running
                  : ["backend-a", "backend-b"].includes(c.service)),
            );
      if (!selected.length) throw Error("NO_OWNED_CONTAINERS");
      console.log(
        exec([
          mode === "stop-backends"
            ? "stop"
            : mode === "start-databases"
              ? "start"
              : mode,
          ...selected.map((c) => c.id),
        ]),
      );
    }
  } else throw Error("COMMAND_REFUSED");
}
if (require.main === module)
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
module.exports = {
  assertOwned,
  insideRun,
  subnet,
  validateConfig,
  jestComplete,
  assertUnused,
  cleanEnv,
  assertFreshLabel,
  isDotenv,
  assertSourceTree,
  composeArgs,
  createRunDirectory,
  databaseStartTargets,
  configureFreshDatabaseResources,
};
