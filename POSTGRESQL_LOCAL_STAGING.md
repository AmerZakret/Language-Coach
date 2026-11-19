# Disposable LOCAL PostgreSQL staging

M6-F update: baseline `c1f7c733138ddcf409d9663a2ed6fef29fa69510`.
Current evidence: `.release-validation/migration-m6-f/REPORT.md`; the single
authoritative C1/C2/C3 matrix is in `POSTGRESQL_M6_INTEGRATION_READINESS.md`.
The original M6-D setup below remains the opt-in topology; M6-E adds no Docker
network, volume, image, storage service or normal-application activation flag.

M6-F adds actual root, timestamp-health and liveness controllers, bringing the
isolated inventory to **23 real runtime / 5 inference-simulated / 5 blocked** of
33 method/path contracts. Pronunciation now runs the actual authenticated bounded
multipart controller, DTO, public service, provider budget/parser/error/scoring
contracts with fixed local transcription and ordinary AI-disabled feedback fallback.
No Whisper or Gemini model is run. No PG transaction spans pronunciation work;
principal/store/generation/protocol admission is checked again before returning.
The double cannot forward its scoped provider requests to the network.

Readiness remains unsupported: the actual health controller returns 503/no-store
with every check pending. Compatibility, registration, guest allocation and media
serving remain unavailable. Pure liveness may return 200 while authority is CLOSED;
it is not business/fleet readiness. The full normal middleware/abuse/lifecycle graph
remains uncomposed and no normal provider or activation flag is changed.

M6-F initially reused the inspected retained M6-D disposable stores. Its broad
run reproduced Docker's 64 MiB shared-memory exhaustion and a PostgreSQL backend
crash/recovery; the failed stores/evidence are retained and stopped. Fresh plans
now give each of the three PG containers **768 MiB memory / 256 MiB shared memory**.
The helper does not resize/recreate retained containers or change SQL/role/deadline
settings. Final validation uses a fresh random project, network and five volumes;
the exact namespace, counts and preservation proof are retained in the report.
No existing development/user resource is changed. Tests retain a
new post-COMMIT/pre-delivery exclusion crash boundary, six contradictory media
journal cases and deterministic two-backend HTTP A0 contention/replay proof.
Deletion stays DISABLED; SQL/authority/object effects are not atomic. All nine
previously blocked paths and exact local resolutions are listed individually in
the M6-F report's AREA / BEFORE / AFTER / REAL PROOF / REMAINING GAP table.

M6-D; baseline `47be5e4b50b209df178533cd452a38c431c6dc6c` on
`migration/postgresql-primary`. Evidence: `.release-validation/migration-m6-d/REPORT.md`.
This is an opt-in synthetic harness, with real NestJS controllers, guards, DTOs,
services and PostgreSQL transactions. Normal AppModule and feature providers stay
on MongoDB. No production PostgreSQL flag, fallback or INSTALL capability exists.

16 November revalidation started at existing M6-D commit
`567da753d6f5c68d4903714cd6df6c5ef8f4d476`, the sole child of the requested
baseline. History was retained. Current evidence is under
`.release-validation/migration-m6-d/revalidation-20261116/` and
`run-154f047d9806/`; the dated report addendum records final acceptance.

## Run a fresh rehearsal

Prerequisites: the repository's Node/npm toolchain and installed backend dependencies;
Docker Desktop's `desktop-linux` context with the engine running. The runner reads
only the committed application-PG fixture template, never an active dotenv file.
Execute from the repository root:

```powershell
$run = node deployment/local-postgres/run.cjs create
node deployment/local-postgres/run.cjs up $run
node deployment/local-postgres/run.cjs test $run staging-first
node deployment/local-postgres/run.cjs restart $run
node deployment/local-postgres/run.cjs test $run staging-restarted
node deployment/local-postgres/run.cjs stop-backends $run
node deployment/local-postgres/run.cjs fixtures $run
node deployment/local-postgres/run.cjs pg $run pg-full
node deployment/local-postgres/run.cjs inspect $run
node deployment/local-postgres/run.cjs stop $run
```

Run these commands sequentially. Every operation rechecks the preserved Docker
inventory before acting; a concurrent container creation can make the inventory
incoherent and safely refuse the operation. Inspect the refusal and retry after
the other operation completes, retaining its evidence. All Compose invocations,
including execution of resolved plans, explicitly select the committed fixture
`.env.example`; ambient project/cwd dotenv discovery is never used.

`create` inventories Docker resources, chooses an unused `10.254.x.0/24` subnet
against every existing IPv4 network, and generates a random `lc-m6d-*` project.
It builds a unique image tag using the existing pinned tools Dockerfile and backend
lockfile. No existing container/image/volume is replaced. Each run owns five new
volumes: application, authority, witness, runtime-state and retained synthetic objects.
Databases and both backend processes have no host ports and share one internal network.
All restart policies are `no`; normal development Compose does not include this harness.

