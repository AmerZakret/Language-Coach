# PostgreSQL integration readiness — M4-H

## M4-H inactive token-bound service and synthetic provider adapters

Baseline `00dab9c8fc7ef526e13cca0f9f74db5a18c6b9ee`. Overall **PARTIAL**.
Explicit synthetic configuration pins timeline/generation; each command verifies
HS256 JWT/expiry/subject, reloads the principal and uses existing owner-bound M4
WriteTx. Profile, completion/reset/recovery, Flashcards, Chat and Community text/
reactions now have a token-bound inactive facade. Flashcard create/update and Chat
send use pure synthetic generation only. Real provider work remains deferred.

Media gains authenticated owner-scoped observation of the retained C2 journal,
exact authority/app binding and existing PG reference/version assessment. Durable
pending/unknown evidence is preserved across adapter reconstruction; every result
denies deletion and authority completion. Upload/delete dispatch stays disabled.
No real media object or external inference is accessed; no distributed atomicity
or production cutover safety is claimed.

Complete 23-boundary request/write/effect matrix, adapter contracts, scope labels
and deployment trust checklist: [POSTGRESQL_M4H_ADAPTERS.md](POSTGRESQL_M4H_ADAPTERS.md).
Detailed evidence, failures/corrections and self-review (not independent review):
`.release-validation/migration-m4-h/REPORT.md`. Production high-water trust remains
UNVERIFIED; INSTALL and PG business traffic remain DISABLED. No active Mongo
behavior, runtime provider or HTTP routing changes. Real data migrated NO;
MongoDB removal, push and production release remain unauthorized.

## Historical M4-G assessment

## M4-G inactive domain fencing and media assessment

Baseline `28c5c3483813f7f959dc45f11e30db291a40f6c6`. Existing WriteTx now also
composes flashcard review/delete, Chat clear, and Community text create/edit/delete
and desired reactions. All seven operations require the existing private fenced
transaction/principal/timeline and keyed permanent receipts. Context-generating
flashcard create/update, Chat send, image upload/replace/remove, registration/auth
and destructive maintenance remain unsupported. No runtime provider is switched.

The manager rejects unawaited/overlapping facade operations between SQL calls and
the domain factory binds the exact real manager to its repository scope. Existing
authority checks, A0/owner/receipt/resource order, whole-transaction rollback and
unknown-COMMIT rules are retained. M3 repositories remain isolated test components;
raw DB credentials/hostile code are outside cooperating facade guarantees.

New media reconciliation is **PARTIAL: read-only assessment** of existing durable
C2 object/effect/event evidence plus authority-bound PG references and explicitly
synthetic retained-version observations. PENDING/UNKNOWN/INCONSISTENT never authorize
actions; COMPLETE means only observed consistent evidence. Every result denies
deletion and authority completion. No object dispatch, permit release, storage
mutation, adoption, orphan reaping or PG/S3 atomicity is introduced.

Exact write-path matrix/protocol/review:
[POSTGRESQL_M4G_DOMAIN_MEDIA.md](POSTGRESQL_M4G_DOMAIN_MEDIA.md).
Operational trust requirements:
[POSTGRESQL_M4_TRUST_DECISION.md](POSTGRESQL_M4_TRUST_DECISION.md).
Production high-water trust remains UNVERIFIED; INSTALL remains DISABLED.
Detailed validation and Codex SELF-REVIEW, not external independent verification:
`.release-validation/migration-m4-g/REPORT.md`. Application PG business traffic
DISABLED; real data migrated NO; MongoDB removal/push/production release NOT authorized.

## Historical M4-F assessment (scope at that checkpoint)

## M4-F inactive INSTALL assessment and quarantine native import

Baseline `d989c2c5c7e074e5175b410533443cb9c7a13e1e`. INSTALL and authority IMPORT
binding remain **DEFERRED and unconditionally denied**. A new read-only assessment
requires the exact completed/current witnessed SEAL and intact source evidence;
its frozen result always denies INSTALL/import authorization. Independent
production high-water retention and old-actor process/credential/network isolation
remain **BLOCKED BY EXTERNAL TRUST**. App metadata and checksums do not prove them.

