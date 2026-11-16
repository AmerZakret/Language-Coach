# M6-D local staging and cutover blocker tracker

M6-D baseline: `47be5e4b50b209df178533cd452a38c431c6dc6c`, branch
`migration/postgresql-primary`. This is the authoritative current C1–C3 tracker;
M5, M6-A and M6-B reports retain historical evidence. Review: **SELF-REVIEW**,
not external independent audit. Current commands/results/corrections:
`.release-validation/migration-m6-d/REPORT.md`. M6-C evidence remains historical.

16 November follow-up starts at the already committed M6-D implementation
`567da753d6f5c68d4903714cd6df6c5ef8f4d476`, exactly one descendant of the
requested baseline; no history was reset. Fresh evidence is retained in
`revalidation-20261116/` and `run-154f047d9806/` beneath the M6-D evidence root.
The dated report addendum separates these results from the previous delivery.
Three new SELF-REVIEW correction groups harden source/result containment,
complete test-result evidence and ambient Compose dotenv exclusion. Every
operation checks baseline isolation before acting. All active providers and
supported HTTP contracts remain unchanged; C1/C2/C3 remain CRITICAL and INSTALL
and media deletion remain disabled. Current runner safety tests: **33/33**.

## M6-D local staging scope

[Local staging runbook](POSTGRESQL_LOCAL_STAGING.md) provides the reproducible opt-in
runner. It creates a fresh random Docker namespace, isolated app/authority/witness
containers, two NestJS instances and retained test-only object storage. No host ports,
active dotenv, existing Mongo data, Atlas or SeaweedFS connection is used. Normal
AppModule/feature providers, controllers, authentication and endpoints remain unchanged.

The eighteen M6-C contracts are retained. Fenced flashcard review/delete add two
database-only contracts. Card create/update and chat send exercise actual HTTP/PG
persistence with explicit fixed synthetic inference, classified SIMULATED ONLY for
provider behavior. Twenty database-only paths and three synthetic-inference paths
are the supported staging scope; no production activation follows. Card mutation
identity is mandatory; the legacy unkeyed variant refuses. All unsupported media,
allocation, provider and INSTALL-dependent paths stay unavailable.

Second-pass SELF-REVIEW corrected bootstrap volume ownership, metadata pool capacity,
pre-admission card input capture, directory-entry durability, historical-fixture
startup dependency and validation/teardown evidence checks. Actual tests and any
failed attempts are distinguished in the M6-D report. This is not an independent audit.

Media deletion remains DISABLED: the real privileged-SQL negative control still
bypasses cooperating reference exclusion. C1, C2 and C3 retain their CRITICAL
severity, with zero complete deployment closures. Local Docker's separate volumes
never count as independent anti-rollback trust. Converted imports remain CLOSED;
runtime HTTP refuses them without verified binding/adoption. No INSTALL was attempted.

**PRODUCTION HIGH-WATER TRUST: UNVERIFIED. INSTALL: DISABLED. PG BUSINESS TRAFFIC:
DISABLED. REAL DATA MIGRATED: NO. MONGODB REMOVAL AUTHORIZED: NO. REMOTE PUSH
AUTHORIZED: NO. PRODUCTION RELEASE AUTHORIZED: NO.**

## Three-blocker closure matrix

M6-D accepted local evidence: 616 unique real PostgreSQL cases across 19 suites,
975 backend tests, 4 backend e2e tests and 15 cross-container staging cases.
The accepted PG result combines 16 unchanged passing suites with three complete
affected reruns; failed attempts are retained and excluded. Final source checks
retain the same 121 historical all-spec diagnostics. Original Docker resources
remain unchanged; owned staging services are stopped and all volumes retained.
See the detailed M6-D report for checkpoint/security provenance and exact scope.

Exact findings originate in the M5 severity register. All three remain CRITICAL;
full closure is **0/3**. A synthetic pass does not close the deployment invariant.