Initialization alone has disposable bootstrap credentials and `CHOWN` capability
for the new state/object volumes. Backend containers run as `node`, drop capabilities,
use read-only roots/source/state, and receive only runtime, metadata-operator and
authority-reader credentials. Each backend reserves one metadata connection, respecting
the unchanged SQL role limit of two. No web bootstrap/migrator/authority-operator
credential is supplied. Runtime state holds a generated synthetic JWT key, password
and database identity; it is never printed or tracked. These are test permissions,
not an approved production metadata-role design.

`fixtures` copies tracked/unignored source into a new dotenv-free snapshot, links
installed dependencies and runs six actual temporary-Mongo exporter suites. It does
not read Docker MongoDB data or Atlas. `pg` requires their fresh artifacts and mounts
them read-only. Source conversion uses the M6-A converter unchanged. Missing,
quarantined, incompatible or unbound CLOSED imports never become runtime success.
Jest exit status alone is insufficient: the runner also requires complete passing
JSON evidence with no skipped tests. It requires actual passed suite/assertion
records, matching suite and case totals, and no runtime/suite errors; fabricated
passing counters or missing/empty suite arrays refuse. Use unique labels; logs
refuse overwriting.

Before PG execution, the runner copies only allowlisted source, SQL and compiler/
test configuration into a fresh container-local tmpfs directory. It verifies the
source and destination hashes before and after testing, stores the file manifest beside the results,
and runs the same Jest suites and child processes there. This removes host bind-mount
latency from worker startup without changing worker or runtime deadlines. No dotenv,
user data, dependency tree or external endpoint is copied; fixtures remain separate.

The two backends must be stopped before coordination regressions: the test fixture
metadata role deliberately has only two connections. They can be reconstructed with
`restart`; use a fresh label for every subsequent test run. The staging suite stores
a permanent response proof in synthetic object storage and verifies identical receipt
replay after backend restart. It also disconnects only the generated application and
authority databases and restores their connection admission in `finally` blocks.

## Supported HTTP scope

Twenty database-only contracts: password login; users me/profile; public lessons
list/detail; progress snapshot/complete/reset/reset-receipt; flashcards all/due/review/
delete; chat history/clear; community text create/update/image-free delete/reaction/feed.
Principal comes from verified HS256 bearer and current database user; mutation
protocol/timeline headers and pinned store/generation remain mandatory. Card mutations
additionally require a durable idempotency key, including review/delete. The legacy
unkeyed-card request is deliberately unavailable in this staging contract.

Four additional paths use **SIMULATED ONLY** inference: flashcard create/update,
chat send and writing-check. Card/chat persistence is real; writing is stateless.
Actual AiContextService/providerJson and public AiCoachService.checkWriting run
with real local ProviderBudget/parser/error contracts and a private in-process
transport double. Chat uses the actual PG provider interface with local results.
The explicit compile-time synthetic composition argument never enables a remote
model. Provider URLs outside the private local scope fail closed; no real model
credential, socket or model-availability proof is involved.
Budget refusals preserve rollback, 429 and Retry-After; uncertain commits are never
reclassified as provider success/refusal. Normal public-service deadlines apply;
a separate short local held-response fault verifies timeout and budget cleanup.
Mongo-session callbacks from FlashcardsController are never invoked by the PG provider.
Inputs are captured before asynchronous admission; receipts preserve original payload
identity, current-resource/tombstone card replay and frozen chat/community responses.

Safe omitted-text community edits now preserve content and CAS/replay semantics.
Registration/guest allocation, real inference/pronunciation, media HTTP serving,
upload/replacement/deletion, full production readiness/abuse graph and INSTALL/import/
reconcile/adoption of converted targets remain unavailable. The production public API
and authorization semantics remain unchanged; this narrower harness is not AppModule.

## Media and restore boundaries

Object storage is the existing test-only immutable file store on the new object-data
volume, not SeaweedFS, S3 or a production storage emulator. Real C2 intents/journals and
PG references exercise object UUID/namespace/owner/version binding, replay, crashes,
UNKNOWN recovery and cooperating attach/exclude races. File and directory entries
are fsynced before success. Unsupported filesystem durability fails closed.

M6-E's opt-in `m6e-media` fixture profile adds a sealed SQL extension over the
unchanged M2/M4-B schema. A shared gate row is updated by both exclusion and ALWAYS
triggers on post-image and mutation-receipt reference creation. Permanent exclusions
block ordinary SQL/MERGE/replica-mode writers; stale RR/serializable writers fail
instead of missing a new tombstone. Current and recursively nested immutable receipt
references are checked. Catalog/history/identity checks and bounded transactions
remain mandatory; legacy profiles refuse this extension. This profile is exercised
by direct real PG and actual Nest HTTP tests, not silently installed into retained
runtime state or the normal application.

The deletion actuator remains disabled. Privileged DDL can remove the guard, and
other projections/restore paths and actual storage are not proven. The original
cooperating profile still cannot exclude arbitrary SQL. Objects, journals,
pending attempts, versions and receipts are retained. PostgreSQL and objects are not
atomic. No actual SeaweedFS endpoint/object is accessed.