The optional physical harness now rehearses native PostgreSQL transport of the
synthetic sealed restored store into fresh quarantined candidate databases. It
preserves original lineage/immutable evidence, verifies artifact provenance,
native constraints, all-table counts/content and full reviewed catalog, tests real
interrupted transaction rollback/restart, and denies runtime connections. This is
**PARTIAL generation/store import: quarantine transport only**, never generation
installation/adoption, store binding, conversion, reconciliation or OPEN.

| Invariant | Status / evidence scope | Remaining activation blocker |
| --- | --- | --- |
| Highest generation/revision | Independent M4-E checkpoint plus pinned minimum; fresh real/physical tests | Retained production trust owner/quorum/restore authorization and maximum acknowledged history |
| INSTALL prerequisites | Read-only exact complete witnessed SEAL assessment; all mutators denied | External isolation proof plus reviewed durable INSTALL intent/SQL/recovery |
| Native store transport | Quarantined synthetic pg_dump/transactional restore, strict catalog/content verification | No authority IMPORT binding, M2 converter, production artifact authorization or promotion |
| Restore/recovery | Actual older app/authority copies; unchanged source lineage; SEAL restart and quarantine rollback/replay | INSTALL-specific lost-response, ownership transfer and promotion not implemented |
| Concurrent workers/writers | Existing real separate-process CLOSE/OPEN/SEAL fences; same-run import worker refusal | Global fleet fencing and all runtime adapters unproved |
| Domain/media | Existing me/profile/completion/reset subset; all M3 repositories inventoried | Flashcards/Community/Chat/catalog/auth/maintenance providers and durable external-effect/version reconciliation |

No applied migration bytes, active providers, Mongo authority logic, deployment
configuration or application traffic mode change. Full protocol/trust/failure
model: [POSTGRESQL_M4F_INSTALL_IMPORT.md](POSTGRESQL_M4F_INSTALL_IMPORT.md).
Current evidence and deliberate **SELF-REVIEW**, not independent external review:
`.release-validation/migration-m4-f/REPORT.md`. Application PG traffic DISABLED;
real data migrated NO; MongoDB removal, push and production release NOT authorized.

## Historical M4-E assessment (scope at that checkpoint)

## M4-E inactive witnessed SEAL and physical restore safety

Baseline `853ad7a30aec468af128631af1ef4aba1d1b7464`. The new synthetic profile
adds a third PostgreSQL checkpoint store outside the app and authority restore
sets. Authenticated authority observations form an append-only, checksum-linked
floor; reader configuration requires an explicit minimum checkpoint ID. Supported
writers require fresh authority state to match the latest retained checkpoint.
Missing/stale/unavailable/contradictory evidence fails closed. There is no app-data
fallback or automatic checkpoint bootstrap from a restored application.

SEAL now has durable authorization, exact source/target expectations, atomic app
CLOSED barrier/immutable receipt, monotonic authority steps, delivery-fenced recovery
and independent authorization/completion checkpoints. It keeps source A and all
business/receipt evidence while authority remains MAINTENANCE on witnessed B.
Already-CLOSED source is observed without a fabricated close or version increment.
No authority lock/client spans app or checkpoint SQL; no distributed transaction
is claimed. Unknown commits require fresh retained evidence, never guessed success.

INSTALL and generation/store import remain **DEFERRED and explicitly denied**.
The checkpoint proves retained observations in the test topology. It does not prove
fleet/process/credential/network isolation, loss approval, irreversible retention
or production authority restore authorization. These are required before INSTALL,
binding/import and RECONCILE can safely precede OPEN. Synthetic B allocation uses
the existing administrator fixture and is not a new validated issuance protocol.