| BLOCKER | BEFORE | AFTER | VERIFIED PROOF | REMAINING EXTERNAL EVIDENCE | NEXT ACTION |
| --- | --- | --- | --- | --- | --- |
| C1: external high-water trust | Restoring authority, witness and pinned minimum together can forget acknowledged generations/effects. Production retention/restore principals unverified. | CRITICAL / EXTERNAL EVIDENCE REQUIRED. No new speculative trust root or INSTALL implementation. | Existing generation/witness/restore negative tests; separate disposable stores share one host/administrator. Source still denies INSTALL. | Independently retained non-rollbackable high water and floor; actual IAM/restore/WAL/retention provenance; independent administrators and named loss/restore approvers. | Supply measured environment evidence and independent operational review before separately implementing INSTALL/import/reconcile. |
| C2: fleet integrity | M6-B provided nine inactive command contracts. Missing login/coherent reads; legacy Mongo/raw SQL/session/restart paths outside A0. A connection-string rollback after PG acknowledgment can split/lose history. | CRITICAL / PARTIAL. Eighteen isolated HTTP operations now use real Nest controllers/DTOs/Passport; inherited real password AuthService; coherent fenced reads. No live provider changed. | Real PG request/service tests, read snapshot admission/adoption, CLOSE/unknown-COMMIT negatives, stale process rejection; complete coordination/recovery/generation suites listed in current evidence. | Every actual writer/job/session/credential/network/restart controller isolated; deploy complete protocol/readiness/abuse/provider graph; recovery owner/takeover and authority capacity/availability proof. | Finish unsupported contracts, approve minimal metadata-read capability, then demonstrate fleet isolation and authenticated recovery ownership. No Mongo fallback. |
| C3: media integrity | M6-B authenticated synthetic upload/journal existed; no PG reference binding or exclusion. Real public keys lack durable UUID/version/owner bridge and all-writer exclusion. | CRITICAL / PARTIAL. TEST-ONLY immutable object binding, fenced PG attachment/permanent receipt, conservative cooperating reference exclusion. Destructive actuator remains absent. | Real PG/C2 + retained synthetic files; two separate-process race orders; crash/restart/unknown COMMIT; other-owner legacy reference refusal. Raw-SQL negative control bypasses cooperating exclusion and proves deletion must stay denied. | Actual authenticated SeaweedFS/storage namespace/version/owner bridge; every reference writer covered by enforceable exclusion; deletion authorization, uncertain-effect recovery and retained-version evidence. | Choose/enforce all-writer exclusion (including legacy/privileged paths) and review actual storage identity/authentication before any delete dispatcher. |

## Exact invariants, source trace and closure criteria

All paths below are under `lingua_ai_backend/src/` unless stated otherwise.

| Finding | Concrete source / existing safeguards | Missing integration and exact full PASS criteria | Locally independently closable? |
| --- | --- | --- | --- |
| C1 | `persistence/isolated-high-water.ts`, `generation-migrations.ts`, `isolated-generation-coordinator.ts`; witnessed checkpoints, pinned minimum, durable SEAL; `POSTGRESQL_M4_TRUST_DECISION.md` forbids INSTALL. | An application/authority restore cannot lower any acknowledged history/floor even with permitted restore credentials; independent retained proof survives coherent local rewind. Real negative restore/privilege tests, authenticated approvers and reviewed sequential INSTALL/import/reconcile required. | NO: code and disposable restore tests cannot establish independent administrative trust. |
| C2 | `persistence/isolated-write-transaction.ts` A0 + owner + final authority observation; `isolated-close-coordinator.ts` durable CLOSE barrier; `isolated-resume-coordinator.ts`, `isolated-recovery-orchestrator.ts` delivery fencing; new inactive providers/read broker. `app.module.ts`, feature modules and `tooling/durable-control.ts` remain actual Mongo/legacy composition. | All deployed paths honor the same principal/store/generation/protocol; none can mutate after acknowledged CLOSE or revive legacy history. Full supported API/DTO/error/abuse/readiness/provider parity; bounded resources; supervised recovery identity/takeover; actual credential/session/network/restart negative tests. A delivery epoch cannot cancel arbitrary remote SQL. | NO for full fleet; coherent inactive subsets are testable locally. |
| C3 | `persistence/isolated-media-recovery.ts`, `community-media.ts`; `community/shared-community.storage.ts` and `tooling/object-effects-cli.ts` actual storage paths. New `media-reference-coordinator.test-support.ts` binds C2 evidence and serializes cooperating attachment/exclusion under A0. | No authorized deletion while any valid reference exists or can concurrently appear; durable exact principal/store/object/version/effect identity; real storage authentication/retention; restart and uncertain outcomes never duplicate effects or invent success. All reference writers, privileged paths and restore/reconcile transitions covered by reviewed exclusion. | NO for full real-media guarantee. Cooperating protocol proven; raw SQL bypass explicitly reproduced; no deletion authority issued. |

