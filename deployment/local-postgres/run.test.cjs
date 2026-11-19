const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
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
} = require("./run.cjs");
const project = "lc-m6d-0123456789ab";
test("fresh full-suite PG resources are bounded without changing non-database services or retained input", () => {
  const retained = config();
  const fresh = structuredClone(retained);
  configureFreshDatabaseResources(fresh);
  for (const name of [
    "app-postgres",
    "authority-postgres",
    "witness-postgres",
  ]) {
    assert.equal(fresh.services[name].shm_size, "256m");
    assert.equal(fresh.services[name].mem_limit, "768m");
  }
  for (const name of [
    "backend-a",
    "backend-b",
    "tests",
    "staging-tests",
    "initialize",
  ])
    assert.deepEqual(fresh.services[name], retained.services[name]);
  assert.equal(retained.services["app-postgres"].shm_size, undefined);
  const missing = config();
  delete missing.services["witness-postgres"];
  const before = structuredClone(missing);
  assert.throws(
    () => configureFreshDatabaseResources(missing),
    /DATABASE_RESOURCE_PROFILE_REFUSED/,
  );
  assert.deepEqual(missing, before);
});
test("retained database startup admits exactly one stopped owned instance per service", () => {
  const valid = ["app-postgres", "authority-postgres", "witness-postgres"].map(
    (service, i) => ({ project, service, id: String(i), running: false }),
  );
  assert.deepEqual(databaseStartTargets(valid, project), valid);
  for (const changed of [
    valid.slice(1),
    [valid[0], { ...valid[0], id: "extra" }, valid[2]],
    valid.map((c, i) => (i === 0 ? { ...c, running: true } : c)),
    valid.map((c, i) => (i === 0 ? { ...c, project: "unrelated" } : c)),
  ])
    assert.throws(
      () => databaseStartTargets(changed, project),
      /DATABASE_START_STATE_REFUSED/,
    );
});
function config() {
  return {
    name: project,
    networks: {
      application: { name: project + "_application", internal: true },
    },
    volumes: { data: { name: project + "_data" } },
    services: Object.fromEntries(
      [
        "app-postgres",
        "authority-postgres",
        "witness-postgres",
        "tests",
        "initialize",
        "backend-a",
        "backend-b",
        "staging-tests",
      ].map((n) => [
        n,
        {
          image: n.endsWith("postgres")
            ? "postgres:17.9-bookworm"
            : project + "-tools:local",
          restart: "no",
          networks: { application: {} },
          environment: {},
          volumes: [],
        },
      ]),
    ),
  };
}
test("fresh internal config is accepted", () =>
  validateConfig(project, config()));
for (const [name, mutate] of Object.entries({
  "external network": (c) => (c.networks.application.external = true),
  "existing volume name": (c) =>
    (c.volumes.data.name = "language-coach-11b-local_mongo-data"),
  "host mounts": (c) =>
    c.services.tests.volumes.push({
      type: "bind",
      source: "C:/Users/amerz/.aws",
      target: "/root/.aws",
    }),
  "active dotenv": (c) =>
    c.services.tests.volumes.push({
      type: "bind",
      source: require("node:path").resolve(
        __dirname,
        "../../lingua_ai_backend/.env",
      ),
      target: "/env",
      read_only: true,
    }),
  "published database port": (c) =>
    (c.services["app-postgres"].ports = [{ target: 5432, published: 5432 }]),
  "host network": (c) => (c.services.tests.network_mode = "host"),
  "Mongo endpoint": (c) =>
    (c.services.tests.environment.MONGODB_URI = "mongodb://existing/active"),
  "web admin credential": (c) =>
    (c.services["backend-a"].environment.M3A_ADMIN_PASSWORD =
      require("node:crypto").randomBytes(24).toString("hex")),
  "unexpected service": (c) => (c.services.other = c.services.tests),
  "automatic restart": (c) => (c.services["backend-a"].restart = "always"),
  "privileged container": (c) => (c.services.tests.privileged = true),
  "arbitrary mount volume": (c) =>
    c.services.tests.volumes.push({
      type: "volume",
      source: "existing",
      target: "/data",
    }),
}))
  test("refuses " + name, () => {
    const c = config();
    mutate(c);
    assert.throws(() => validateConfig(project, c));
  });
test("subnet selection excludes broad overlapping ranges", () =>
  assert.throws(() =>
    subnet({ networks: [{ ipam: [{ Subnet: "10.254.0.0/16" }] }] }),
  ));
