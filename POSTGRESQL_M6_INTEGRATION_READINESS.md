# M6-F local integration and C1/C2/C3 blocker tracker

M6-F baseline: `c1f7c733138ddcf409d9663a2ed6fef29fa69510`, branch
`migration/postgresql-primary`. Current evidence:
`.release-validation/migration-m6-f/REPORT.md`. This is SELF-REVIEW, not an
external independent audit. M5 and M6-C/D reports retain historical evidence.

## Authoritative blocker matrix

The requirements and full closure criteria below are carried forward from the
M5 severity register and M6-D exact-invariant tracker. All three remain **CRITICAL
/ OPEN; full deployment closures 0/3**. Engineering progress does not redefine
the original acceptance criteria.

| C1/C2/C3 | Requirement | Current evidence | Missing proof | Engineering action | External action | Closure criteria |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | Independent non-rollbackable high water/floor: coherent app/authority/witness/config restore cannot forget acknowledged generations, history or effects. | ISOLATED DATABASE VERIFIED: existing generation/witness/physical-restore negatives and immutable manifests. SOURCE VERIFIED: INSTALL remains denied. All local stores share one host and administrator. | Independent retained floor/high-water/WAL provenance; actual restore principals and negative coherent-rewind tests; named independent approvers. | Preserve generation/restore checks; add no invented local trust root or INSTALL capability. M6-E revalidates affected M3-M6 protocol code. | Supply immutable/offsite retention, IAM/admin/restore separation and measured restore/revocation evidence; obtain independent operational review. | **Unchanged:** An application/authority restore cannot lower any acknowledged history/floor even with permitted restore credentials; independent retained proof survives coherent local rewind. Real negative restore/privilege tests, authenticated approvers and reviewed sequential INSTALL/import/reconcile required. |
| C2 | Every deployed writer/read/provider/startup/recovery path must use the same authenticated principal/store/generation and A0/CLOSE/adoption contract; no legacy or connection-string rollback escape. | DISPOSABLE STAGING VERIFIED: 20 DB-only HTTP paths. ISOLATED NEST/DB VERIFIED: sealed media profile, omitted-text edits and actual public writing/context-provider contracts. SIMULATED ONLY: inference in five paths. Three process/liveness contracts also use actual controllers. Existing multi-process stale-writer, leases/delivery fencing, CLOSE/OPEN, unknown commit and rollback/recovery tests remain relevant. No normal provider switched. | Full production middleware/readiness/abuse/allocation/provider graph; minimal metadata-role/reserve design; real fleet/session/credential/network/restart isolation; authenticated recovery ownership/takeover. | Keep unkeyed allocation, real effects, maintenance and unsupported routes unavailable. Recheck authority after inference; preserve bounded transactions and permanent receipts. No automatic takeover from expired delivery. | Inventory/drain/revoke every API, worker, job, CLI, SQL session, credential, old artifact and restart/rollback controller; demonstrate deployed startup/adoption and stale-writer rejection. | **Unchanged:** All deployed paths honor the same principal/store/generation/protocol; none can mutate after acknowledged CLOSE or revive legacy history. Full supported API/DTO/error/abuse/readiness/provider parity; bounded resources; supervised recovery identity/takeover; actual credential/session/network/restart negative tests. A delivery epoch cannot cancel arbitrary remote SQL. |
| C3 | No authorized deletion while a valid reference exists or can concurrently appear; exact owner/store/object/version/effect binding and durable uncertain-outcome recovery. | ISOLATED DATABASE VERIFIED: opt-in sealed SQL gate and ALWAYS triggers serialize ordinary post/receipt references with permanent exclusion, including stale snapshots, nested historical receipt references, MERGE/replica mode, races, crashes and replay. Actual Nest providers also execute against the extended schema. Privileged trigger removal still bypasses enforcement. Deletion actuator DISABLED. | Actual authenticated storage/public-key/UUID/owner/version bridge; enforceable coverage of every reference projection, privileged writer and restore path; deletion authorization, storage retention and uncertain-effect recovery. | Retain immutable exclusion requests and C2 intent/journal evidence. Reject current or receipt-only references, missing/contradictory evidence, stale authority/store and UNKNOWN commits. Issue no deletion capability. | Approve all-writer exclusion and privileged/restore controls; verify actual store authentication, identity, immutable versions/retention and destructive recovery with deployed principals. | **Unchanged:** No authorized deletion while any valid reference exists or can concurrently appear; durable exact principal/store/object/version/effect identity; real storage authentication/retention; restart and uncertain outcomes never duplicate effects or invent success. All reference writers, privileged paths and restore/reconcile transitions covered by reviewed exclusion. |

