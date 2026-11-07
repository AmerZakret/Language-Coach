# M4-B inactive cross-database coordination

Baseline: `ed331e76478462967ce26cc5fecd898a4f8a76c7`. This document defines the
supported state machine before implementation. No production activation/cutover
is authorized. M2 remains the governing design; M4-A observations are not admission.

## Supported state machine

Only a pre-bound **synthetic** OPEN deployment is admitted. Existing authority
issued/state/audit/effect storage and identities are retained in a new disposable
authority cluster. A separate opt-in versioned extension adds durable CLOSE intents
and immutable steps; existing authority schema/bootstrap and Mongo paths are not
edited or run against existing volumes. Application PostgreSQL is a different
container, database, role set and retained volume. There is no shared transaction.

| State | Durable change | Next allowed action |
| --- | --- | --- |
| OPEN, no pending intent | A fresh authority snapshot may issue a private test admission bound to owner, timeline, generation, revision and app identity | A fenced database-only WriteTx or begin CLOSE |
| PREPARED | Under authority H0/state lock: exact request/owner/CAS, authority CLOSED at revision+1, intent and step 1 plus audit commit atomically | Apply/observe exact app CLOSE outside all authority locks |
| APP_COMMITTED | Exact app event/control barrier observed on a fresh app connection, then step 2 recorded in an authority-only transaction | Independently reread app evidence |
| VERIFIED | Exact fresh committed app evidence recorded as step 3, authority still CLOSED at begin revision | Complete only with no ACTIVE effects and unchanged binding/history |
| COMPLETE | Immutable step 4, intent completion, authority revision+1/audit; remains CLOSED | Inspect/exact latest-plan replay only; OPEN/allocate/adopt are unsupported |
| Unknown acknowledgement | No guessed result or regenerated IDs; pending intent retained | Reconnect, inspect exact original intent and actual committed app event; resume that same CLOSE |
| Rejected/aborted SQL attempt | No committed transition for that local transaction | Correct invalid input; never treat rejection as completion or auto-delete pending intent |

No ABORTED intent state, expiry, lease stealing or rollback-to-OPEN is invented.
A persisted CLOSE is resumed, not cancelled. Request identity, owner/coordinator
UUID, authenticated role, generation, timeline, store identities, expected revision/
control version and app event UUID are immutable. Concurrent different intents
conflict; duplicate exact most-recent steps are idempotent. Superseded/altered plans
fail closed. Coordinator UUID identifies the logical plan, not an authenticated
process identity; authenticated operator access remains a trust boundary.

## Lock/transaction invariants

Authority local operations take H0 `(110013,1)` then state/intent rows and commit
before any app connection/read/write/wait. No H→A edge exists in the supported
coordinator. Authority snapshot checks are primary MVCC reads, never advisory/row
locks. CLOSE never waits for effects while holding H0. Existing owner-bound effect
finish remains available; orphan resolution/revision rebind requires future work.
Unsafe legacy operator mutation grants are revoked in the disposable extension,
not in the active deployment. Existing source SQL/active grants are unchanged.

WriteTx pins a fresh real authority snapshot, takes app A0, checks persisted app
generation/store binding and immutable control evidence, rechecks authority before
the callback, then takes A1 owner → receipt → resource rows via existing M3 code.
Business data, receipts and fence increments commit on that same app client.
Final fresh authority validation precedes COMMIT. An old writer that passed its
last check may commit **before** a pending CLOSE app barrier; it cannot commit
after that barrier while retaining old A0. This is ordered barrier safety, not
instantaneous distributed revocation or atomic authority/app commit.

Only private active WriteTx handles dispatch to repositories. Forged, expired,
unfenced, cross-composition, concurrent, nested or wrong-owner use fails closed.
SQL errors and swallowed facade errors poison the transaction. No raw client,
pool or arbitrary success/authority callback enters the business facade. Bounded
database-only retry applies only to known-aborted serialization/deadlock, with
the original admission, operation key and absolute deadline. Unknown COMMIT,
connection loss, cancellation and lock timeouts are not automatically retried.

Supported facade: current user/profile, lesson completion, owner reset and exact
reset receipt recovery. Other M3 mutations remain separate inactive adapters;
provider/media/registration operations are not silently mapped to this facade.
Reset is a fenced app transaction with the existing permanent owner/key receipt,
not a new authority control intent per user. No cross-store mutation atomicity is
invented. Caller authentication is outside this test-only composition; it binds
the fixture principal once and does not accept another owner per operation.

## Recovery and explicit deferred gates

Before intent commit failure, inspect exact intent; absence is not success.
After PREPARED, authority remains CLOSED even if app is still OPEN. After app
commit/lost response, read its immutable event/control rather than repeat business
effects. Steps advance only in order with exact expected evidence. After COMPLETE
lost response, exact latest event/state replay returns prior completion; newer
state makes replay conflict. Process death never discards evidence or reopens.

OPEN, SEAL, INSTALL, IMPORT/store binding, RECONCILE, generation allocation,
emergency coordinator takeover, effect isolation/revision-rebind, real media,
provider/HTTP routing and production WriteTx are deferred. Test initialization is
explicit synthetic provisioning; it is not a production binding/OPEN protocol.
Generation-change tests distinguish synthetic administrator setup from validated
adoption. No multi-instance production/global fencing or restore independence
claim follows from disposable tests. Validation categories and exact evidence
will be recorded in `.release-validation/migration-m4-b/REPORT.md`.

## Implemented entry points and schema verification