## M6-C baseline contract completion (extended by M6-D above)

No AppModule, feature module, controller, guard or production provider is switched.
`inactive-contract-http.test-support.ts` explicitly composes actual Auth, Users,
Lessons, Progress, Community, Flashcards and AiCoach controllers, JwtModule,
JwtStrategy/JwtAuthGuard and DTO ValidationPipe. Production handlers remain Mongo.
There is no activation flag, startup hook or automatic recovery worker.

| Supported isolated contract | Scope / deliberate refusal |
| --- | --- |
| Users me/profile (2) | Existing serializer/language rules; principal from signed bearer; current user reloaded; profile mutation through pinned WriteTx. Unkeyed unknown outcome never becomes exactly-once success. |
| Progress complete/reset/receipt/snapshot (4) | Owner ignores compatibility URL identity; epoch/award/receipt semantics retained. Snapshot uses REPEATABLE READ READ ONLY across user/progress/catalog. Reset-receipt GET still requires mutation protocol. |
| Community text create/update/image-free delete/reaction/feed (5) | Author/current membership and safe pagination/serializer, CAS and permanent replay. Upload/remove/replace or omitted-text edit stays unsupported in HTTP. |
| Login (1) | Actual inherited AuthService bcrypt/exact email/guest rejection/seven-day HS256 JWT/public serializer. Private lookup only during active login request; Nest case/trailing-slash routing preserved; authority checked again after signing; disconnected requests cannot receive tokens. Register/guest allocation stays 503. |
| Public Lessons list/detail (2) | Real controller/filter/not-found contract; reads require current authority/store/generation even without bearer. |
| Flashcards all/due; AI history/clear (4) | Authenticated owned snapshots; clear uses fenced existing permanent receipt/barrier. M6-C refused card writes/inference; M6-D adds review/delete and explicit SIMULATED ONLY context/chat paths as described above. Real inference/writing remains unavailable. |

`inactive-contract-providers.ts` captures private request context, validates identity
and mutation headers, maps existing errors and invalidates context on finish/close.
No request supplies SQL/client/transaction/callback. Each mutation completes its
own WriteTx and final check before returning. Login lookup and command transactions
are separate; no distributed request atomicity or instantaneous revocation claim.

`isolated-read-adapters.ts` checks independent authority before/after each snapshot,
requires OPEN/current pin/no pending intent/orphan and exact application identity.
`read-snapshot-broker.ts` validates immutable control event and (after OPEN) adoption
in a READ ONLY metadata transaction, exports its native snapshot and imports it into
the runtime-role RR READ ONLY transaction. Schema/role/identity and deadlines are
verified; missing/wrong metadata fails closed; lost commit acknowledgment suppresses
results. `ApplicationTransactions` keeps original foundation behavior by default;
new mode refuses other isolation/writes and validates native snapshot tokens.

The metadata pool is explicitly supplied **TEST lc_app_operator** infrastructure,
never derived from a runtime password or granted extra SQL privileges. Existing
migration bytes/catalog/role seals are unchanged. Before production, approve a
minimal metadata-probe capability (not web operator credentials), reserved pool
capacity and reviewed lifecycle/availability composition. A snapshot export proves
read consistency; it is not high-water trust or a general write admission.

Unsupported allocation, real AI/pronunciation/storage, serving uploads, full
readiness/global middleware/budgets, maintenance and generation INSTALL/import/
reconcile remain outside this inactive composition. Missing scope has no fallback.
M6-A conversion/quarantine/legacy parity limits remain applicable.

## Media binding and reference exclusion