## Verification classes and runtime coverage

The report separates **VERIFIED IN DISPOSABLE STAGING**, **ISOLATED DATABASE/NEST
VERIFIED**, **VERIFIED IN SOURCE BUT NOT END-TO-END**, **SIMULATED ONLY**, and
**EXTERNAL/DEPLOYMENT EVIDENCE REQUIRED**. Unsupported contracts are not verified.
Exact suite counts, failures, source hashes and accepted reruns are in the report.
The M6-F broad attempt exposed 64 MiB Docker shared-memory exhaustion and a PG
backend crash in the retained test cluster. Fresh isolated plans use bounded
768 MiB memory / 256 MiB shm per PG container; retained containers are not resized.
No correctness assertion, SQL/role setting, timeout or schema seal is relaxed.

The current normal application has 33 controller method/path contracts. In the
explicit isolated composition there are **23 real runtime paths, five with
SIMULATED ONLY inference, and five unavailable paths**. These counts exclude
unsupported variants of an otherwise supported method/path and exclude CLI/
INSTALL/recovery operations; those exclusions remain material.

| Scope | Contracts and preserved boundary |
| --- | --- |
| 20 real DB-only paths | Login (1); users me/profile (2); lessons list/detail (2); progress snapshot/complete/reset/reset-receipt (4); flashcards all/due/review/delete (4); chat history/clear (2); community text create/edit/image-free delete/reaction/feed (5). Actual controllers, DTOs, Passport/JWT, principal reload, pinned store/generation, WriteTx, serializers, revisions and permanent receipts remain in use. |
| Three additional real runtime paths | GET /, /health and /health/live use actual AppController/AppService and HealthController contracts. These are process/liveness responses, not database, storage or fleet readiness. |
| Five simulated-inference paths | Card create/update, chat send, writing-check and pronunciation assess. Actual guarded multipart controller, DTO, public PronunciationService, providerJson, ProviderBudget, scoring and ordinary AI-disabled feedback fallback run locally. Transcription is fixed synthetic text; Whisper/Gemini is not run. Writing uses actual AiCoachService.checkWriting; card context uses actual AiContextService/providerJson; chat implements the existing PG provider contract. No real model availability/quality or production remote cancellation proof is claimed. |
| Two unavailable allocation paths | POST /auth/register and /auth/guest: no durable principal/allocation outcome recovery. Do not invent identity or exactly-once success after an uncertain unkeyed commit. |
| One unavailable media path | GET /uploads/community/:name: actual storage identity/version/owner bridge and serving/recovery are not composed. |
| Two unavailable operational/discovery paths | GET /health/ready and /compatibility. The actual health controller returns 503/no-store with all checks pending: an explicit unsupported provider, not verified readiness. Compatibility remains absent. The complete normal AppModule/readiness/discovery/lifecycle graph is still missing. |

