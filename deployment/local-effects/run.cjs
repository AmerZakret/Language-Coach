// Explicit disposable WP2 extension. No ambient endpoints, volumes or credentials.
// The legacy PG guard remains unchanged. This guard admits exactly one owned
// test peer on its network and verifies both complete network membership sets.
const fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const pg = require("../local-postgres/run.cjs"),
  root = path.resolve(__dirname, "../..");
const run = path.resolve(process.argv[3] || "");
pg.insideRun(run);
const state = JSON.parse(fs.readFileSync(path.join(run, "state.json"))),
  base = JSON.parse(fs.readFileSync(path.join(run, "compose.json")));
pg.validateConfig(state.project, base);
const owner = state.project.replace("lc-m6d-", "lc-wp2-"),
  dir = path.join(run, "effects"),
  control = owner + "-control",
  app = owner + "-objects",
  data = owner + "-data",
  gateway = owner + "-gateway",
  volume = owner + "-objects";
const env = pg.cleanEnv(),
  lines = (s) => s.trim().split(/\r?\n/).filter(Boolean);
const sourceFiles = ["run.cjs", "bootstrap.ts", "security-probe.cjs"];
const sourceHashes = () =>
  Object.fromEntries(
    sourceFiles.map((n) => [
      n,
      crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(__dirname, n)))
        .digest("hex"),
    ]),
  );
const initialSource = sourceHashes();
function docker(args) {
  const r = cp.spawnSync("docker", ["--context", "desktop-linux", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180000,
  });
  if (fs.existsSync(dir))
    fs.appendFileSync(
      path.join(dir, "commands.jsonl"),
      JSON.stringify({
        utc: new Date().toISOString(),
        args: args.map((v, i) =>
          args[i - 1] === "-e" ? v.split("=")[0] + "=[REDACTED_SYNTHETIC]" : v,
        ),
        exit: r.status,
        error: r.error?.code,
      }) + "\n",
    );
  if (r.status !== 0)
    throw Error(
      "DOCKER_FAILED " +
        args.slice(0, 3).join(" ") +
        ": " +
        r.stderr?.slice(0, 1000),
    );
  return r.stdout;
}
const json = (a) => JSON.parse(docker(a)),
  inspect = () => {
    const ids = lines(docker(["ps", "-aq"]));
    return ids.length ? json(["inspect", ...ids]) : [];
  };