| Invariant | Implementation status | Test type | Result | Limitation | Activation blocker |
| --- | --- | --- | --- | --- | --- |
| High-water isolation | Independent checkpoint, pinned minimum, strict writer checks | Real three-store and physical older-authority copy | Verified scoped scenario; overall PARTIAL | Trust anchor/config must remain retained independently | Production trust owner, retention, quorum and restore proof |
| SEAL | Durable intent/steps, exact A/B tuple, unchanged source lineage and evidence | Real DB, separate processes and physical restored OPEN A | Supported subset verified | No generation/store rebinding | Independent operational isolation before subsequent installation |
| INSTALL | Explicit denial; no mutation/success path | Real profile refusal | DEFERRED | No approved external isolation witness | Design and validate authorized isolation + INSTALL intent |
| Store import | Explicit denial; M4-D assessment retained | Real mismatch/refusal, physical copy provenance | DEFERRED | Physical copy is not adopted generation import | Complete INSTALL/IMPORT/RECONCILE and conversion proof |
| Physical restore | pg_basebackup/WAL/manifest, pg_verifybackup, new empty volumes | Actual app/older-authority copies, partial-copy SIGKILL, corrupt manifest, server restart | Verified disposable scope | No real backup or production RPO/RTO/HA | Authorized physical restore/cutover rehearsal |
| Recovery | SEAL discovery, exact replay, M4-D execution epochs and checkpoint recovery | Real uncertain authority/app/checkpoint COMMIT, SIGKILL and restart | Verified tested subset | No ownership takeover or unkeyed business recovery | Operational manual-state procedures and remaining protocol kinds |
| Multi-instance fencing | Cooperating execution and writer fences | Separate workers, stale process, actual generation mismatch | PARTIAL | Shared trusted operator, no global instantaneous revocation | Fleet isolation and full production topology tests |
| All-domain adapters | Existing profile/learning/reset subset | Full applicable repository/coordination regressions | PARTIAL | Catalog/flashcards/Community/Chat/provider/maintenance adapters missing | Complete authenticated transaction/effect integration |
| Media/effects reconciliation | No-effects guard and read-only planning | Existing reference/role negatives rerun | DEFERRED external effects | No storage inventory/version reconciliation | Retained-version proof and media operation binding |

The physical negative control demonstrates that a coherent old app SQL fence can
accept its old metadata. The supported witnessed transaction path rejects restored
writers using independent current evidence. No hostile-holder-of-DB-credentials
guarantee or app-metadata-only anti-rollback claim is made. A coherent rewind of
every trusted anchor/configuration remains outside the validated boundary.

Only freshly labeled disposable clusters/volumes are backed up or copied; original
authority/checkpoint data are preserved outside app restore. Failed partial/corrupt
copies and all evidence volumes remain retained. Active Mongo/authority code,
providers, HTTP routes, credentials and applied M3/M4-A/B/C/D migration bytes stay
unchanged. No new path is installed by startup or enabled for business traffic.

Exact protocol: [POSTGRESQL_M4E_RESTORE_SAFETY.md](POSTGRESQL_M4E_RESTORE_SAFETY.md).
Accepted evidence, detailed failure matrix and dedicated **SELF-REVIEW** (not
external independent verification): `.release-validation/migration-m4-e/REPORT.md`.
Application PostgreSQL traffic remains DISABLED; cutover readiness is not claimed.

## Historical M4-D assessment (scope at that checkpoint)

## M4-D inactive recovery and import assessment

Baseline `6c0aa094f41529ccc87fd00f80899cc16d01c101`. Supported CLOSE and
same-lineage OPEN now have durable pending-request discovery and an explicit,
bounded recovery orchestrator. The authority stores append-only delivery epochs,
attempts and outcomes. A newer delivery fences older authority progression in the
same H0 transaction, including an original executor without a delivery token.
Each delivery retains the original intent/coordinator authorization; there is no
lease expiry, ownership transfer or automatic startup/background worker.

All app operations remain exact-plan idempotent actions. An older local app commit
may finish before a newer recovery pass observes the barrier; it cannot finalize
authority after its epoch is superseded. Authority epochs do not cancel remote SQL.
Application fencing and fresh final authority checks remain required. Attempt and
outcome commits are independent from app and authority timeline transactions;
unknown acknowledgments require durable same-delivery inspection. No transaction
or shared snapshot spans the databases. Eight new deliveries per intent is a hard
bound; exhaustion preserves evidence and requires manual review.

Generation/store work is **PARTIAL: assessment/provenance only; adoption DEFERRED**.
Read-only source inspection and immutable authority assessment bind actual source
generation/timeline/control/inventory/schema and current independent authority.
Authorization is literal boolean false. No method issues a generation, installs a
lineage, changes binding or reports an import committed. M2's independently retained
high-water and process/credential/network isolation cannot be inferred from internal
SQL counts or a supplied hash. SEAL, INSTALL, IMPORT and RECONCILE require their own
sequential intents, physical restore/conversion and object evidence before adoption.
Synthetic administrator generation changes exercise refusal, not an implemented
generation-allocation/import protocol or authority anti-rollback witness.