`IsolatedAuthority` accepts only registered synthetic configurations with explicit
reader/operator identities, generated disposable database names and a verified
database marker. Connections are bounded and uncached; no live authority URL,
injected authority callback or fallback OPEN is accepted. The authority view
checks primary/version/durability, issued/audit continuity, app binding continuity,
protocol version and pending work. New functions are owned by a NOLOGIN role
with narrowly enumerated base-table permissions, fixed search_path and no PUBLIC
execution. The normal operator has only the new CLOSE functions plus inspection;
legacy transition/bind/adopt/reconcile mutation EXECUTE grants are revoked in the
new disposable schema. Immutable source issued/audit/object/effect evidence remains.

`IsolatedCloseCoordinator` exposes begin/apply/observe/record/complete/close for
that exact plan. Every method that claims app commitment reads real app evidence;
step 3 is a separate committed observation. A completed retry still verifies the
current app event/control tuple and never repairs a newer/restored state. SQL-side
evidence validation is a trusted operator attestation, **not** a cryptographic
cross-database proof; a malicious privileged operator is outside this boundary.
The request owner is `session_user`; the coordinator UUID cannot grant privileges.

`createIsolatedWriteRepositories` binds an admitted fixture principal to the M3
users/progress/reset implementations. Its separate private registry accepts only
live fenced handles, and errors from its facade poison the entire unit. No second
owner parameter exists. The SQL touch validates immutable app control/event,
generation, app instance and exact authority environment/storage. Fresh authority
checks happen before app acquisition, after A0 and before COMMIT. Existing M3
factories continue using FoundationTx and reject this new catalog. Other M3
domains are not implicitly promoted. No HTTP authentication or RLS guarantee is
claimed; authenticated principal derivation remains an integration prerequisite.

`migrations/coordination/{application,authority}` are separate single-step sealed
extensions, not edits to the six applied application migrations or active authority
SQL. Each manifest pins exact LF bytes, base/full catalog seals and its predecessor
boundary. Structural verification precedes metadata queries; committed history is
required even for idempotent migration. Seals cover roles/ACLs, functions/views,
constraints, indexes, triggers, types/defaults and the existing object-event sequence
definition (never its changing value). Unknown object families fail closed.
Initial apply additionally refuses connected legacy consumers, OPEN controls and
unsettled authority effects under its local migration lock. These checks are
point-in-time guards; the explicit synthetic confirmation is an isolation
attestation, not proof against an administrator starting a new old binary.
No down migration, automatic repair, CLI deployment or startup migration exists.

The M4-B Compose override creates two new PostgreSQL 17.9 services/volumes on the
new private M4-B network. It publishes no ports and mounts no existing authority
volume, developer dotenv or object store. Synthetic role credentials come from
the existing fixture example with separate role assignments; no credential file
is edited. Every fixture has a fresh app database-instance UUID. Server restarts
preserve the owned volumes and never remove prior databases or evidence.

## Evidence categories and self-review

**REAL-DATABASE VERIFIED:** the supported CLOSE and users/progress/reset WriteTx
paths run against separate real PostgreSQL clusters, including actual lock waits,
rollback, failed audit/event inserts, bounded pool exhaustion, real deadlock retry,
timeouts, invalid input, ownership isolation and immutable evidence. A test wire
proxy observes a real server COMMIT completion before dropping its response;
authority and app results remain unknown until exact reconnect inspection. Another
proxy pauses a writer after its last authority check and proves its allowed commit
occurs before the app CLOSE barrier. These are real database interleavings, not
mocked authority successes.

**MULTI-PROCESS VERIFIED:** two separate Node writer processes use their own pools
and the actual protocol; A0 serializes them and CLOSE rejects the delayed stale
writer. Separate coordinator processes are killed at PREPARED, app-persisted,
APP_COMMITTED and VERIFIED boundaries; the same plan resumes to one app event and
four immutable steps. Actual authority and app server restarts with a pending
intent preserve that intent and recover exactly once at the app event boundary.
This verifies this cooperating subset, not full multi-instance production fencing.

**SIMULATED ONLY:** synthetic administrator setup advances the real issued/state/
audit ledger to generation B using the old privileged transition function. Old
admission and an uninstalled new generation are rejected by real reads/guards, but
that setup is not a validated M4 generation-allocation/adoption/recovery workflow.
Initial synthetic binding/legacy OPEN and arbitrary restore/admin corruption faults
are fixture setup, not production protocols or real recovery attestations.

**NOT VALIDATED:** OPEN/import/restore adoption, every other control kind, object
store effects/reconciliation, global operator isolation/revocation, hostile database
administrators, cross-host topology/backup freshness, deployment capacity, all-domain
HTTP/provider/offline integration and unconditional multi-instance stale-writer
fencing. These continue to block activation and cutover.

Dedicated adversarial **self-review**, not external independent validation,
reproduced and corrected: missing migration receipts accepted as idempotent success;
swallowed concurrent handle use committing an earlier write; incomplete authority
environment/store binding at the app fence; and migration proceeding with a
connected legacy consumer. Valid-path tests also reproduced PL/pgSQL identifier
ambiguities, corrected with qualified names. Each correction has regression tests
and retained red/green logs. Fault injection after schema verification uses observed
database lock barriers, rather than weakening catalog validation. Fixture cleanup
also covers partial connection/provisioning failure.

All changes remain inactive. Application PG business traffic DISABLED; real data
migrated NO; MongoDB removal NO; remote push NO; production release NO. External
auto-deployment safety UNKNOWN. Global/multi-instance production fencing remains
UNVALIDATED even when this supported two-process subset passes.
