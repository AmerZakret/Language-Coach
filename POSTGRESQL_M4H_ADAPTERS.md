# M4-H inactive integration contracts

Baseline `00dab9c8fc7ef526e13cca0f9f74db5a18c6b9ee`, branch
`migration/postgresql-primary`. Overall PARTIAL. Mongo remains the active business
store. No production provider, HTTP route, flag, migration or configuration changes.
No real provider, SeaweedFS, S3, Atlas or live authority is contacted.

## Admission and dependencies

`createIsolatedServiceAdapters` accepts only an explicitly configured synthetic
runtime database and branded independent authority. Construction requires an explicit
UUIDv4 timeline and positive bounded canonical generation; there is no current-
generation default. Store/instance binding is independently checked by WriteTx.
Each command verifies a bounded Bearer JWT using HS256 with expiration enforcement,
validates its ObjectId subject and reloads that owner on the fenced client.
Bearer extraction uses the same Passport extractor, including scheme/whitespace
handling, as the active strategy.
The existing JwtStrategy/guard remain unchanged and are exercised by the isolated
Nest harness. The standalone facade implements the same subject/lookup policy;
it does not register a Passport strategy. Guests retain existing JWT ownership.
Password login, password verification, JWT issuance, registration and guest
allocation are not supplied by this facade. Public profile results use the M3
serializer and exclude password hashes and internal counters.

The active application path remains Controller -> JwtAuthGuard/JwtStrategy ->
Mongo service -> MutationTimeline/receipts/idempotency -> Mongo transaction/models,
with independent authority permits for effects where configured. PG request evidence
uses an isolated Nest controller -> actual guard/strategy -> inactive facade -> M3
repositories -> M4 WriteTx -> app SQL plus fresh independent authority checks.
The HTTP harness exposes only profile and Chat; other domains are tested directly
through the same token-bound service facade. This is not a switched runtime path.

Order is fresh independent authority (release connection) -> A0 global fence ->
principal lookup/owner lock -> receipt -> language barrier/resource -> children ->
fresh authority -> COMMIT. The explicit configured timeline/generation is checked
again inside A0 before domain work. No authority lock spans app acquisition/work.
No raw SQL, transaction handle, external callback or owner parameter is returned.
DTOs, including nested Flashcard input, are captured before asynchronous auth.
Accessor/extra ownership/generation fields fail closed. Pure synthetic generation
occurs only after replay miss and input/owner checks, with no sockets or timers.
Real provider budgets, cancellation, retained preparation and uncertain remote
results remain deferred; synthetic generation does not prove them.

## Complete write-path coverage matrix

This register maps M2's 23 boundaries against actual controllers/services and M3/M4.
All tenant isolation is user ownership; no separate tenant model is invented.
Every supported PG mutation shares the configured store/instance/timeline/generation
and WriteTx checks above. Business writes require OPEN, zero pending coordination
intents and acceptable effects evidence, rather than a fabricated per-business
operator intent. CLOSE/OPEN/SEAL require their durable exact operator intents.