Application, authority and witness use separate physical PostgreSQL containers and
volumes, but share Docker's host/administrator/restore domain. Runtime-state, objects,
configuration and all three database histories can be coherently rewound. This does
not establish independent high-water retention, fleet isolation or INSTALL authority.
Imported M6-A targets remain CLOSED and unbound; successful reconciliation never
authorizes serving them. Same-lineage OPEN/adoption remains an isolated protocol test.

## Safeguarded teardown

`stop` validates project/service/network/mount ownership and compares every pre-existing
container's identity, status, mounts and networks plus retained volume names. It stops
only inspected IDs belonging to the generated project. The runner has no removal,
prune, volume-delete or Compose-down command. Containers, volumes, evidence and failed
attempts remain retained. A changed baseline or uncertain isolation refuses the operation.
Do not manually reuse a failed namespace: generate a fresh run instead.

## Reuse known disposable databases for M6-E

For the specifically retained M6-D project, first inspect its exact identity and
all baseline resources. `start-databases` admits exactly one stopped owned container
for each of application/authority/witness, then starts only those inspected IDs.
It refuses missing/duplicate/running services or changed isolation. It never calls
Compose up, changes credentials or mounts another volume. Use sequential commands
and new evidence labels. Stop on unexpected state; do not modify unrelated projects.

```powershell
$run = '.release-validation/migration-m6-d/run-154f047d9806'
node deployment/local-postgres/run.cjs inspect $run
node deployment/local-postgres/run.cjs start-databases $run
node deployment/local-postgres/run.cjs pg $run m6e-new-pg
node deployment/local-postgres/run.cjs restart $run
node deployment/local-postgres/run.cjs test $run m6e-new-http
node deployment/local-postgres/run.cjs stop $run
node deployment/local-postgres/run.cjs inspect $run
```

The retained fresh synthetic parity/converter artifacts can be reused only after
source/schema/manifest equivalence is checked. Tests create new random candidate
databases and synthetic object directories within the known disposable volumes;
earlier candidate histories and files are retained. The web runtime fixture itself
keeps its existing pinned state. This reuse touches only the authorized disposable
test stores, never MongoDB, Atlas, old authority/object projects or user databases.

Source binds admit only the expected source/SQL/configuration paths and container
destinations. Recursive checks reject dotenvs, symlinks/junctions and special files;
binding a repository ancestor cannot expose ignored credentials. Writable results
must target that exact run, preserving other runs. Alternate Compose secrets,
configs and device inputs refuse. These are local safeguards, not protection
against a hostile Docker administrator or a production restore trust boundary.
Evidence ancestors are checked before directory creation; an exclusive run mkdir
refuses existing directories and junctions before any plan/evidence write.

Production high-water trust UNVERIFIED; INSTALL DISABLED; normal-app PG traffic
DISABLED; real data migrated NO; MongoDB removal, remote push and production release
are not authorized. Required external proofs and decisions remain in the readiness
tracker and M6-D report.

## Requirements before an actual deployment

| Requirement | Classification and concrete acceptance proof |
| --- | --- |
| Local staging boundaries | LOCALLY VERIFIED: inspected project/network/mount/credential isolation, real HTTP transactions and preserved baseline resource inventory. |
| Independent authority retention | EXTERNAL PROOF REQUIRED: independent administrators, immutable offsite high-water/floor/WAL retention, provenance and a negative coherent-restore drill. |
| Backup/restore permissions | EXTERNAL PROOF REQUIRED: actual IAM/grants show app restore principals cannot restore authority/witness or lower the retained floor; test with those principals. |
| Fleet fencing | EXTERNAL PROOF REQUIRED: inventory every API/worker/CLI/SQL/session/credential/network/restart/rollback writer; demonstrate revocation, startup rejection and A0 adoption across the actual fleet. |
| INSTALL authorization | ARCHITECTURE DECISION REQUIRED: name data/loss and independent restore approvers; design authenticated durable SEAL/INSTALL/IMPORT/RECONCILE/OPEN and recovery ownership before separately authorizing implementation. |
| Media object isolation | ARCHITECTURE DECISION REQUIRED: choose enforceable all-writer reference exclusion and immutable public-key/UUID/owner/version mapping; EXTERNAL PROOF REQUIRED for real endpoint authentication, retention and privilege/restore tests. |
| CI/secrets | EXTERNAL PROOF REQUIRED: hosted required checks, push protection, scanner enforcement and external hosting/webhook trigger inventory. Local scans do not establish hosted enforcement. |
| Atlas incident closure | EXTERNAL PROOF REQUIRED: old credential/session rejection, roles/network/activity review and remote JWT remediation evidence; no Atlas access is performed locally. |
| Rollback/disaster recovery | ARCHITECTURE DECISION REQUIRED: approve loss boundaries and forward recovery after first PG acknowledgment; EXTERNAL PROOF REQUIRED for real backup/restore/failover/rollback and object-version recovery drills with deployed principals. |
