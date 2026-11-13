# M6-B inactive runtime integration and synthetic media recovery

Baseline: `e09908764820689c882925519e60e8715cdcf63b`, branch
`migration/postgresql-primary`. This delivery adds engineering and real disposable
tests; it does not authorize adoption or cutover. Review is **SELF-REVIEW**, not
external independent audit. Detailed evidence: `.release-validation/migration-m6-b/REPORT.md`.

**PRODUCTION HIGH-WATER TRUST: UNVERIFIED. INSTALL: DISABLED. PG BUSINESS TRAFFIC:
DISABLED. REAL DATA MIGRATED: NO. MONGODB REMOVAL AUTHORIZED: NO. REMOTE PUSH
AUTHORIZED: NO. PRODUCTION RELEASE AUTHORIZED: NO.**

## Three-blocker decision table

| BLOCKER | BEFORE | AFTER | PROOF | NEXT ACTION |
| --- | --- | --- | --- | --- |
| C1 / CRITICAL: external high-water trust | Coherent rewind of authority, witness and pinned floor can forget acknowledged history; external retention/restore principals unverified. | **Remains CRITICAL / UNVERIFIED.** No additional trust root or INSTALL capability invented. | Existing witnessed-generation and physical-restore regressions; separate fixture stores remain on one host/admin. These prove scoped behavior only. | Assign independent retention/restore/data-loss/INSTALL owners. Verify actual immutable offsite high water, backup/WAL provenance, floor preservation, restore privileges and negative restore/revocation tests. |
| C2 / CRITICAL: fleet integrity | Token facades existed, but actual production-controller/DTO/service-token composition was missing; Mongo fleet, sessions and restarts remained outside PG fencing. | **Remains CRITICAL.** Inactive Users, Progress and Community adapters now compose real Nest contracts with authenticated owner, pinned store/generation and existing authority/WriteTx. Supported mutation protocols fail closed. | Actual Nest controller/Passport/DTO integration on real PG; concurrent distinct owners, stale configured generation/store, CLOSE/reconstruction and unknown COMMIT negatives. Full existing multi-process coordination regressions are required at acceptance. | Complete unsupported runtime/provider/readiness/abuse/read/allocation graph. Inventory every live writer/job/CLI/restart controller; prove credential/session/network isolation and designate recovery/takeover owner. No Mongo endpoint fallback after PG acknowledgment. |
| C3 / CRITICAL: media integrity | Observation-only synthetic reconciliation; no authenticated public-key bridge or all-writer reference exclusion for real storage. | **Remains CRITICAL.** Guarded TEST-ONLY upload actuator now binds authenticated owner, UUID/effect identity, exact retained synthetic bytes/version and real C2 intent/journal. Unknown outcomes never redispatch. Delete and reference binding remain denied. | Real authority journal + isolated retained files, duplicate/concurrent execution, SIGKILL after intent and after bytes, restart/observation, ownership, corruption and contradictory journal/key regressions. No real SeaweedFS/S3 operation. | Review immutable public URL/object/version/owner bridge and storage identity. Establish all-writer reference exclusion, durable deletion authorization, uncertain-effect recovery and actual access/retention evidence before any delete dispatcher. |

No finding is downgraded by synthetic success. H1 runtime integration and H2
generation installation remain partial; M6-A bounded conversion and legacy parity
limits remain applicable.

## Inactive Nest contracts

`inactive-contract-providers.ts` supplies existing `UsersService`, `ProgressService`,
`CommunityService` and `AuthService` DI tokens only when explicitly composed by
the isolated test harness. It registers no application module, activation flag,
startup hook, provider override or automatic worker. Existing production modules
and all 33 production handlers continue using Mongo-backed services.

The harness uses actual `UsersController`, `ProgressController`, `CommunityController`,
`AuthController`, `JwtStrategy`, `JwtAuthGuard` and DTO validation. Request-local
bearer/header context is private, captured before asynchronous work and invalidated
on response finish/close. The real Passport strategy verifies HS256/signature/expiry
and subject; each adapter command independently re-verifies its token, reloads the
principal and re-admits through the existing pinned authority/WriteTx facade.
Controller URL/body owners never grant ownership. No client, SQL, transaction or
provider callback is exposed to the request.

| Production operation | Inactive support / deliberate boundary |
| --- | --- |
| `GET /users/me`, `PATCH /users/profile` | Existing public serializer and profile DTO/language rules; no password hash/internal counters returned. Unkeyed profile unknown outcomes remain unavailable, never exactly-once success. |
| Complete lesson, reset progress, reset receipt recovery | Actual Progress controller/DTO and service signatures; authenticated actor ignores compatibility URL owner; atomic award/epoch/reset receipt, keyed replay and error-message/code parity. Receipt recovery requires mutation protocol/timeline admission despite GET. |
| Community text create/edit, image-free delete, desired reaction | Actual controller/DTO/multipart boundaries and service signatures; author name reloaded from PG, CAS revision and permanent frozen receipt replay. Cross-owner, stale revision, absent key and spoofed DTO fields refuse. |
| Login/register/guest, progress snapshot, Community feed | Explicit 503 unsupported. No account allocation, password lookup, invented snapshot or unsupported read graph. A READ COMMITTED WriteTx is not a progress REPEATABLE READ snapshot. |
| Community upload, remove/replace image, edit with omitted text | Explicit unsupported. No real provider/storage call; metadata-only facade cannot authorize an object effect. |
| Other modules: lessons, flashcards, AI coach, pronunciation, serving uploads, operations/readiness | Existing Mongo implementation remains active. M3/M4 test repositories/facades do not imply production DI coverage. Real AI/provider budgets, full middleware/protocol/error graph and lifecycle composition remain work. |