| Boundary / actual active entry | Principal / ownership; persistence | Inactive adapter / authority and effects | Replay / recovery; exact remaining dependency |
| --- | --- | --- | --- |
| T01 AuthController register/guest -> AuthService -> UsersService.create | New server ID, email uniqueness; users/control | DISABLED; no pre-existing principal for admission; bcrypt/JWT allocation not ported | Unkeyed allocation has uncertain outcome; needs authenticated allocation intent and durable recovery contract |
| T02 UsersController profile -> UsersService.updateProfile | JWT owner; users | Token-bound profile -> M3 users, WriteTx; no external effects | Unkeyed replacement, no invented exactly-once result; HTTP guard/DTO/serializer verified only in inactive harness |
| T03 Auth login/JWT reload -> users.findByEmail/findById | Password/guest checks for login, JWT subject for reload | Token verification + fenced owner reload supported; login DISABLED | No password hash in public results; runtime AuthService DI remains Mongo |
| T04 ProgressController GET -> ProgressService snapshot | JWT owns access despite URL user ID; users/lessons/progresses | M3 read snapshot exists, no new service read adapter | Runtime read provider and legacy alias/capacity validation remain |
| T05 ProgressController complete -> ProgressService.completeLesson | JWT owner/epoch; progresses/users/lessons | Token-bound complete -> M3 completion, WriteTx | Unique owner/lesson, one XP award/max score; old/future epoch rejects; no external effect |
| T06 ProgressController DELETE -> resetProgress | JWT owner/expectedEpoch; reset receipt/progress/users | Token-bound keyed reset, WriteTx | Permanent original-key/epoch/timeline receipt; atomic reset; concurrency tested |
| T07 Progress reset-receipt GET | JWT owner; receipt/control | Token-bound getResetReceipt, WriteTx despite GET | Missing receipt never executes reset; preserves M3 error/result contract |
| T08 FlashcardsController create -> idempotency -> service | JWT owner; card/operations/users | Token-bound M3 create/update-existing, WriteTx; pure synthetic context only | Required key; replay current resource/tombstone without provider; real context preparation/cancellation/budget remains missing |
| T09 FlashcardsController update | JWT owner/card; card/operations | Same fenced synthetic context adapter, including note edits | Payload/hash conflict rejects; exact M3 response; real provider integration deferred |
| T10 FlashcardsController delete | JWT owner/card; operations survive deletion | Token-bound M3 delete, WriteTx | Permanent tombstone; cross-owner forbidden; no receipt cascade |
| T11 FlashcardsController review | JWT owner/card; SRS/history/operations | Token-bound M3 review, WriteTx | One schedule/history/count update per key; original JS SRS/timezone retained |
| T12 MutationReceipts prepare/probe | JWT actor; mutation receipts/control | Domain-specific replay inside WriteTx only; no general external prepare bridge | Upload races/unknown preparation require durable public-key allocation binding |
| T13 CommunityController POST -> service -> receipts | JWT actor/name from DB; posts/receipts | Token-bound text create, WriteTx; upload explicitly DISABLED | Frozen keyed result; no caller author name; upload intent/version and public-key binding missing |
| T14 CommunityController PUT/DELETE | JWT post owner/revision; posts/likes/receipts | Token-bound text CAS and image-free delete, WriteTx | Frozen result and permanent receipts; existing image delete/remove/replace fails MEDIA_INTEGRATION_REQUIRED; requires reference-safe C2 intent/actuator |
| T15 CommunityController desired like/unlike | JWT actor; parent/membership/receipt | Token-bound reaction, WriteTx; another author's post is intentionally allowed | Desired membership/derived count/frozen result, not a toggle; legacy ordering decision remains |
| T16 AiCoachController chat -> service/barrier/receipts | JWT owner/canonical language; pair/barrier/receipt | Token-bound M3 send, WriteTx; pure synthetic reply only | Pair/barrier/frozen receipt atomic; replay skips generation; real Gemini budgets/cancellation/uncertainty remain missing |
| T17 AiCoachController clear -> service/receipts | JWT owner/language; messages/barrier/receipt | Token-bound M3 clear, WriteTx | Replay returns original deletedCount without deleting later messages |
| T18 Lists, writing-check, pronunciation, feedback | JWT/owner lookup as current routes require; inference has no result collection | M3 read repositories retained; real inference remains existing Mongo service | No new stateless provider/abuse-budget adapter or runtime read DI; no fictitious collection |
| T19 Operator app control initialize/CLOSE/OPEN/SEAL/INSTALL/bind | Explicit operator, store and generation; app control/events | Existing durable CLOSE/same-lineage OPEN/SEAL; INSTALL/bind denied | Exact intent/event/control CAS and delivery recovery; production operational authorization absent |
| T20 Independent authority transitions/permits | Authority role/plan or PID/start-owned effect | Existing short H0/local transactions; every legacy mutation guard retained | Unknown commits retain intent/permit; no lock/transaction across stores; production trust remains unverified |
| T21 Community image storage/object controller -> shared versioned storage | JWT object owner; authority objects/effects/events + app references | New token-bound owner recovery observation; no actuator/upload/delete | Durable object/effect/delete-operation UUIDs and existing journal reused; UNKNOWN retained; generic public-key binding and stable cross-writer reference exclusion missing |
| T22 Restore/reconcile/cutover tools | Authorized operator, source/store/lineage, retained manifests | Existing read-only assessments/quarantine transport; INSTALL/import/adoption/reconcile denied | Recovery across CLOSED/orphan effects uses existing operator observer; user facade intentionally cannot bypass admission; external trust + reviewed sequential protocol missing |
| T23 Audit/repair/catalog and startup index tooling | Operator/owner fingerprint/epoch/revision; audit/catalog/control | PG audit read-only; destructive maintenance/catalog replacement disabled; Mongo development index behavior unchanged | Requires isolated CLOSED backups, CAS and append-only repair evidence; no automatic maintenance port |