| Invariant | Implemented | Real test | Limitation |
| --- | --- | --- | --- |
| CLOSE / OPEN | Retained M4-B/C steps with fenced recovery progression | Real two-store operations, stale epochs and original executor rejection | Same lineage/store only |
| Generation/store import | Read-only inspection plus immutable BLOCKED provenance | Actual source/authority generation mismatch and strict evidence validation | No issuance, SEAL/INSTALL/import/adoption or physical restoration |
| WriteTx fencing | Existing single-client A0/adoption/owner contract | M3/M4-A/B/C regressions and post-recovery stale admission | Principal-bound profile/completion/reset subset |
| Recovery orchestration | Durable discovery, exact request, delivery epochs, append-only outcomes, bounded pass | Competing workers/processes, SIGKILL, lost app/authority/outcome COMMIT response, database restart | No ownership transfer, repair, unkeyed business replay or general job system |
| Multi-instance fencing | Same-authorized-plan delivery progression fenced under H0 | Paused stale process; overlapping app commit and newer recoverer | Overall PARTIAL; no production/HA/global revocation proof |
| Media / full domain | Read-only no-effects boundary; domain adapter register | Existing media-reference/permission failures and repository regressions | External effects and remaining runtime domains deferred |

The authority extension is a separately sealed opt-in successor; applied M3/M4-B/C
SQL/manifests and app schema remain unchanged. Old authority consumers reject the
new catalog. All constructors still require explicit synthetic configuration;
production providers, HTTP routes, Mongo safety and active authority code stay
unchanged. Exact invariants, lock order, domain adapter inventory and unsupported
transitions: [POSTGRESQL_M4D_RECOVERY.md](POSTGRESQL_M4D_RECOVERY.md).

Detailed accepted evidence and adversarial **SELF-REVIEW**, not external independent
validation: `.release-validation/migration-m4-d/REPORT.md`. Before application PG
activation: implement reviewed sequential generation/store adoption with independent
high-water/isolation evidence, physical restore and media/version reconciliation;
complete remaining domain/provider/HTTP/authentication adapters; validate production
durability/failover and old-actor isolation; resolve M3 compatibility/capacity gates
and obtain independent review. Global fencing and cutover readiness remain unproven.

## Historical M4-C assessment (scope at that checkpoint)

### Retained M4-C coordination foundation

M4-C baseline `1faf33e64c137663e548f1f486877e58bc53bb8a`, branch
`migration/postgresql-primary`. M3 domain coverage remains **PARTIAL** as recorded
below. M4-B's real two-database CLOSE and principal-bound WriteTx subset is retained.
M4-C adds **same-lineage resume adoption**, not converted/restored-store IMPORT or
new-generation rollout. Exact implementation/state transitions are in
[POSTGRESQL_M4C_PROTOCOL.md](POSTGRESQL_M4C_PROTOCOL.md); M4-B history is in
[POSTGRESQL_M4B_COORDINATION.md](POSTGRESQL_M4B_COORDINATION.md).

The two PostgreSQL services are independent transaction/restore boundaries.
Authority H0 is released before acquiring application A0. OPEN persists authority
authorization while CLOSED, adopts the application under A0, verifies durable
application evidence, then opens authority last. The new transaction-local guard
requires the application's exact adoption identity/hash/event/control version to
match fresh authority metadata, in addition to generation/revision/store checks.
Admissions from before CLOSE remain invalid after reopening the same generation.
An in-flight commit may precede the completed application CLOSE barrier; this is
not instantaneous global revocation or an atomic cross-database transaction.

All new code requires explicit synthetic configuration/confirmation and a new
sealed schema profile. Original consumers reject the successor catalog. No Nest
provider, HTTP path, active MongoDB safety code or active authority SQL is changed.
Only newly provisioned disposable databases receive the versioned extensions.
Applied M3/M4-B migration bytes, manifests and existing commit history are retained.