Supported mutations require the existing `mutationProtocol` with
`ENFORCE_MUTATIONS` and exact `x-data-timeline`; no legacy admission defaults.
Infrastructure/fence failures are sanitized 503 responses. Unknown app COMMIT
returns unavailable/unknown; no response fabricates domain success. Each service
operation owns and awaits its whole fenced transaction; authentication and command
transactions are separate, with a fresh owner/fence check in the latter.
No request-wide distributed atomicity or instantaneous revocation is claimed.

## Guarded synthetic upload actuator

`guarded-upload.test-support.ts` has no production consumer. It requires explicit
synthetic confirmation, validated disposable app/authority fixtures, a pinned
generation and a marked random local fixture directory. It accepts no real storage
URI. Raw token ownership is independently verified, including current PG existence.
The fixture's existing C2 binding supplies the synthetic namespace/storage identity.

A session-scoped per-object advisory exclusion precedes C2 admission. Durable
`begin_file_effect` and `object_begin` precede local bytes. Exclusive-created attempt,
blob and receipt files retain bounded byte evidence; existing partial attempts are
never overwritten. `STORED` journal and permit settlement precede `UPLOAD_RECORDED`.
That result means an observed synthetic upload, not a Community reference commit.
Replay inspects retained evidence instead of re-executing a storage write.

SIGKILL before bytes leaves the ACTIVE intent/orphan and no bytes. SIGKILL after
bytes leaves retained content and an unknown acknowledgment. A restarted observer
returns UNKNOWN; it neither settles another session's permit nor blindly redispatches.
Ambiguous state, changed owner/effect/payload, conflicting storage key/journal state,
missing user, stale binding, unavailable authority and corrupt files fail closed.
No app transaction is held across authority/storage work, so there is no H-to-A
wait introduced. C2 transactions and local filesystem operations are not atomic.
No filesystem power-loss durability, production media recovery or backup trust
claim follows from local fsync and process-crash tests.

The actuator exposes **no deletion implementation**. Absence, uncertain state,
restarts or concurrent reference insertion always retain bytes and deny deletion.
It also cannot bind references or complete uncertain foreign-session effects.
Existing production reference writers and real public-key attribution must be
covered by the separately reviewed C3 protocol.

## Fleet/trust evidence checklist

| Category | Evidence / required decision |
| --- | --- |
| A: verified in source/disposable tests | Existing application A0/owner/receipt and authority admission/final checks; schema/role/store verification; inactive actual controller/DTO/Passport integration; scoped stale binding/CLOSE/restart/refusal; existing durable delivery epochs and bounded recovery; synthetic upload intent, exact byte binding and uncertain crash outcomes. |
| A: source deployment facts | `app.module.ts` uses Mongoose; no new PG import/provider. Staging Compose declares one backend replica, separate authority volume and private storage/authority configuration. Application fixture uses separate app/authority/witness volumes and no published database ports. These facts do not prove live deployment or privilege independence. |
| B: actual environment verification | Live instance/worker/cron/tool/artifact inventory; old Mongo/PG/authority/media credentials and surviving sessions; ingress/network boundaries; restart/rollback controllers; separate backup/WAL/restore principals; witness/floor immutability and offsite retention; object/version/authentication binding; current permissions, revocation and negative tests; hosted security/deployment triggers. |
| C: architectural decisions | Named recovery/adoption owner and authorized takeover protocol; no automatic ownership transfer from expired delivery; explicit loss/restore approvals; actual HA/quorum/availability model and measured reserve pools; full runtime/service/read/provider graph; public-key bridge plus all-reference exclusion; forward recovery after first acknowledged PG mutation. |

Authority unavailability must stop new writes/effects. Delivery epochs reject stale
authority progression but cannot cancel arbitrary remote SQL or revoke old binary
credentials. Existing workers have bounded same-plan deliveries; they are not a
general fleet lease/takeover scheduler. No recovery job is automatically started.
No production INSTALL is implemented. External trust evidence remains absent.

## Validation and review evidence

Detailed commands, accepted test counts, red/green corrections, source equivalence,
security checks, retained infrastructure identities and local checkpoint decision
are recorded in `.release-validation/migration-m6-b/REPORT.md` after validation.
Earlier results are reused only for unchanged dependencies and are identified as
historical. Whole-spec historical typecheck debt is compared against M6-A; it is
not labeled a clean typecheck or a newly introduced regression.

Next: independently review these inactive adapters and their bounded scope; obtain
C1/C2 operational evidence; design the C3 bridge/reference/deletion protocol; then
complete unsupported runtime and authorized generation/recovery protocols with
full topology, compatibility and scale validation. Production gates remain closed.