`guarded-upload.test-support.ts` retains M6-B intent-before-bytes and journal-before-
success behavior, marked random local storage, no external URI, exact byte/version
replay and conservative UNKNOWN crashes. Its storage instances are now branded and
frozen; arbitrary observers cannot authorize attachment.

`media-reference-coordinator.test-support.ts` independently verifies bearer/current
owner, app/authority store, generation, settled create effect, journal, namespace,
UUID/public URL/key, checksum/size/version and retained local evidence. A private
prepared-image capability grants the real PgCommunityRepository only PG reference/
receipt changes; it performs no object I/O. Attachment supports an image-free owned
post and exact revision; no replacement/removal. Permanent replay also compares
object URL/post identity, so identical bytes under a different UUID cannot hijack it.

A0 precedes owner/receipt/post locks and authority permit work; no authority-held
operation waits for application locks. Cooperating exclusion checks ALL owners'
references, records DELETE_PENDING under a new C2 permit and settles it. A later
cooperating attachment refuses. Both competing orders are real separate processes.
Crash before permit settlement leaves an orphan and closes admission; crash after
durable exclusion retains it. Reference commit uncertainty returns UNKNOWN and a
fresh retry reads the existing receipt. No distributed PG/object-store atomicity.

Exclusion returns `deletionAuthorized:false`, `allWritersVerified:false`. It is only
COOPERATING_REFERENCES_EXCLUDED, never global exclusion/deletion permission. An
explicit privileged-SQL negative test reinserts a reference after exclusion. No
SQL/migration grant is changed to conceal this gap. Bytes are retained; no real
SeaweedFS access, delete method, delete dispatcher or live HTTP media provider.

## Fleet and production environment verification

A = verified source/disposable behavior; B = EXTERNAL EVIDENCE REQUIRED;
C = specific architectural/owner decision. Absence of config is not proof.

| Category | Specific expected proof |
| --- | --- |
| A: deployment source | `deployment/staging/compose.json` has one backend replica/private authority volume; staging README calls it a local simulation. Disposable app/authority/witness have distinct volumes, internal network and no published DB ports. No live rollout or admin independence follows. |
| A: regression behavior | Fresh real PG suites cover CLOSE stale writers, OPEN/adoption, competing recovery/delivery epochs, restart/SIGKILL, authority failure, unknown commits and rollback negatives. Separate-process reference races/CLOSE extend that boundary. Actual outcomes and any timing failures are retained in current report, not inferred from test names. |
| B: independent retention/admin powers | Deployed cluster/volume/backup/WAL identities, offsite immutable retention settings and retention duration, independently pinned floor provenance; IAM grants and audit showing app restore principal cannot restore authority/witness/lower floor. Signed restore drill demonstrating rejected rewind. |
| B: whole fleet isolation | Signed inventory of API instances, workers/cron/CLIs/old images/rollback controllers; credential and active-session inventory/revocation; network deny tests; restart freeze; evidence every admitted instance uses expected artifact/protocol/store/generation. Include privileged SQL/reference writers. |
| B: availability and recovery | Measured authority/checkpoint outage behavior, reserved app/metadata/authority pools, timeout/load/capacity/failover evidence; authenticated recovery-owner assignment, startup gate logs, stale worker/takeover negative tests. |
| B: actual media | Storage endpoint identity/authentication/namespace/version retention and access audit; immutable legacy-public-key/UUID/owner/version map; all-reference-writer inventory and enforced concurrent exclusion proof; retained uncertain-effect/restore evidence. No endpoint/credential is requested or accessed here. |
| C: decisions before integration | Named data/loss and independent restore approvers; recovery takeover authority (expired delivery is not ownership transfer); minimal metadata-probe role/reserves; all-writer media exclusion enforcement; forward recovery after first acknowledged PG mutation; full provider/abuse/readiness graph and independent review. |

Production trust remains EXTERNAL EVIDENCE REQUIRED. No simulated independent
administrator, speculative high-water replacement or production INSTALL is added.
Local validation/checkpoint acceptance is recorded in the current evidence report;
it never authorizes activation, real migration, Mongo removal, push or deployment.