M6-E adds safe omitted-text community edits using existing CAS/replay semantics;
text/image state is preserved and the revision advances as in the actual service.
Upload, replacement, removal, image-bearing deletion and legacy unkeyed card
mutations remain unavailable variants. Five simulated paths require the explicit
compile-time synthetic composition argument, never a deployable activation flag.
Writing and pronunciation are stateless: no chat/receipt writes or exactly-once inference claim.
Authority and principal are checked again after inference; no WriteTx is held
across writing/pronunciation provider work. Audio/DTO values are captured before
async admission. Actual provider error envelopes remain intact. Failed adapter
composition now releases allocated provider controls before rethrowing; the
retained real PG/Nest red/green test reproduces the old interval leak.
Provider refusals inside card/chat transactions use a private branded rollback
error, preserving 429/Retry-After without accepting arbitrary HTTP errors or
downgrading UNKNOWN commits. Synthetic transport uses the public service's normal
deadline; a separate 500 ms held-response test verifies timeout cleanup/recovery.

The synthetic inference transport cannot forward Gemini calls to the network,
even outside its private request scope; the Docker test network is also internal.
Each composition validates disposable mode before allocating timers/budgets.
Real ProviderBudget and public parser/error contracts run locally. This is not
the complete production HTTP abuse graph or a distributed budget proof.

## Inactive SQL media exclusion protocol

`media-exclusion.fixture.sql`, its raw-byte manifest and
`media-exclusion-schema.ts` add only an explicit **m6e-media** test profile over
the unchanged M2/M4-B schema. Closed/empty disposable migration, full catalog
sealing, immutable migration history and exact identity checks are required.
The old profile refuses the extension; the new profile refuses a missing/changed
guard, grant, function, trigger or manifest. No base migration or seal is relaxed.
No normal startup, CLI, AppModule, active provider or INSTALL invokes it.

All admitted post-image and mutation-receipt reference writes update a shared
gate row before checking permanent exclusion. Exclusion updates the same row
and scans both current posts and recursively nested frozen receipt results.
The row is **updated**, not just locked: an older RR/serializable writer gets a
serialization failure instead of reading a stale tombstone snapshot. ALWAYS
triggers protect INSERT/UPDATE/MERGE and replica-mode execution while enabled.
Neither runtime nor public roles can disable guards, change the gate or mutate
exclusion history. There is no new all-writer or destructive SQL privilege.

The coordinator retains A0 -> principal -> gate ordering, uses bounded SQL/lock/
transaction deadlines, binds the C2 object journal and immutable local bytes to
the exact object/owner/effect/namespace/store/generation/version, and records an
immutable operation request. Guard creation participates in the app WriteTx;
C2 pending intent/journal updates commit independently. Success requires the
app COMMIT acknowledgment and final authority observation. SQL, objects and
authority do **not** form an atomic transaction. Pending/orphan/contradictory
evidence and lost COMMIT responses never become a deletion permit.
Any existing deletion effect requires separate recovery and refuses this protocol,
including contradictory or superficially settled deletion-journal evidence.

M6-F adds a deterministic separate-process kill after the exclusion COMMIT but
before result delivery, verifying guard persistence and exact immutable replay.
Six independent checksum/size/version/owner/public-name/MIME contradictions must
refuse exclusion and leave deletion effects absent. Schema/seal/grants are unchanged.
After a crash, a durable app guard continues denying new covered references.
An app rollback may leave C2 pending/orphan evidence; it must be inspected/replayed
conservatively. No guard durability is claimed for a rolled-back transaction.
Receipt-only references remain references even after a post image is cleared.
Exclusion may conservatively retain objects indefinitely; it is not garbage
collection or permission to discard replay history.

This covers the two known SQL projections under ordinary enabled-trigger writers,
not privileged DDL, arbitrary future projections, external Mongo writers, actual
storage, or coherent restore. The privileged bypass is explicitly reproduced.
All results say deletionAuthorized=false and allWritersVerified=false. The
destructive actuator therefore remains **DISABLED**, and C3 remains OPEN.

## Future deployment trust checklist

Each operational item is **EXTERNAL PROOF REQUIRED**. Named approvals and protocol/
role design decisions are also required; no local fixture manufactures them.