test("guarded stop refuses missing or modified existing resources", () => {
  const c = config(),
    before = {
      containers: [{ id: "old", name: "existing" }],
      volumes: ["retained"],
    };
  assert.throws(() =>
    assertOwned(
      { project, before },
      { containers: [], volumes: ["retained"], networks: [] },
      c,
    ),
  );
  assert.throws(() =>
    assertOwned(
      { project, before },
      { containers: before.containers, volumes: [], networks: [] },
      c,
    ),
  );
});
test("guarded stop refuses a foreign network member", () => {
  const c = config(),
    before = { containers: [], volumes: [] };
  assert.throws(() =>
    assertOwned(
      { project, before },
      {
        containers: [],
        volumes: [],
        networks: [
          {
            name: project + "_application",
            internal: true,
            containers: ["foreign"],
          },
        ],
      },
      c,
    ),
  );
});
test("run paths cannot traverse outside evidence directory", () =>
  assert.throws(() => insideRun("../../lingua_ai_backend")));
test("zero exit status without complete test evidence cannot pass", () => {
  const fs = require("node:fs"),
    path = require("node:path");
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "lc-m6d-evidence-"),
  );
  const file = path.join(dir, "incomplete.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      success: true,
      numTotalTests: 2,
      numPassedTests: 1,
      numFailedTests: 0,
      numPendingTests: 0,
    }),
  );
  assert.throws(() => jestComplete(file));
  assert.throws(() => jestComplete(path.join(dir, "missing.json")));
});
test("namespace is checked again immediately before provisioning", () => {
  const c = config(),
    empty = { containers: [], networks: [], volumes: [] };
  assert.doesNotThrow(() => assertUnused(project, c, empty));
  assert.throws(() =>
    assertUnused(project, c, { ...empty, volumes: [project + "_data"] }),
  );
  assert.throws(() =>
    assertUnused(project, c, {
      ...empty,
      networks: [{ name: project + "_application" }],
    }),
  );
  assert.throws(() =>
    assertUnused(project, c, {
      ...empty,
      containers: [{ name: "/" + project + "-app-postgres-1" }],
    }),
  );
});
test("evidence directory junctions cannot redirect staging outside the workspace", () => {
  const fs = require("node:fs"),
    path = require("node:path"),
    crypto = require("node:crypto");
  const link = path.resolve(
    __dirname,
    "../../.release-validation/migration-m6-d/run-" +
      crypto.randomBytes(6).toString("hex"),
  );
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(
    require("node:os").tmpdir(),
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => insideRun(link));
});
test("inherited application, database and provider configuration is stripped", () => {
  const injected = { PATH: "tool-path" };
  for (const name of [
    "MONGODB_URI",
    "PGHOST",
    "APPLICATION_DATABASE_URL",
    "DATA_TIMELINE_ID",
    "JWT_SECRET",
    "OBJECT_STORAGE_ENDPOINT",
    "MONGOMS_SYSTEM_BINARY",
    "NODE_OPTIONS",
    "NODE_PATH",
    "DEPLOYMENT_PROFILE",
    "mongodb_uri",
    "pgHost",
    "Jwt_Secret",
  ])
    injected[name] = require("node:crypto").randomBytes(24).toString("hex");
  assert.deepEqual(cleanEnv(injected), { PATH: "tool-path" });
});
test("retained JSON and manifests cannot be overwritten by choosing a new log label", () => {
  const fs = require("node:fs"),
    path = require("node:path");
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "lc-m6d-retained-"),
  );
  const file = path.join(dir, "compose.json");
  fs.writeFileSync(file, "retained-evidence", { flag: "wx" });
  assert.throws(() => assertFreshLabel(dir, "compose"));
  assert.equal(fs.readFileSync(file, "utf8"), "retained-evidence");
  assert.doesNotThrow(() => assertFreshLabel(dir, "fresh"));
});
test("dotenv casing cannot bypass Windows source-copy exclusion", () => {
  for (const name of [".env", ".ENV", ".Env.production", ".ENV.local"])
    assert.equal(isDotenv(name), true);
  assert.equal(isDotenv("environment.json"), false);
});

test("a repository ancestor bind cannot expose active dotenvs recursively", () => {
  const c = config();
  c.services.tests.volumes.push({
    type: "bind",
    source: require("node:path").resolve(__dirname, "../.."),
    target: "/workspace",
    read_only: true,
  });
  assert.throws(() => validateConfig(project, c));
});