| Invariant | Test method | Result | Limitation |
| --- | --- | --- | --- |
| CLOSE orders authority CLOSED before A0 and preserves evidence | Actual two-DB operations, blocked separate-process writer, immutable audit failure | Verified for inactive subset | No production coordinators or old deployment isolation |
| OPEN requires latest completed CLOSE and opens authority last | Durable phases, conflicts, duplicate delivery, privilege denials | Verified same-lineage subset | No issuance, restored-store adoption, SEAL/INSTALL/IMPORT |
| Supported WriteTx matches current adoption before effects | Real old-event rewind regression, stale admissions, direct SQL token rejection, owner tests | Verified subset | me/profile/completion/reset/recovery only; no all-domain provider |
| Unknown commits do not return success | Wire proxy drops real COMMIT responses; fresh durable recovery | Verified tested boundaries | No cross-store atomic commit; unkeyed writes stay ambiguous |
| Recovery survives process/database restart | SIGKILL at durable phases, separate service restarts, exact-plan replay | Verified tested boundaries | No cancellation, takeover, corruption repair or deployment orchestrator |
| Multi-instance stale admission cannot survive CLOSE/reopen | Separate worker process admitted before CLOSE, released after OPEN | Verified tested subset; overall PARTIAL | New-generation, production topology and all writers unvalidated |
| External media/effects remain fail closed | Read-only obligations planner, metadata reference rejection, revoked effect admission | PARTIAL; external recovery DEFERRED | Empty metadata is not storage proof; no byte mutation or storage reconciliation |

Recovery outcomes are `VERIFIED_COMMITTED`, `VERIFIED_REJECTED_ABORTED` (invalid
input only), `PENDING_RECOVERY`, and `INCONSISTENT_MANUAL_INTERVENTION`. Valid absent
intents/receipts remain pending. Contradictory or superseded evidence is retained
and blocked. Recovery reads and exact retries have bounded database operations;
there is no automatic indefinite retry. Historical owner/key/timeline reset
inspection is a separate read-only diagnostic, not a new authentication boundary
or a replacement for the fenced business recovery endpoint.

The new manifests seal full catalogs, roles/ACLs and immutable migration histories,
and bind exact M4-B predecessor digests. The deliberately bounded adoption inventory
hashes twelve business/evidence tables (10,000 rows / 4 MiB JSON, statement timeout),
returns no row payload, and requires no application media references or authority
object/effect obligations. Completed replay permits subsequent legitimate business
writes; incomplete adoption must still match its pre-open inventory.

Validation and adversarial **SELF-REVIEW**, including failing reproductions and
corrections, are recorded in `.release-validation/migration-m4-c/REPORT.md` with
detailed local logs. This is not external independent validation. Additional gates
before any business activation: reviewed generation/store import and restore
adoption, old-process/coordinator hard isolation, production-role rollout and
topology failure tests, all-domain/provider/HTTP adapters, capacity/pagination and
legacy ordering decisions, media version/reconciliation proof, and independent
review. No PostgreSQL cutover readiness is claimed.

## Historical M4-A assessment (scope and evidence at that checkpoint)

Baseline: `migration/postgresql-primary`,
`a54e0be61f1dca353b6f07cd3988209dd8365c80`. M3 readiness is **PARTIAL**.
This is a fresh source/contract review by the implementing agent, followed by an
adversarial **self-review**, not external independent validation. The M2 design
and its unresolved acceptance gates remain applicable. MongoDB is still the only
business database. No provider wiring, active Mongo implementation, authority
implementation, applied migration bytes, grants or manifest has changed.

## M3 coverage and compatibility review

Compared the M3-A/B1–B5 adapters, SQL, actual service/schema/receipt/transaction
contracts, authority/recovery implementation and B5 evidence. M2 inventories 13
source families, 14 domain/control tables and three operational tables. All 17
tables now have an explicit column mapping inventory checked against sealed DDL.
Implemented below means isolated persistence; **every production write remains
unsupported**. No passing repository was rewritten.