No account-delete API exists. Isolated M3 repositories or synthetic root fixture
writes do not count as safe runtime request paths. Generic HTTP error translation,
full production abuse/protocol guards and provider DI rollout remain deferred.

## Media and effects contract

The new owner-bound facade authenticates first, checks the exact authority database
name plus stable authority/app binding/generation/revision/adoption tuple against
the configured authority, and checks the durable object owner's hash. It invokes
the existing read-only `IsolatedMediaRecovery`, then re-authenticates and rechecks
authority before returning. No app transaction/client spans the observer's app
connection acquisition, avoiding a pool cycle. Role-dependent orphan observations
are not mistaken for store identity. Branded authority validation precedes methods
on the supplied object. Cross-user/missing objects return the same 401 category.

Existing durable C2 evidence supplies object UUID, create/delete effect UUID,
delete-operation UUID, retained version/hash/bytes/type and append-only events.
PENDING/UNKNOWN/INCONSISTENT/COMPLETE remain observations only. Every response has
`deletionAuthorized:false` and `authorityCompletionAuthorized:false`. Reference
absence or metadata commit never authorizes delete. No cleanup/retry dispatch,
effect finish, adoption, orphan reap or version purge is exposed. No refcount is
fabricated; all existing references, including another owner's, are checked.

Tests use immutable in-memory versions only. Direct fixture C2 calls establish
upload/delete intents and claim evidence; they are not new authenticated upload or
delete endpoints. A synthetic current-key deletion whose reply is lost remains
UNKNOWN across facade reconstruction; duplicate observers issue no object action.
The original version and durable delete UUID survive. Orphan/CLOSED user recovery
fails admission and must use the retained operator observer; it cannot reopen or
settle effects. Actual crash/process/restart observer cases remain in M4-G tests.
No PostgreSQL/object-storage atomicity, external exactly-once effect, or production
storage identity guarantee is claimed.

## Verification labels and trust checklist

REAL END-TO-END VERIFIED: isolated Nest profile/Chat through real JWT guard/strategy,
facade, actual authority/app PostgreSQL and permanent receipts. REAL DATABASE
VERIFIED: direct token-bound cross-domain flows, rollback, races, lost COMMIT reply,
reconstructed adapters, CLOSE/OPEN/SEAL and all existing repository/coordinator
regressions as recorded in the M4-H report. SIMULATED ONLY: generated context/reply,
version bytes and object actions. DEFERRED: real external provider/media workflows,
full active HTTP routing and operational production fencing. Tests do not establish
global production safety. SELF-REVIEW is not independent verification.

| Decision gate from M4 trust decision | Classification / concrete next evidence |
| --- | --- |
| No application self-authorization, strict fences, immutable evidence, denied INSTALL | VERIFIED BY CODE; unchanged SQL plus inactive command guards |
| Witness minimum, older-store refusal, exact CLOSE/OPEN/SEAL and recovery behavior | VERIFIED IN DISPOSABLE TESTS; M4 regression evidence only; no independent host/admin isolation claim |
| Independent authority high water and anti-rollback retention | REQUIRES DEPLOYMENT EVIDENCE: named owner, immutable/offsite history/WAL/checkpoint floor, quorum/failover history and maximum acknowledged app/receipt boundary |
| Restore permission separation | REQUIRES DEPLOYMENT EVIDENCE: app restore operator cannot restore authority/witness or lower minimum; distinct credentials/admins/backups/restore approval records |
| Operational trust root | UNRESOLVED ARCHITECTURAL DECISION: project owner must name independent high-water/config retention owner and authority restore approver, choose retention/quorum mechanism and accepted loss boundary |
| INSTALL authorization | UNRESOLVED ARCHITECTURAL DECISION: name data/loss owner and independent operations/security approver; authenticated durable authorization and reviewed INSTALL/IMPORT/RECONCILE still missing; INSTALL stays DISABLED |
| Recovery ownership and isolation | REQUIRES DEPLOYMENT EVIDENCE: named manual recovery owner, revoked old credentials, stopped/frozen processes, empty sessions and network isolation; delivery epochs do not cancel remote SQL |
| Deployment topology | REQUIRES DEPLOYMENT EVIDENCE: independent physical app/authority restore domains, separately retained witness/config, private versioned storage identity/retention; local shared Docker admin is insufficient |

No speculative production trust fix or production INSTALL is implemented.
PG BUSINESS TRAFFIC DISABLED; REAL DATA MIGRATED NO; MONGODB REMOVAL AUTHORIZED NO;
REMOTE PUSH AUTHORIZED NO; PRODUCTION RELEASE AUTHORIZED NO.