| Item | Exact evidence needed | How to verify |
| --- | --- | --- |
| Independent authority retention | Resource/administrator identities, independently retained immutable high-water/floor/WAL/manifests and retention/quorum/failover provenance. | Observe an acknowledged generation/effect, coherently rewind every app-controlled store/config, and prove the independent retained floor rejects startup/replay. Same-host Docker volumes do not qualify. |
| Backup/restore permissions | Actual application, authority, witness, configuration and object backup/restore principals; IAM/grants and separate approval paths. | With deployed app restore credentials, attempt authority/witness restore and floor lowering and require denial; repeat authorized independent restore without losing the retained floor/history. |
| Administrative separation | Independent administrators, role trust policies, break-glass/retention permissions and audit records. | Demonstrate no single app administrator/restore/restart principal can coherently rewind authority, witness and pins; review quorum/approver delegation and negative privilege tests. |
| Durable high-water trust | Independently retained maximum acknowledged history, issued IDs/revisions, original source/conversion manifests, receipts, intents/deliveries/effects, object versions and pinned minimums. | Reconcile independently retained proof against backup/WAL/object-version recovery; reject missing, older, conflicting or self-authenticated app evidence. |
| Fleet-wide isolation | Complete API/worker/job/CLI/SQL/session/credential/network/artifact/restart/rollback inventory and revocation records. | Prime every writer before CLOSE, revoke/drain the actual fleet, restart old artifacts/credentials, and verify no old history can mutate or return as current after CLOSE/adoption. |
| Recovery ownership/startup gates | Authenticated durable coordinator identities, ownership/takeover approvals, delivery epochs, reserved capacity, supervision and UNKNOWN-outcome runbooks. | Exercise competing actual operators and restart while other instances run; show stale delivery rejection, no takeover from lease expiry alone, and startup refusal for pending/orphan/wrong-store/generation/floor evidence. Delivery epochs do not cancel arbitrary remote SQL. |
| INSTALL authorization | Named data/loss owner and independent operations/security restore/isolation approval; separately reviewed authenticated durable SEAL -> INSTALL(B CLOSED) -> IMPORT -> RECONCILE -> OPEN. | Review authorization records, explicit loss/continuity boundaries and protocol/recovery tests before separately authorizing implementation or production execution. INSTALL is currently disabled. |
| Actual media and privileged writers | Authenticated public-key/UUID/owner/version bridge, isolated storage credentials/namespace, retained versions and enforceable coverage of every reference writer and restore path. | Attempt post/receipt/raw SQL/DDL/legacy/restore races with actual privileges; demonstrate guard retention and UNKNOWN-effect reconciliation before any deletion dispatcher. Never infer storage identity from a URL. |
| CI/security and incident closure | Hosted required checks, scanning/push protection, artifact/trigger inventory; Atlas old credential/session rejection, role/network/activity and JWT remediation records. | Inspect enforced hosted policy and negative push/deployment/credential tests. No Atlas access, credential rotation or remote deployment is performed locally. |
| Real rollback/disaster recovery | Approved post-acknowledgment loss/forward-recovery policy and actual backup/WAL/object-version restore/failover records. | Run deployed-principal restore/failover/rollback drills with independently retained history; prohibit automatic connection-string rollback to stale Mongo after PG acknowledgment. |

Local topology/transactions/guards are LOCALLY VERIFIED only as documented. A
production minimal metadata-read role, fleet reserves, complete provider graph,
privileged exclusion and recovery ownership remain architecture decisions plus
external proof, not automatic consequences of local passing tests.

**INSTALL: DISABLED. NORMAL APPLICATION PG TRAFFIC: DISABLED. REAL DATA MIGRATED:
NO. MONGODB REMOVAL, REMOTE PUSH AND PRODUCTION RELEASE: NOT AUTHORIZED.**