| Source → target | Completed isolated operations | Missing operations / dependencies / compatibility |
| --- | --- | --- |
| users → users | Exact ID/email lookup, create, profile patch; progress XP/epoch/revision updates | Authentication-derived owner and runtime WriteTx required; no account-delete contract exists |
| lessons → lessons | Logical ID detail, filtered list/projections | Privileged catalog replacement/write workflow, tied/natural order disposition; no startup seeding |
| progresses → progresses | Repeatable snapshot, owner reads, completion, score improvement/one award | Integrated admission, epoch errors, malformed historical award/owner disposition |
| progressresets → progress_resets | Atomic reset, permanent receipt, recovery GET/replay | Fenced recovery retains barrier even on GET; cannot infer provenance or replay a missing reset |
| flashcards → flashcards | Owner CRUD, due/all, SRS review/history and matching-word update | Real context/provider deadlines, raw-language alias/natural/tied winners; preserve JS calendar/timezone |
| flashcardoperations → flashcard_operations | Permanent complete owner/type/key receipts, current-resource/tombstone replay | Integrated receipt provenance/recovery; no TTL/cascade or fabricated legacy timeline |
| communityposts → community_posts | Read/feed/create/edit/delete/CAS; synthetic media; least-privilege reference existence | Real prepare/delete-intent/cleanup, reserved reference pool, ordering/capacity; arbitrary old media cannot be destructively changed |
| communityposts.likes → community_likes | Unique desired membership, parent serialization, derived count, ordinals | Actual Mongo set-array order differs; malformed/duplicate members and stored count drift require import disposition |
| mutationreceipts → mutation_receipts | All six Chat/Community types, atomic frozen completion/replay | Incomplete/corrupt legacy results, real effects, global timeline and HTTP error integration |
| chatmessages → chat_messages | Atomic pair, filtered history/latest-50, clear | Provider invocation/cancellation and final authority check; legacy half-pairs remain evidence, not repaired |
| chatbarriers → chat_barriers | Owner/canonical-language upsert/lock/revision, send/clear ordering | Runtime F before owner/barrier; unsupported numeric/type history requires disposition |
| timelinecontrol → application_timeline_control | Sealed DDL/inspection; M4-A experimental app-local touch/CLOSE | No production function migration, generation binding, WriteTx, initialization/OPEN/SEAL/INSTALL/IMPORT |
| timelinecontrolevents → application_timeline_events | Immutable DDL; M4-A experimental atomic CLOSE event/exact replay | Durable authority intent/step binding and all other production operator transitions |
| progressauditrepairs → progress_audit_repairs | Owner-scoped audit reader under audit role | Apply/rollback needs maintenance, fingerprints and epoch/write-revision CAS; Mongo mutates receipt status, PG evidence is immutable. INSERT alone is insufficient |
| new → database_identity | Explicit synthetic provisioning and verification | Independent production storage/topology/restore attestations |
| new → schema_migrations | Sealed six-step transactional runner/history | Reviewed forward migrations only; no automatic repair/startup migration |
| new → cutover_receipts | Immutable schema/constraints | Authorized conversion/adoption writer and complete backup/object/schema evidence |

Known cutover decisions: retain exact binary identifiers/emails and typed owner
membership; never case-fold ownership or fabricate absent/null/default provenance.
LC-PG-TEXT-1 preserves payload NUL/backslashes; arbitrary malformed BSON is not
silently admitted. Chat's timestamp/ID ordering is measured. Lesson/flashcard/feed
natural or tied winners require an approved deterministic policy before conversion.
For likes, select either an explicitly approved membership-only API contract with
retained original arrays or implement measured ordering parity; current ordinals
are not asserted to match Mongo set order. Current decision is **block cutover**
on these unresolved cases, not invent a legacy contract. Large-owner filtering,
query pushdown, pagination movement and production capacity remain review gates.

M3 writes use their composition's single live FoundationTx, owner locks and
permanent receipts. They have no authority admission and must not be promoted by
type aliasing. Callers must let domain failures abort; catching a business error
and committing a multi-operation callback is outside the supported transaction
contract. SQL errors poison the transaction even if swallowed. Database-only
retry applies only to known-aborted SERIALIZATION/DEADLOCK, with one absolute
deadline; provider/media work and unknown COMMIT cannot be retried that way.

## Read-only catalog and coverage diagnostics

