// Bounded opt-in external inference validation on an already verified local PG run.
// The API key travels only over stdin; it is never a Docker env/argument/mount.
const fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const pg = require("../local-postgres/run.cjs");
const root = path.resolve(__dirname, "../..");
const run = path.resolve(process.argv[3] || "");
pg.insideRun(run);
const state = JSON.parse(fs.readFileSync(path.join(run, "state.json"))),
  base = JSON.parse(fs.readFileSync(path.join(run, "compose.json")));
pg.validateConfig(state.project, base);
const mode = process.argv[2],
  label = process.argv[4];
assert(["test", "live", "live-http", "live-recovery"].includes(mode));
const live = mode !== "test";
assert.match(label, /^[a-z0-9-]+$/);
pg.assertFreshLabel(run, label);
const env = pg.cleanEnv(),
  name = state.project + "-wp2-gemini",
  egress = name + "-egress";
function docker(args) {
  const r = cp.spawnSync("docker", ["--context", "desktop-linux", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) throw Error("DOCKER_COMMAND_FAILED_" + args[0]);
  return r.stdout;
}
const lines = (s) => s.trim().split(/\r?\n/).filter(Boolean),
  json = (args) => JSON.parse(docker(args));
function sourceHashes() {
  const hashes = {};
  function walk(relative) {
    const file = path.join(root, relative),
      stat = fs.lstatSync(file);
    assert(!stat.isSymbolicLink());
    if (stat.isDirectory())
      for (const name of fs.readdirSync(file).sort()) {
        if (/^\.env(?:\.|$)/i.test(name)) continue;
        walk(path.join(relative, name));
      }
    else {
      assert(stat.isFile());
      hashes[relative.replaceAll("\\", "/")] = crypto
        .createHash("sha256")
        .update(fs.readFileSync(file))
        .digest("hex");
    }
  }
  for (const p of [
    "lingua_ai_backend/src",
    "lingua_ai_backend/migrations",
    "deployment/local-effects",
    "deployment/application-postgres",
    "deployment/local-postgres",
  ])
    walk(p);
  return hashes;
}
function inventory() {
  const ids = lines(docker(["ps", "-aq"])),
    raw = ids.length ? json(["inspect", ...ids]) : [];
  return {
    containers: raw.map((c) => ({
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
    })),
    volumes: lines(docker(["volume", "ls", "--format", "{{.Name}}"])),
    networks: json([
      "network",
      "inspect",
      ...lines(docker(["network", "ls", "--format", "{{.Name}}"])),
    ]).map((n) => ({
      id: n.Id,
      name: n.Name,
      internal: n.Internal,
      ipam: n.IPAM.Config,
      containers: Object.keys(n.Containers || {}),
    })),
  };
}
const save = (suffix, value) =>
  fs.writeFileSync(
    path.join(run, label + suffix + ".json"),
    JSON.stringify(value, null, 2),
    { flag: "wx" },
  );
(async () => {
  const free = fs.statfsSync(root);
  assert(free.bavail * free.bsize > 30e9, "HOST_SPACE_RESERVE");
  const before = inventory();
  pg.assertOwned(state, before, base);
  assert(!before.containers.some((c) => c.name === "/" + name));
  assert(!before.networks.some((n) => n.name === egress));
  const peers = before.containers.filter(
    (c) => c.running && c.networks.includes(state.project + "_application"),
  );
  assert.equal(peers.length, 3);
  assert(
    peers.every(
      (c) =>
        ["app-postgres", "authority-postgres", "witness-postgres"].includes(
          c.service,
        ) && c.running,
    ),
  );
  const service = base.services.tests,
    variables = {
      ...service.environment,
      NODE_PATH: "/opt/m3a/node_modules",
      TS_NODE_PROJECT: "/workspace/lingua_ai_backend/tsconfig.json",
      LC_WP2_VALIDATION: "disposable-effects-only",
    };
  assert(!Object.keys(variables).some((k) => /GEMINI/.test(k)));
  const args = [
    "create",
    "--name",
    name,
    "--user",
    service.user,
    "--workdir",
    service.working_dir,
    "--network",
    state.project + "_application",
    "--restart",
    "no",
    "--memory",
    "1536m",
    "--cpus",
    "2",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=768m,mode=1777",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--label",
    "io.language-coach.owner=" + state.project,
    "--label",
    "io.language-coach.purpose=disposable-wp2-gemini",
  ];
  if (live) args.push("--interactive");
  for (const [k, v] of Object.entries(variables)) args.push("-e", k + "=" + v);
  for (const m of service.volumes)
    if (m.type === "bind") {
      assert(!m.source.split(/[\\/]/).some((s) => /^\.env(?:\.|$)/i.test(s)));
      args.push(
        "--mount",
        `type=bind,source=${m.source},target=${m.target}${m.read_only ? ",readonly" : ""}`,
      );
    }
  args.push(
    "--mount",
    `type=bind,source=${__dirname},target=/workspace/deployment/local-effects,readonly`,
  );
  args.push(
    "--mount",
    `type=bind,source=${path.join(root, "deployment/application-postgres/jest.effects-validation.config.cjs")},target=/workspace/deployment/application-postgres/jest.effects-validation.config.cjs,readonly`,
  );
  args.push(
    "--entrypoint",
    "node",
    service.image,
    ...(mode === "test"
      ? [
          "/workspace/deployment/local-postgres/snapshot-tests.cjs",
          label,
          "--testRegex",
          "application-effects.integration.ts$",
          ...process.argv.slice(5),
        ]
      : [
          "-r",
          "/opt/m3a/node_modules/ts-node/register/transpile-only",
          "/workspace/lingua_ai_backend/src/persistence/effects-gemini-live.test-support.ts",
          ...(mode === "live-http"
            ? ["http"]
            : mode === "live-recovery"
              ? ["recovery"]
              : []),
        ]),
  );
  let id,
    net,
    key = "";
  const identities = {
    mode,
    label,
    containersCreated: [],
    networksCreated: [],
    volumesCreated: [],
    volumesRemoved: [],
    windowsFreeBefore: free.bavail * free.bsize,
    sources: sourceHashes(),
  };
  let payload, storageNetwork;
  try {
    if (live) {
      // Reuse the project's established Nest ConfigModule/ConfigService loader.
      const { configuration } = require("./gemini-config.cjs");
      key = await configuration();
      assert(key, "GEMINI_KEY_MISSING");
      payload = { apiKey: key };
      if (mode === "live-http") {
        const effects = path.join(run, "effects"),
          proof = JSON.parse(
            fs.readFileSync(path.join(effects, "ownership.json")),
          );
        const owner = state.project.replace("lc-m6d-", "lc-wp2-");
        assert.equal(proof.owner, owner);
        assert.equal(proof.baseProject, state.project);
        const v = json(["volume", "inspect", proof.volume])[0];
        assert.equal(v.Labels["io.language-coach.owner"], owner);
        assert.equal(v.CreatedAt, proof.volumeCreated);
        storageNetwork = owner + "-objects";
        const network = json(["network", "inspect", storageNetwork])[0];
        assert(network.Internal);
        assert.equal(network.Labels["io.language-coach.owner"], owner);
        const stores = json(["inspect", owner + "-data", owner + "-gateway"]);
        assert(
          stores.every(
            (c) =>
              c.State.Running &&
              c.Config.Labels["io.language-coach.owner"] === owner,
          ),
        );
        assert.deepEqual(Object.keys(network.Containers), [stores[1].Id]);
        const c = JSON.parse(
          fs.readFileSync(path.join(effects, "synthetic-credentials.json")),
        ).a;
        payload.objectStorage = {
          endpoint: "http://object-store:8333",
          bucket: "language-coach-wp2-a",
          namespace: "wp2-objects-a",
          environment: "synthetic-m4b",
          storageIdentity: "wp2-object-store",
          accessKey: c.accessKey,
          secretKey: c.secretKey,
          timeout: 3000,
        };
      }
      net = docker([
        "network",
        "create",
        "--label",
        "io.language-coach.owner=" + state.project,
        "--label",
        "io.language-coach.purpose=disposable-wp2-gemini-egress",
        egress,
      ]).trim();
      identities.networksCreated.push(net);
    }
    id = docker(args).trim();
    identities.containersCreated.push(id);
    if (net) docker(["network", "connect", "--gw-priority", "1", egress, id]);
    if (storageNetwork) docker(["network", "connect", storageNetwork, id]);
    const inspected = json(["inspect", id])[0];
    assert.equal(
      inspected.Config.Labels["io.language-coach.owner"],
      state.project,
    );
    assert(!Object.keys(inspected.HostConfig.PortBindings || {}).length);
    assert(!inspected.Config.Env.some((s) => /^GEMINI/.test(s)));
    for (const n of json([
      "network",
      "inspect",
      state.project + "_application",
    ])) {
      const allowed = new Set([...peers.map((c) => c.id), id]);
      assert(Object.keys(n.Containers).every((peer) => allowed.has(peer)));
      assert(peers.every((peer) => Object.hasOwn(n.Containers, peer.id)));
    }
    const r = cp.spawnSync(
      "docker",
      [
        "--context",
        "desktop-linux",
        "start",
        "--attach",
        ...(live ? ["--interactive"] : []),
        id,
      ],
      {
        cwd: root,
        env,
        encoding: "utf8",
        input: live ? JSON.stringify(payload) : undefined,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        timeout: 240000,
      },
    );
    let log = (r.stdout || "") + "\n" + (r.stderr || "");
    if (key) log = log.split(key).join("[REDACTED]");
    fs.writeFileSync(path.join(run, label + ".log"), log, { flag: "wx" });
    const final = json(["inspect", id])[0];
    identities.exit = final.State.ExitCode;
    identities.clientExit = r.status;
    identities.error = r.error?.code;
    console.log(
      JSON.stringify({
        mode,
        exit: identities.exit,
        clientExit: identities.clientExit,
        log: label + ".log",
      }),
    );
    if (identities.exit !== 0 || r.status !== 0) process.exitCode = 1;
  } finally {
    key = "";
    payload = undefined;
    if (id) {
      const c = json(["inspect", id])[0];
      assert.equal(c.Config.Labels["io.language-coach.owner"], state.project);
      if (c.State.Running) docker(["stop", "--timeout", "10", id]);
      docker(["container", "rm", id]);
      identities.containersRemoved = [id];
    }
    if (net) {
      const n = json(["network", "inspect", net])[0];
      assert.equal(n.Labels["io.language-coach.owner"], state.project);
      assert.equal(Object.keys(n.Containers || {}).length, 0);
      docker(["network", "rm", net]);
      identities.networksRemoved = [net];
    }
    const after = inventory();
    pg.assertOwned(state, after, base);
    assert.deepEqual(after, before, "PREEXISTING_RESOURCES_CHANGED");
    const disk = fs.statfsSync(root);
    identities.windowsFreeAfter = disk.bavail * disk.bsize;
    identities.sourceUnchanged =
      JSON.stringify(sourceHashes()) === JSON.stringify(identities.sources);
    if (!identities.sourceUnchanged) process.exitCode = 1;
    save(".resources", identities);
  }
})().catch((error) => {
  console.error(
    "ISOLATED_GEMINI_VALIDATION_FAILED",
    error?.code || error?.name,
    String(error?.stack || "")
      .split(/\r?\n/)
      .filter((line) => /^\s+at /.test(line))
      .slice(0, 3)
      .join("\n"),
  );
  process.exitCode = 1;
});