test("writable results cannot target another retained run", () => {
  const c = config();
  c.services.tests.volumes.push({
    type: "bind",
    source: require("node:path").resolve(
      __dirname,
      "../../.release-validation/migration-m6-d/run-aaaaaaaaaaaa",
    ),
    target: "/results",
    read_only: false,
  });
  assert.throws(() => validateConfig(project, c));
});

for (const name of ["configs", "secrets", "devices"])
  test("alternate host input is refused: " + name, () => {
    const c = config();
    c.services.tests[name] = ["unexpected-host-input"];
    assert.throws(() => validateConfig(project, c));
  });

test("passing counters without actual suite/assertion evidence cannot pass", () => {
  const fs = require("node:fs"),
    path = require("node:path");
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "lc-m6d-counters-"),
  );
  const file = path.join(dir, "result.json");
  const counters = {
    success: true,
    numTotalTests: 1,
    numPassedTests: 1,
    numFailedTests: 0,
    numPendingTests: 0,
    numTotalTestSuites: 1,
    numPassedTestSuites: 1,
    numFailedTestSuites: 0,
    numRuntimeErrorTestSuites: 0,
  };
  for (const testResults of [
    undefined,
    [],
    [{ status: "passed", assertionResults: [] }],
  ]) {
    fs.writeFileSync(file, JSON.stringify({ ...counters, testResults }));
    assert.throws(() => jestComplete(file));
  }
  fs.writeFileSync(
    file,
    JSON.stringify({
      ...counters,
      testResults: [
        { status: "passed", assertionResults: [{ status: "failed" }] },
      ],
    }),
  );
  assert.throws(() => jestComplete(file));
  fs.writeFileSync(
    file,
    JSON.stringify({
      ...counters,
      testResults: [
        { status: "passed", assertionResults: [{ status: "passed" }] },
      ],
    }),
  );
  assert.doesNotThrow(() => jestComplete(file));
});

test("source directory traversal refuses nested dotenvs and junctions", () => {
  const fs = require("node:fs"),
    path = require("node:path");
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "lc-m6d-source-input-"),
  );
  const child = path.join(dir, "child");
  fs.mkdirSync(child);
  fs.writeFileSync(path.join(child, "source.ts"), "// synthetic source");
  assert.doesNotThrow(() => assertSourceTree(dir));
  fs.writeFileSync(path.join(child, ".ENV.local"), "synthetic test marker");
  assert.throws(() => assertSourceTree(dir), /SOURCE_INPUT_REFUSED/);
  // Separate directory: retain the negative fixture rather than delete evidence.
  const links = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "lc-m6d-source-link-"),
  );
  fs.symlinkSync(
    child,
    path.join(links, "child"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => assertSourceTree(links), /SOURCE_INPUT_REFUSED/);
});

test("source bind destinations cannot shadow unrelated container inputs", () => {
  const c = config();
  c.services.tests.volumes.push({
    type: "bind",
    source: require("node:path").resolve(__dirname, "run.cjs"),
    target: "/staging/runtime.json",
    read_only: true,
  });
  assert.throws(() => validateConfig(project, c), /SOURCE_BIND_REFUSED/);
});

test("plan creation and execution always explicitly select the committed fixture dotenv", () => {
  const path = require("node:path");
  const expected = [
    "compose",
    "-p",
    project,
    "--env-file",
    path.resolve(__dirname, "../application-postgres/.env.example"),
  ];
  assert.deepEqual(composeArgs(project), expected);
  assert.deepEqual(composeArgs(project, "retained-plan.json"), [
    ...expected,
    "-f",
    "retained-plan.json",
  ]);
});

test("run creation refuses retained directories and junctions before writing", () => {
  const fs = require("node:fs"),
    path = require("node:path"),
    crypto = require("node:crypto");
  const freshProject = () => "lc-m6d-" + crypto.randomBytes(6).toString("hex");
  const p = freshProject();
  const dir = createRunDirectory(p);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.throws(() => createRunDirectory(p));
  assert.deepEqual(fs.readdirSync(dir), []);
  const linkedProject = freshProject();
  const target = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "lc-m6d-new-run-"),
  );
  fs.symlinkSync(
    target,
    path.join(path.dirname(dir), "run-" + linkedProject.slice(7)),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => createRunDirectory(linkedProject));
  assert.deepEqual(fs.readdirSync(target), []);
});