`application-readiness.ts` maintains explicit source/table/repository/column
coverage, unsupported operations and legacy decisions. Offline validation checks
all six immutable SQL snapshots, predecessor/checksum/manifest requirements and
17 exact column sets. The synthetic catalog mode additionally uses a bounded
READ ONLY REPEATABLE READ transaction and the existing full catalog seal:
required constraints, defaults, domain checks, owners/ACLs, role memberships,
index validity, seven history triggers, 40 indexes and eight domains. Unknown
objects, unexpected permissions or history drift fail closed. No domain rows or
credentials are included in diagnostics. Mapping coverage is an inventory, not a
proof of every repository query's semantics; actual integration/differential tests
provide the latter evidence.

After a backend build:

```powershell
node lingua_ai_backend/dist/src/tooling/application-readiness-cli.js --offline
```

`--synthetic-catalog` requires the existing explicit disposable foundation config;
there is no production target mode. CLI errors emit only a sanitized category.
Machine-readable local output is retained with the M4-A evidence report.

## Exact coordination invariants and lock order

1. Timeline IDs are independently issued immutable opaque UUIDv4 values. Authority
   generation and revision are independent bounded counters, never derived from
   app control/fence versions, timestamps, environment defaults or receipt IDs.
   The metadata capture requires exact own data fields, canonical decimal strings,
   positive authority counters, safe bounds and immutable copies. Metadata is an
   **untrusted observation**, never an authority capability.
2. Future admission pins timeline/generation/store identity against a fresh primary
   independent authority snapshot before A0, and checks again before commit and on
   each retry. Missing/incompatible/unavailable authority denies work. The only
   present live-coordination entry point always throws
   `AUTHORITY_INTEGRATION_REQUIRED`; no mock OPEN callback/fallback exists.
3. App order is **A0 global fence → A1 authenticated actor/owner → receipt identity
   → canonical-language barrier → resource IDs in binary order → child rows**.
   `orderedApplicationLocks` captures/freeze/sorts/deduplicates a bounded local
   plan; it does not acquire locks or grant authorization. Existing M3 adapters
   remain one-owner units. Missing-row identity relies on UNIQUE, not row locks.
4. Experimental SQL touch takes A0 `FOR UPDATE`, rechecks current OPEN/timeline/
   control version/store identity/revision floor, and validates the referenced
   immutable event's timeline/state/version/intent/revision. It increments only
   fence_version within the caller's transaction; overflow refuses. It does not
   increment control version or authority revision and does not validate an
   independently advanced generation. Production manager/SQL role enforcement
   still needs a reviewed migration and private active WriteTx registry.
5. CLOSE/SEAL must first close authority admissions in a committed authority-local
   intent, release authority locks, then wait for A0 and commit the exact app
   barrier/event. A writer holding A0 either commits before that barrier or aborts;
   a waiter rechecks the row after acquiring it. No maintenance/restore advances
   until the barrier and independent effect drain/isolation are proved. App-only
   CLOSED is not a completed authority CLOSE.
6. Experimental CLOSE binds exact metadata/event/intent, atomically appends event
   and closes control at version+1, raises the floor and retains fence_version.
   Exact latest-event retry returns the same result; altered/superseded requests
   refuse. Failed event or control writes roll back both. Events stay immutable.
   Its privileged caller has no function to OPEN/INSTALL/allocate a timeline.
7. Authority order is H0 advisory `(110013,1)` → H1 authority state/intent/effect
   rows, with short local commits. **H→A is forbidden**, including connection
   acquisition and app observation under authority locks. M2 permits A→H for
   owner-validated C2 deletion intent only, with no remote bytes or subsequent
   app reads under H locks. Current Mongo `AuthorityOperator.exclusive` spans
   cross-store work: retain it unchanged for Mongo, but never reuse it for PG.
8. Operator uses a dedicated app connection. Reference existence uses a reserved
   nonlocking primary pool; effect owners never wait for the saturated domain
   pool. Capacity limits must fail fast; role limits alone do not reserve slots.
   No authority call, remote I/O or provider callback exists in experimental SQL.
9. Known aborted SQL may retry the full database-only unit within bounded attempts
   and its original deadline. Unknown COMMIT/connection loss requires fresh fenced
   receipt/control inspection with the original event/key; never regenerate IDs,
   infer rollback or issue compensating media deletion. Restart does not clear
   durable pending effects/intents or authorize reopening.