function inventory() {
  const raw = inspect();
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
function save(name, value) {
  fs.writeFileSync(
    path.join(dir, name + ".json"),
    JSON.stringify(value, null, 2) + "\n",
    { flag: "wx" },
  );
}
function guard(testId) {
  const original = JSON.parse(
      fs.readFileSync(path.join(dir, "ownership.json")),
    ),
    reuseFile = path.join(dir, "reuse-ownership.json"),
    proof = fs.existsSync(reuseFile)
      ? JSON.parse(fs.readFileSync(reuseFile))
      : original,
    raw = inspect(),
    ids = new Set(raw.map((c) => c.Id));
  assert.equal(proof.owner, original.owner);
  assert.equal(proof.volume, original.volume);
  assert.equal(proof.volumeCreated, original.volumeCreated);
  assert.equal(proof.baseProject, original.baseProject);
  if (fs.existsSync(reuseFile)) {
    assert.equal(proof.format, "LC-WP2-VERIFIED-REUSE-1");
    assert.equal(proof.pgPeers.length, 3);
    for (const id of proof.pgPeers) {
      const c = raw.find((c) => c.Id === id);
      assert(
        c && c.Config.Labels["com.docker.compose.project"] === state.project,
      );
      assert(
        ["app-postgres", "authority-postgres", "witness-postgres"].includes(
          c.Config.Labels["com.docker.compose.service"],
        ),
      );
      assert.equal(
        c.Image,
        json([
          "image",
          "inspect",
          base.services[c.Config.Labels["com.docker.compose.service"]].image,
        ])[0].Id,
      );
    }
  }
  const volumes = new Set(
    lines(docker(["volume", "ls", "--format", "{{.Name}}"])),
  );
  for (const name of [
    ...state.before.volumes,
    ...Object.values(base.volumes).map((v) => v.name),
  ])
    assert(volumes.has(name), "PREEXISTING_VOLUME_MISSING");
  for (const p of proof.before) {
    const c = raw.find((c) => c.Id === p.id);
    assert(c, "PREEXISTING_CONTAINER_MISSING");
    assert.equal(c.Image, p.image);
    assert.deepEqual(c.Mounts, p.mounts);
    assert.deepEqual(Object.keys(c.NetworkSettings.Networks), p.networks);
  }
  const owned = raw.filter(
    (c) => c.Config.Labels?.["io.language-coach.owner"] === owner,
  );
  assert(
    owned.every((c) => ![...proof.before.map((p) => p.id)].includes(c.Id)),
  );
  for (const c of owned) {
    assert.equal(c.HostConfig.Privileged, false);
    assert.equal(
      c.HostConfig.NetworkMode,
      c.Name === "/" + data
        ? control
        : c.Name === "/" + gateway
          ? app
          : c.HostConfig.NetworkMode,
    );
    assert(!Object.keys(c.HostConfig.PortBindings || {}).length);
    assert(
      [
        "/" + data,
        "/" + gateway,
        "/" + owner + "-bootstrap",
        "/" + owner + "-tests",
        "/" + owner + "-asr",
      ].includes(c.Name),
    );
  }
  for (const [network, allowed] of [
    [control, [data, gateway, owner + "-bootstrap"]],
    [app, [gateway, owner + "-tests", owner + "-asr"]],
  ]) {
    const n = json(["network", "inspect", network])[0];
    assert(n.Internal);
    assert.equal(n.Labels["io.language-coach.owner"], owner);
    for (const id of Object.keys(n.Containers || {})) {
      const c = raw.find((c) => c.Id === id);
      assert(
        c &&
          allowed.includes(c.Name.slice(1)) &&
          c.Config.Labels["io.language-coach.owner"] === owner,
        "FOREIGN_OBJECT_PEER",
      );
    }
  }
  const n = json(["network", "inspect", state.project + "_application"])[0];
  assert(n.Internal);
  const expected = new Set(proof.pgPeers);
  if (testId) {
    const test = raw.find((c) => c.Id === testId);
    assert(test && test.Config.Labels["io.language-coach.owner"] === owner);
    if (Object.hasOwn(n.Containers || {}, testId)) expected.add(testId);
    else assert(!test.State.Running, "RUNNING_TEST_NETWORK_MISSING");
  }
  assert.deepEqual(
    new Set(Object.keys(n.Containers || {})),
    expected,
    "FOREIGN_PG_PEER",
  );
  const v = json(["volume", "inspect", volume])[0];
  assert.equal(v.Labels["io.language-coach.owner"], owner);
  assert.equal(v.CreatedAt, proof.volumeCreated);
  return { proof, raw, owned };
}
function resource(args) {
  return docker([
    ...args,
    "--label",
    "io.language-coach.owner=" + owner,
    "--label",
    "io.language-coach.purpose=disposable-wp2-synthetic",
  ]);
}
async function main() {
  const mode = process.argv[2];
  if (mode === "provision") {
    assert(!fs.existsSync(dir), "EXISTING_EFFECTS_REFUSED");
    const before = inventory();
    pg.assertOwned(state, before, base);
    assert(
      fs.statfsSync(root).bavail * fs.statfsSync(root).bsize > 30 * 1024 ** 3,
      "HOST_DISK_RESERVE_REQUIRED",
    );
    fs.mkdirSync(dir);
    const raw = inspect();
    assert(!raw.some((c) => c.Name.startsWith("/" + owner)));
    for (const n of [control, app])
      assert(!before.networks.some((p) => p.name === n));
    assert(!before.volumes.includes(volume));
    const key = () => crypto.randomBytes(32).toString("hex"),
      creds = {
        admin: { accessKey: key(), secretKey: key() },
        a: { accessKey: key(), secretKey: key() },
        b: { accessKey: key(), secretKey: key() },
      };
    fs.writeFileSync(
      path.join(dir, "synthetic-credentials.json"),
      JSON.stringify(creds),
      { flag: "wx", mode: 0o600 },
    );
    const identities = [
        {
          name: "wp2-bootstrap",
          credentials: [creds.admin],
          actions: ["Admin", "Read", "Write", "List", "Tagging"],
        },
      ],
      policies = [];
    for (const tenant of ["a", "b"]) {
      const bucket = "language-coach-wp2-" + tenant,
        prefix = "wp2-objects-" + tenant + "/synthetic-m4b";
      const name = "wp2-runtime-" + tenant;
      const policy = {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject"],
            Resource: [`arn:aws:s3:::${bucket}/${prefix}/*`],
          },
          {
            Effect: "Allow",
            Action: ["s3:GetObject"],
            Resource: [`arn:aws:s3:::${bucket}/control/identity.json`],
          },
          {
            Effect: "Allow",
            Action: ["s3:GetBucketVersioning"],
            Resource: [`arn:aws:s3:::${bucket}`],
          },
          {
            Effect: "Deny",
            Action: [
              "s3:Delete*",
              "s3:List*",
              "s3:PutBucket*",
              "s3:CreateBucket",
              "iam:*",
              "sts:*",
            ],
            Resource: ["*"],
          },
        ],
      };
      identities.push({
        name,
        credentials: [creds[tenant]],
        actions: [],
        policyNames: [name],
      });
      policies.push({ name, content: JSON.stringify(policy) });
    }
    fs.writeFileSync(
      path.join(dir, "s3.json"),
      JSON.stringify({ identities, policies }),
      { flag: "wx", mode: 0o600 },
    );
    fs.writeFileSync(
      path.join(dir, "Caddyfile"),
      "{\n admin off\n auto_https off\n}\n:8333 {\n request_body {\n  max_size 6MB\n }\n @delete method DELETE POST PATCH\n respond @delete 403\n @control {\n  method PUT\n  path */control/*\n }\n respond @control 403\n @overwrite {\n  method PUT\n  not header_regexp If-None-Match ^[*]$\n }\n respond @overwrite 403\n reverse_proxy " +
        data +
        ":8333\n}\n",
      { flag: "wx" },
    );
    for (const n of [control, app])
      resource(["network", "create", "--internal", n]);
    resource(["volume", "create", volume]);
    const stage = JSON.parse(
      fs.readFileSync(path.join(root, "deployment/staging/compose.json")),
    ).services;
    const image = stage["object-data"].image;
    json(["image", "inspect", image]);
    json(["image", "inspect", stage["object-store"].image]);
    const init = docker([
      "run",
      "--rm",
      "--network",
      "none",
      "--name",
      owner + "-volume-init",
      "--cap-drop",
      "ALL",
      "--cap-add",
      "CHOWN",
      "--security-opt",
      "no-new-privileges:true",
      "--label",
      "io.language-coach.owner=" + owner,
      "--mount",
      "type=volume,source=" + volume + ",target=/data",
      "--entrypoint",
      "node",
      base.services.tests.image,
      "-e",
      "require('fs').chownSync('/data',10001,10001)",
    ]);
    const created = docker([
      "create",
      "--name",
      data,
      "--user",
      "10001:10001",
      "--entrypoint",
      "weed",
      "--network",
      control,
      "--network-alias",
      "object-store",
      "--restart",
      "no",
      "--memory",
      "512m",
      "--cpus",
      "1",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges:true",
      "--label",
      "io.language-coach.owner=" + owner,
      "--label",
      "io.language-coach.purpose=disposable-wp2-synthetic",
      "--mount",
      "type=volume,source=" + volume + ",target=/data",
      "--mount",
      "type=bind,source=" +
        path.join(dir, "s3.json") +
        ",target=/config/s3.json,readonly",
      image,
      ...stage["object-data"].command.map((s) =>
        s === "-ip=object-data" ? "-ip=" + data : s,
      ),
    ]).trim();
    const g = docker([
      "create",
      "--name",
      gateway,
      "--user",
      "10001:10001",
      "-e",
      "XDG_CONFIG_HOME=/tmp/config",
      "-e",
      "XDG_DATA_HOME=/tmp/data",
      "--tmpfs",
      "/tmp:rw,size=16m,mode=1777",
      "--network",
      app,
      "--network-alias",
      "object-store",
      "--restart",
      "no",
      "--memory",
      "128m",
      "--cpus",
      "0.5",
      "--read-only",
      "--tmpfs",
      "/config:rw,size=4m",
      "--tmpfs",
      "/data:rw,size=4m",
      "--cap-drop",
      "ALL",
      "--cap-add",
      "NET_BIND_SERVICE",
      "--security-opt",
      "no-new-privileges:true",
      "--label",
      "io.language-coach.owner=" + owner,
      "--label",
      "io.language-coach.purpose=disposable-wp2-synthetic",
      "--mount",
      "type=bind,source=" +
        path.join(dir, "Caddyfile") +
        ",target=/etc/caddy/Caddyfile,readonly",
      stage["object-store"].image,
      "caddy",
      "run",
      "--config",
      "/etc/caddy/Caddyfile",
    ]).trim();
    docker(["network", "connect", control, g]);
    save("ownership", {
      owner,
      baseProject: state.project,
      before: raw.map((c) => ({
        id: c.Id,
        image: c.Image,
        mounts: c.Mounts,
        networks: Object.keys(c.NetworkSettings.Networks),
      })),
      pgPeers: Object.keys(
        json(["network", "inspect", state.project + "_application"])[0]
          .Containers || {},
      ),
      volume,
      volumeCreated: json(["volume", "inspect", volume])[0].CreatedAt,
      containers: [created, g],
      images: [image, stage["object-store"].image],
    });
    guard();
    docker(["start", created, g]);
    guard();
    console.log("WP2_STORAGE_PROVISIONED");
  } else if (mode === "bootstrap" || mode === "test") {
    guard();
    const service = base.services.tests,
      image = service.image,
      label = process.argv[4] || "wp2-storage";
    pg.assertFreshLabel(run, label);
    const name = owner + (mode === "bootstrap" ? "-bootstrap" : "-tests"),
      config = JSON.parse(
        fs.readFileSync(path.join(dir, "synthetic-credentials.json")),
      );
    const variables = {
      ...service.environment,
      LC_WP2_VALIDATION: "disposable-effects-only",
      WP2_EVIDENCE_LABEL: label,
      NODE_PATH: "/opt/m3a/node_modules",
      TS_NODE_PROJECT: "/workspace/lingua_ai_backend/tsconfig.json",
      WP2_OBJECT_ACCESS_KEY: config.a.accessKey,
      WP2_OBJECT_SECRET_KEY: config.a.secretKey,
      WP2_OTHER_ACCESS_KEY: config.b.accessKey,
      WP2_OTHER_SECRET_KEY: config.b.secretKey,
    };
    const asrFile = path.join(dir, "asr-configuration.json");
    if (fs.existsSync(asrFile)) {
      const asr = JSON.parse(fs.readFileSync(asrFile));
      variables.WP2_ASR_SERVICE_TOKEN = asr.serviceToken;
      variables.WP2_ASR_BINDING = asr.binding;
    }
    const args = [
      "create",
      "--name",
      name,
      "--user",
      service.user,
      "--workdir",
      service.working_dir,
      "--network",
      mode === "bootstrap" ? control : state.project + "_application",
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
      "io.language-coach.owner=" + owner,
      "--label",
      "io.language-coach.purpose=disposable-wp2-synthetic",
    ];
    for (const [k, v] of Object.entries(variables))
      args.push("-e", k + "=" + v);
    for (const m of service.volumes)
      if (m.type === "bind")
        args.push(
          "--mount",
          `type=bind,source=${m.source},target=${m.target}${m.read_only ? ",readonly" : ""}`,
        );
    // Existing media/recovery suites require the session's writable synthetic
    // evidence store. Mount only the exact named volume in the guarded base plan.
    if (mode === "test") {
      const evidence = service.volumes.filter(
        (m) => m.type === "volume" && m.target === "/evidence",
      );
      assert.equal(evidence.length, 1);
      assert.equal(evidence[0].source, "object-data");
      const name = base.volumes["object-data"].name,
        v = json(["volume", "inspect", name])[0];
      assert.equal(v.Labels["com.docker.compose.project"], state.project);
      assert(!state.before.volumes.includes(name));
      args.push("--mount", `type=volume,source=${name},target=/evidence`);
    }
    args.push("--mount", `type=bind,source=${dir},target=/effects,readonly`);
    if (mode === "test" && fs.existsSync(asrFile))
      args.push(
        "--mount",
        `type=bind,source=${path.join(root, ".release-validation/migration-wp2/asr-speech.wav")},target=/asr-synthetic.wav,readonly`,
      );
    if (mode === "test" && fs.existsSync(asrFile))
      for (const file of [
        "main.py",
        "config.py",
        "audio.py",
        "durable_jobs.py",
      ])
        args.push(
          "--mount",
          `type=bind,source=${path.join(root, "lingua_ai_pronunciation_service", file)},target=/workspace/asr-source/${file},readonly`,
        );
    args.push(
      "--mount",
      `type=bind,source=${path.join(root, "deployment/application-postgres/jest.effects-validation.config.cjs")},target=/workspace/deployment/application-postgres/jest.effects-validation.config.cjs,readonly`,
    );
    args.push(
      "--mount",
      `type=bind,source=${path.join(root, "deployment/local-effects")},target=/workspace/deployment/local-effects,readonly`,
    );
    if (mode === "test") {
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
      for (const [f, t] of pairs)
        args.push(
          "--mount",
          `type=bind,source=${path.join(run, "fixture-source/.release-validation", f)},target=${t},readonly`,
        );
    }
    args.push(
      "--entrypoint",
      "node",
      image,
      ...(mode === "bootstrap"
        ? [
            "-r",
            "ts-node/register/transpile-only",
            "/workspace/deployment/local-effects/bootstrap.ts",
            ...process.argv.slice(5),
          ]
        : [
            "/workspace/deployment/local-postgres/snapshot-tests.cjs",
            label,
            ...(process.argv[5] === "--all"
              ? process.argv.slice(6)
              : [
                  "--testRegex",
                  "application-effects.integration.ts$",
                  ...process.argv.slice(5),
                ]),
          ]),
    );
    // Do not persist the create arguments: they contain generated synthetic keys.
    const id = docker(args).trim();
    if (mode === "test") docker(["network", "connect", app, id]);
    guard(mode === "test" ? id : undefined);
    const fd = fs.openSync(path.join(run, label + ".log"), "wx");
    const r = cp.spawnSync(
      "docker",
      ["--context", "desktop-linux", "start", "--attach", id],
      { cwd: root, env, stdio: ["ignore", fd, fd], windowsHide: true },
    );
    fs.closeSync(fd);
    const exit = json(["inspect", id])[0].State.ExitCode;
    save(label + "-exit", {
      clientExit: r.status,
      exit,
      sourceHashes: initialSource,
    });
    guard(mode === "test" ? id : undefined);
    docker(["container", "rm", id]);
    guard();
    assert.deepEqual(sourceHashes(), initialSource, "HARNESS_SOURCE_CHANGED");
    console.log(label + ": " + exit);
    if (exit !== 0 || r.status !== 0) process.exitCode = 1;
    if (mode === "test" && exit === 0) {
      if (process.argv.includes("--testNamePattern")) {
        const result = JSON.parse(
          fs.readFileSync(path.join(run, label + ".json")),
        );
        assert(
          result.success &&
            result.numFailedTests === 0 &&
            result.numPassedTests > 0 &&
            result.numRuntimeErrorTestSuites === 0,
          "FOCUSED_JEST_FAILED",
        );
        save(label + "-focused-evidence", {
          passed: result.numPassedTests,
          skipped: result.numPendingTests,
          fullAcceptance: false,
        });
      } else pg.jestComplete(path.join(run, label + ".json"));
      assert.equal(
        JSON.parse(
          fs.readFileSync(path.join(run, label + "-source-verified.json")),
        ).unchanged,
        true,
      );
    }
  } else if (mode === "cleanup") {
    const { owned } = guard();
    save("retained-volume", {
      volume,
      reason:
        "Synthetic session data retained; no volume deletion authorized in this WP2 session.",
    });
    assert(
      !owned.some(
        (c) => c.State.Running && !["/" + data, "/" + gateway].includes(c.Name),
      ),
      "ACTIVE_TEST_PRESERVED",
    );
    for (const c of owned) {
      if (c.State.Running) docker(["stop", "--time", "15", c.Id]);
      const log = docker(["logs", "--tail", "1000", c.Id]);
      fs.writeFileSync(path.join(dir, c.Name.slice(1) + ".log"), log, {
        flag: "wx",
      });
      docker(["container", "rm", c.Id]);
    }
    for (const n of [app, control]) {
      assert.equal(
        Object.keys(json(["network", "inspect", n])[0].Containers || {}).length,
        0,
      );
      docker(["network", "rm", n]);
    }
    pg.assertOwned(state, inventory(), base);
    console.log("WP2_STORAGE_REMOVED_VOLUME_RETAINED");
  } else throw Error("MODE_REFUSED");
}
if (require.main === module)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