10. Future PREPARED → APP_COMMITTED → VERIFIED → COMPLETE records belong to the
    independent authority. Partial failure stays CLOSED/MAINTENANCE; OPEN commits
    app OPEN while authority is CLOSED and opens authority **last**. Distinct
    SEAL/INSTALL/IMPORT/RECONCILE plans, exact CAS and administrator isolation are
    required. The narrow resolve-effect revision-rebind exception in M2 §6.2
    remains a deferred protocol requirement, not a general retry permission.
11. App PG, authority PG and object storage have separate transaction/restore
    boundaries. No cross-database transaction, FK, shared snapshot or global
    instantaneous revocation exists. App rollback cannot roll back authority.
    Reference false is an observation, never deletion authority. Unknown remote
    PUT/DELETE outcomes retain evidence/permits and bytes for reconciliation.

## Implemented and deliberately deferred

Implemented: strict observation validation/capture; bounded deterministic local
lock planning; an always-denying live-coordination boundary; read-only coverage/
catalog diagnostics; experimental least-privilege SQL touch/CLOSE; real PG races,
faults, replay, immutable-evidence and permission tests.

`deployment/application-postgres/coordination.fixture.sql` is **test-only**, outside
the six-file manifest and bootstrap. Only the explicit test runner installs it in
a generated `lc_app_test_*` database after verifying the original schema. Existing
FoundationTx health refuses this altered catalog, which is tested. It is not a
deployable function upgrade or an alternate transaction manager. Tests use raw
synthetic clients to examine SQL statements; raw clients do not enter repositories
or production services. Existing role grants in migrated application databases
remain unchanged. Compose publishes no database port, uses a new private network
and retains its evidence volume. No existing database/container is reset/deleted.

Deferred: production SQL migration/seal/grants, WriteTx admission/final checks,
durable authority intents/steps/pending guards (including legacy entry points),
generation/store binding, CLOSE recovery and OPEN/SEAL/INSTALL/IMPORT/RECONCILE,
audit maintenance/CAS/append-only rollback evidence, catalog writer, conversion,
cutover receipts, C2 generic-key operation bindings, media reference inventory/
pool isolation/recovery, provider/HTTP/offline routing and multi-instance tests.
These require one reviewed authority/app protocol rollout with old coordinators
hard-isolated; no piecemeal live activation is authorized.

## Evidence boundaries and self-review

Real PostgreSQL tests cover app A0 waits in both CLOSE orders, concurrent writers,
old timeline/revision/store rejection, missing/bad metadata, rollback, permission
denials, exact/changed/restarted CLOSE replay, failed event INSERT and control
UPDATE, timeout, terminated connection recovery, and a real 40P01 deadlock when
intentionally violating owner order. The original M3 suites additionally exercise
owner reset races, cross-user isolation, duplicate mutations, serialization retries,
transaction capability escape, unknown COMMIT and immutable history. The restart
probe interrupts an observed real in-flight query and checks reconnection without
leaked clients. Exact results/logs are in the local report.

The authority/app partial-failure and advanced-generation cases are explicitly
**simulations with one real app database**, not two-cluster integration. They show
that app OPEN can persist while a simulated authority is CLOSED and that a valid
shape with a forged newer generation is not independently checked. Therefore no
production writer can consume these primitives. No global stale-writer fencing,
cross-database lock order, recovery isolation or production topology is validated.

Self-review reproduced a control/evidence mismatch that initially passed touch;
the correction checks immutable event consistency for both touch and CLOSE.
Deterministic metadata key validation now uses C collation. Lock planning rejects
accessor fields without evaluating them or disclosing thrown values. The offline
DDL parser's timestamp-column boundary was corrected. Regression tests retain
these cases; preliminary failures are preserved rather than called green.

Required acceptance includes real PG, Mongo differentials, full backend/e2e,
production source typecheck/build, security scanner/tests and release/hygiene.
Pre-existing all-spec/lint debt must be compared with the baseline, not hidden.
Unchanged web/Flutter/pronunciation evidence may be reused only with byte-equality
proof. A local checkpoint is conditional on all implemented supported operations
passing and no new diagnostics/security findings. No remote push is authorized.

Safety: application PG business traffic DISABLED; real data migrated NO; MongoDB
removal NO; full multi-instance fencing validated NO; external auto-deploy safety
UNKNOWN; remote push NO; production release NO.
