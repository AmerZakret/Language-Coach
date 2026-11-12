# M5 consolidated PostgreSQL readiness review

Reviewed baseline: `4c16a83c91a3311119ef8b3d1757b416c5009801`, branch
`migration/postgresql-primary`, 12 November 2026. Decision: **PARTIAL; no cutover**.
This is a fresh critical code review within Codex, not organizationally independent
certification. Previous reports supplied evidence pointers; fresh execution and
source inspection supply the M5 conclusions. Detailed commands, results and limits:
`.release-validation/migration-m5/REPORT.md`.

**PG BUSINESS TRAFFIC: DISABLED. REAL DATA MIGRATED: NO. MONGODB REMOVAL AUTHORIZED:
NO. REMOTE PUSH AUTHORIZED: NO. PRODUCTION RELEASE AUTHORIZED: NO.**

## Decision and severity register

The implemented synthetic subset is substantially stronger than isolated CRUD:
it has actual database identity/schema/role verification, opaque transaction
capabilities, owner binding, permanent receipts, application barriers, independent
authority observations and durable coordination recovery. It is still not a
production application adapter or a complete migration system.

Critical findings below are **three cutover blockers**, not three newly discovered
exploitable production defects. Activation impact states the unsafe condition that
must remain unreachable. No production trust claim follows from test databases.

| ID / severity | Code evidence and finding | Exact activation impact / disposition |
| --- | --- | --- |
| C1 / critical, external trust | `isolated-high-water.ts`, `generation-migrations.ts`, `POSTGRESQL_M4_TRUST_DECISION.md`: a retained checkpoint and pinned minimum detect tested rewinds; an administrator can coherently rewind all local trust roots. Production retention/restore owners and permissions are unverified. | Restoring authority, witness and minimum together can forget acknowledged generations/effects. INSTALL remains denied. Require independently retained trust evidence and named approval owners. |
| C2 / critical, fleet integrity | `isolated-write-transaction.ts`, `isolated-close-coordinator.ts`, `app.module.ts`, `tooling/durable-control.ts`: PG cooperating writers use A0; production services/tools still use Mongo and legacy authority coordination. Delivery epochs fence authority progression, not arbitrary remote SQL or restarts. | Mixed old/new writers or a connection-string rollback after PG acknowledgments can lose or split history. No mixed routing, automatic Mongo fallback, or claim of instantaneous global revocation. Prove fleet/session/credential/network isolation before adoption. |
| C3 / critical, media integrity | `isolated-media-recovery.ts`, `community-media.ts`, `shared-community.storage.ts`, `object-effects-cli.ts`: read-only synthetic observation does not supply public-key binding, storage authentication or all-writer reference exclusion. Current generic public keys do not have the required durable UUID bridge. | Wiring upload/remove to the PG facade could duplicate uncertain effects or remove still-needed objects. Upload/delete dispatch stays denied; retain permits, journals and versions. Review binding/intent/dispatch/reconciliation before routing media. |
| H1 / high, runtime integration | `app.module.ts`, feature modules and `isolated-service-adapters.ts`: no production PG DI/routing, login/allocation/read-provider integration, protocol/error/abuse/readiness composition. | A repository swap cannot carry all 33 HTTP routes. Token-bound commands and test overrides are not production providers. Implement the complete matrix below before integrated staging. |
| H2 / high, generation recovery | `isolated-generation-coordinator.ts`, `isolated-import-assessment.ts`: CLOSE, same-lineage OPEN and SEAL exist; INSTALL, binding IMPORT and authority RECONCILE are refused/absent. | A restored A store cannot be promoted under independently issued B. Native quarantine transport is not lineage installation or Mongo conversion. Complete separately reviewed sequential protocols only after C1/C2 evidence. |
| H3 / high, conversion/compatibility | Domain mapping/repositories and real Mongo differential fixtures: no typed BSON backup converter or exhaustive cross-engine semantic verifier. Legacy owner-type visibility, orphan/duplicate references, Unicode and receipt provenance have blocking cases. | Lossy import, silent defaulting or owner normalization could change ownership/results. Preserve original evidence; unexplained exceptions block admission. Do not invent missing receipts/awards/timelines. |
| H4 / high, publication security | `.security/secret-policy.json`, `.github/workflows/quality.yml`, retained SEC-01/02 evidence: local prevention exists; old Atlas rejection, remote JWT remediation and hosting-trigger inventory are unverified. | Publishing can expose reachable historical credentials or trigger an external integration even with no tracked deploy job. No push. Obtain external revocation/activity, required-check and deployment-trigger evidence. |
| M1 / medium, availability and operations | `m4c_inventory`, `m4e_source`, `quarantine-import.test-support.ts`: bounded whole inventories; several reads materialize all candidate rows. No load/capacity proof or PG maintenance writer. | Resume/SEAL can safely refuse large datasets; that still blocks cutover/recovery. Benchmark and design bounded pagination where needed. Audit apply/rollback and catalog writes stay disabled until reviewed. |
| R1 / medium, corrected | `mutation-receipts.repository.ts`: completed `result: null` was stored as JSON null with empty null-presence metadata, then rejected by row mapping. | Legitimate null-result receipt insertion rolled back instead of preserving the source contract. The writer now records explicit result null metadata; undefined still refuses. No schema/receipt identity/routing change. Real PG red/green and actual Mongo regressions cover insertion and frozen replay. |

One narrow receipt correction is implemented. No corrective implementation bypasses
the unresolved decisions, and no active PostgreSQL provider is introduced. Exact
red/green evidence and final validation are recorded in the M5 report.

## Actual architecture and invariants

Production flow reconstructed from source:

```text
HTTP -> HttpSecurity/body parsing/lifecycle
     -> RequestPolicyGuard -> route JwtAuthGuard/JwtStrategy -> Mongo user reload
     -> client protocol/timeline and owner/provider-budget interceptors -> DTOs
     -> feature service -> Mongo model/session + MutationTimeline fence
     -> independent C1/C2 authority and private storage where configured
     -> frozen receipt / retained effect journal / explicit operator recovery
```

The PG test flow is separate:

```text
test harness JWT / explicit synthetic configuration
 -> createIsolatedServiceAdapters: verify HS256, expiry and ObjectId subject
 -> real authority admission (OPEN, binding, generation/revision, pending/orphans)
 -> one app client; verified schema/roles/identity; BEGIN and transaction deadline
 -> A0 touch/adoption -> owner reload -> owner/receipt/barrier/resource DML
 -> fresh authority check -> COMMIT or UNKNOWN_COMMIT -> same-key evidence recovery
```

M4-H pins configured timeline/generation independently of the caller. Principal
comes from verified `sub`, never DTO ownership/name claims. User serialization
excludes hashes/internal counters. Raw SQL, clients and transaction tokens are not
exposed by the token-bound facade. M3 disposable factories have **no global fence**;
only the real M4 manager's registered scope composes the supported WriteTx paths.

Lock order is A0 -> actor owner -> receipt lookup -> barrier/resource -> children.
Receipt identity includes owner/type/key globally across timelines. Complete
receipts insert atomically with domain work and survive resource deletion. Reset
replay precedes current-epoch checks; completion awards once and only improves max
score thereafter. Card replay returns the current resource or tombstone; Community
and Chat replay returns frozen results. These are different contracts.

Authority H0/state/intent locks remain local and are released before app work.
The permitted app-to-authority edge for future owner-validated deletion intents
must never acquire an inverse authority-to-app wait. Operator capacity and
nonlocking reference-read capacity need distinct production reserves. Snapshot
reads do not hold H0. A final authority read followed by app COMMIT is not a
distributed atomic revocation: an earlier writer may commit **before** the app
CLOSE barrier. Once that barrier commits, earlier cooperating A0 holders have
finished. Unknown/privileged writers require external isolation.

Unknown app/authority/checkpoint commits retain uncertainty and durable evidence;
neither exceptions nor timeouts prove rollback of remote work. Known-aborted
database-only retries retain an absolute deadline. Recovery deliveries fence
authority progression under H0, are bounded to eight per intent, and do not grant
ownership takeover. Exhaustion and contradictory evidence require intervention.

## Complete production HTTP coverage matrix

All production handlers below still use their existing providers. **No row denotes
an enabled PG route.** Test labels: R = actual PG repository tests; F = real fenced
facade/database tests; HTTP = isolated Nest request tests; X = real multistore and
separate-process tests; Mongo = actual synthetic Mongo service/differential tests.
HTTP does not imply the production module/global middleware graph is installed.

| Production request(s) / boundary | Repository and service/DTO parity; auth/owner | PG fence, replay/recovery, effects | Actual coverage / missing integration |
| --- | --- | --- | --- |
| `POST /auth/register`, `POST /auth/guest` T01 | Users insert exists; server ID/exact email/bcrypt/guest rules remain in Mongo AuthService. No existing principal for new allocation. | M3 synthetic inserts only; M4-H allocation denied. Unkeyed outcome ambiguity must not become guessed allocation success. | R + isolated B1 actual AuthController HTTP + Mongo; production allocation/admission/JWT and recovery contract missing. |
| `POST /auth/login` T03 | Exact email/hash/guest checks; no durable domain mutation. PG findByEmail exists. | No token-facade login. Must retain current seven-day signing and existence reload without exposing hashes. | B1 isolated controller parity; production AuthService/UsersService DI missing. |
| `GET /users/me`, `PATCH /users/profile` T02/T03 | JWT subject; safe public serializer; profile DTO/canonical language and omission parity. | M4 token-bound WriteTx/owner; profile unkeyed, unknown response requires observation rather than exactly-once claim. | R/F, B1 real controllers, M4-H custom HTTP, M5 probes; production user/auth/read/middleware wiring missing. |
| `GET /lessons`, `GET /lessons/:id` T18 | Public routes; logical ID distinct from document ID; list/summary/detail shapes and filters exist. | Read-only M3 transaction. No runtime catalog provider; natural/tied ordering remains a decision. | R + B1 actual LessonsController HTTP + Mongo; runtime bounded read/readiness and catalog deployment missing. |
| `GET /progress/:userId` T04 | JWT overrides compatibility URL owner; coherent user/lesson/progress view requires REPEATABLE READ READ ONLY. | Repository snapshot exists; the Read Committed WriteTx facade cannot replace this snapshot contract. | R + Mongo; production snapshot/read adapter, HTTP/error parity and capacity missing. |
| `POST /progress/:userId/complete-lesson` T05 | JWT owner; lesson/score/epoch validation; one award, max score, write revision. | Fenced WriteTx; owner/lesson unique; no provider effect, no keyed frozen completion result. | R/F/X + Mongo; real ProgressController/DTO/error/protocol composition missing. |
| `DELETE /progress/:userId` T06 | JWT owner; original key/expected epoch bound. | Fenced atomic delete/epoch/reset receipt; exact replay; stale/future epoch refusal. | R/F/X + Mongo; production controller/recovery/error adapter missing. |
| `GET /progress/:userId/reset-receipts/:operationId` T07 | JWT owner, expected epoch and original key/timeline. | Uses WriteTx despite GET; a missing receipt never executes reset. Historical operator inspection is a distinct capability. | R/F + Mongo; production GET fence/error/protocol and CLOSED user recovery policy missing. |
| `POST /flashcards`, `PUT /flashcards/:id` T08/T09 | JWT owner; captured DTO/raw hash; update-existing create and card ownership checked. | Fenced key/replay/resource; context generator is fixed synthetic only. No real provider budget/cancel/uncertainty adapter. | R/F + Mongo; production controller/idempotency/service/provider wiring missing; duplicate candidate winner decision needed. |
| `DELETE /flashcards/:id`, `PUT /flashcards/:id/review` T10/T11 | JWT owner/card; review score; original JS SRS/history/version semantics. | Fenced receipt/resource; permanent tombstones; one review per key; no external generation. | R/F/X + Mongo; actual controllers/serializer/status/protocol integration missing. |
| `GET /flashcards/all`, `GET /flashcards/due` T18 | JWT owner; raw aliases and absent-language fallback; stored due-date predicate. | M3 primary reads; no token-bound list provider. | R + Mongo; production reads, capacity and all-list/tied ordering decision missing. |
| `POST /ai-coach/chat` T16 | JWT owner; canonical language/hash, captured Chat DTO values. | Fenced owner/barrier/pair/frozen receipt; fixed synthetic reply, replay skips generation. | R/F/X + custom HTTP + Mongo; actual controller/DTO/error/global budgets and real provider integration missing. |
| `DELETE /ai-coach/clear` T17 | JWT owner/canonical language/key. | Fenced barrier, atomic delete and frozen count; replay cannot delete later messages. | R/F/X + Mongo; actual HTTP/protocol/error adapter missing. |
| `GET /ai-coach/history` T18 | JWT owner; alias filter before latest-50; timestamp/ID order and reverse preserved. | M3 read; no token-bound history provider. | R + Mongo; runtime bounded query/readiness/HTTP provider missing. |
| `POST /ai-coach/writing-check`, `POST /pronunciation/assess` T18 | JWT existence/owner context; DTO or bounded multipart; no persisted result family. | Stateless real providers remain existing services; no PG principal/readiness/provider-budget composition. | Existing backend/e2e/provider tests; PG real HTTP/provider fault integration missing. Do not invent new result tables. |
| `GET /community/posts` T18 | JWT actor, pagination/language/name refresh; repository feed and normalized likes. | M3 primary read; membership/count coherent per projection, author refresh separate. | R + Mongo; runtime read provider, query pushdown and tied-page/likes-order decision missing. |
| `POST /community/posts` T12/T13 | JWT author/name from DB; text/image DTO or multipart; prepared replay probe is separate in production. | Fenced text/frozen receipt supported. Upload preparation and dispatch denied in facade. | R/F + Mongo; actual controller/multipart/protocol/media/prepare binding missing. |
| `PUT /community/posts/:id`, `DELETE /community/posts/:id` T14 | JWT post owner and expected revision; preserves source 403/404/CAS distinctions in domain errors. | Fenced text edit/image-free delete. Real image removal/replacement fails `MEDIA_INTEGRATION_REQUIRED`; receipts survive. | R/F + Mongo; actual HTTP/error mapping plus C2 bound intents/reference exclusion/recovery missing. |
| `POST /community/posts/:id/like` T15 | JWT actor may react to another author's post; desired boolean, not toggle. | Fenced actor/receipt/parent/membership; derived count, frozen result; edit revision unchanged. | R/F/X + Mongo; actual HTTP/protocol integration; source set-array ordering decision missing. |
| `GET /uploads/community/:name` T21 | JWT and current app reference/version/owner rules in existing storage controller. No arbitrary public bucket read. | No PG serving adapter. New observer authenticates owner but grants no bytes, delete or completion. | Existing object HTTP/backend tests + PG synthetic observation; reserved PG reference reader and authenticated storage/version/restore integration missing. |
| `GET /`, `GET /health`, `GET /health/live`, `GET /health/ready`, `GET /compatibility` | Discovery/liveness/readiness are separate; business readiness and timeline reporting use existing Mongo/authority gate. | No PG production readiness graph. Offline manifest mapping inspection is not health/cutover authorization. | Backend/e2e/discovery tests plus R catalog negatives; compose actual PG schema/authority/witness/storage readiness, shutdown and safe unavailable responses. |

There are 33 declared HTTP handlers and 15 durable business mutation routes. T07
also touches a write fence although it is GET. No account-delete route exists.
Source route inventory and active import graph are retained in M5 evidence.

## Full write/effect/control coverage register

This adds non-HTTP boundaries so the HTTP table cannot hide maintenance writes.

| Boundary | Current supported PG equivalent / fencing | Residual risk and required completion |
| --- | --- | --- |
| T01 allocation | M3 insert only; token facade denies | New-account admission and unkeyed recovery. |
| T02 profile | Token owner -> WriteTx -> users | Production DI/HTTP; no exactly-once unkeyed claim. |
| T03 login/reload | M3 reads; token owner reload fenced | Real login and ordinary read providers. |
| T04 progress snapshot | M3 repeatable read | Dedicated read contract, not a WriteTx substitute. |
| T05 completion | WriteTx, owner/lesson/epoch | HTTP/status/protocol integration. |
| T06 reset | WriteTx, permanent receipt, atomic epoch/data | Integrated recovery and old-timeline behavior. |
| T07 reset receipt | WriteTx read, owner/key/epoch/provenance | Separate historical/CLOSED ownership policy. |
| T08 card create/existing | WriteTx, key, synthetic context | Real provider and duplicate winner decision. |
| T09 card update | WriteTx, key, owner/card, synthetic context | Provider deadline/cancel/replay budget integration. |
| T10 card delete | WriteTx, permanent resource receipt | Actual route/status integration. |
| T11 card review | WriteTx, original JS SRS | Production timezone and route parity. |
| T12 prepare/replay | Domain replay inside WriteTx; no general upload bridge | Durable public-key allocation/probe/unknown-preparation ownership. |
| T13 post create | WriteTx text only; frozen receipt | Authenticated upload preparation, intent and exact version. |
| T14 post update/delete | WriteTx text/image-free subset; CAS | Owner-valid delete intent, stable exclusion, dispatch/recovery. |
| T15 reactions | WriteTx actor/parent/normalized membership | Public ordering decision and real route integration. |
| T16 chat send | WriteTx pair/barrier/receipt; synthetic reply | Real provider, budget/deadline/uncertain outcomes. |
| T17 chat clear | WriteTx barrier/receipt | Actual HTTP/global middleware and recovery. |
| T18 reads/stateless inference | M3 reads; no result collection for inference | Full principal/readiness/provider adapters and capacity. |
| T19 app control | Exact-plan CLOSE/OPEN/SEAL SQL and immutable evidence | INSTALL/bind/import denied; no generic admin flag can authorize. |
| T20 authority mutations/permits | Local H0, exact steps, delivery guards, witnessed generation profile | Production rollout guards on every mutator; distinct restore permissions and operational trust. |
| T21 objects | C2 journal plus read-only PG reference/version assessment | Generic key bridge, real storage observation/actuation, retained versions, stable reference exclusion and manual recovery. |
| T22 restore/reconcile/cutover | Read-only assessment, source seal and quarantined native copy | True converter plus authorized SEAL -> INSTALL -> IMPORT -> RECONCILE -> OPEN. No automatic adoption. |
| T23 audit/catalog/index tools | PG audit read-only; maintenance mutations disabled | Dedicated CLOSED/CAS/backup/append-only maintenance protocol. Mongo repair rollback updates conflict with PG immutable repair evidence. |

Base M3 maps all 13 known collection families into 14 model/control tables plus
three operational tables. M4 adds six application tables (coordination binding and
three schema histories, resume adoption, source seal). Initial 17-table coverage
alone is therefore insufficient for an M4 restore inventory. Keep independent
authority schema/intent/delivery/outcome/object histories and witness checkpoints
outside the app restore set. Explicitly inventory unknown source collections too.

## Compatibility decisions that still matter

1. **Ownership and reference visibility:** retain BSON ObjectId versus string
   typing and exact stored string owners; equal printed hex does not prove query
   membership or authorization. Orphans, malformed owners, duplicate likes/count
   disagreement, duplicate BSON members and unsupported BSON types stop automatic
   import. Quarantine is evidence retention, not approval to omit a user's data.
2. **Receipts and history:** preserve original owner/type/key/hash/resource/result
   and timeline presence. Missing timeline may replay only under the existing
   legacy policy; explicit null and mismatched timeline refuse. Do not label old
   receipts B or regenerate missing awards/epochs/results. Preserve deleted-resource
   tombstones and receipt-only image references.
3. **Unicode and representation:** LC-PG-TEXT-1 preserves NUL/backslash scalar and
   recursive JSON strings/keys; decode once. PG rejects isolated UTF-16 surrogates
   while Mongo's driver can replace them, changing first-response/replay behavior.
   Decide input rejection/coercion explicitly and test the real HTTP/parser/driver
   boundary. Do not silently replace historical bytes. Check encoded indexed-key
   size, finite numeric round trips, Date range and absent/null/default metadata.
4. **Behavioral ordering:** lesson equal-sort groups and progress/all-card natural
   order differ; Community timestamp ties affect offset pages; likes set ordering
   differs from PG ordinals. Duplicate alias/missing-language card matches can
   choose a different update target: this is higher priority than cosmetic order.
   M3 card/progress ID generators also differ from the specified process/counter
   layout; review tied candidate/history behavior before choosing the final rule.
   Preserve exact Chat latest-50 timestamp/ID membership and pair/history order.
5. **Dates and errors:** retain hydrated defaults only where source does, stored
   due predicates, original JS `Date.setDate` SRS timezone/DST, milliseconds and
   source read-time missing completion-date fallback. Complete safe HTTP mapping
   for 400/401/403/404/409/426/428/429/503, retry headers, invalid data, duplicate
   registration races and uncertain commits. SQL CHECK is not a public error policy.

No actual legacy dataset distribution is known. The synthetic corpus proves its
cases only; capacity and all-record convertibility remain unmeasured.

## Production trust and authorization evidence

The existing UNVERIFIED decision is correct. Code can verify target identities,
primary/durability settings, catalog/grants, exact generation/revision/adoption,
retained checkpoint chain and pinned minimum, and refusal paths. It cannot verify
human authorization, restore separation, irreversible retention or maximum
acknowledged history merely by reading internally consistent SQL.

| Gate | Exact evidence required outside this repository | Accountable role to assign |
| --- | --- | --- |
| Independent authority anti-rollback | Immutable independently retained issued/revision/audit/effect/object high water and WAL/history; witness/config floor preservation; restore/failover/quorum history showing no coherent rollback of all anchors. Verify an old authority copy is denied against that retained evidence. | Authority/checkpoint retention and restore owner, independent reviewer. |
| Restore permission separation | IAM/DB/KMS/backup policy exports and effective-access tests: app restore operators cannot restore authority/witness or lower minimum configuration; distinct approval paths and break-glass audit. Separate logical databases on one cluster do not suffice. | App backup owner and independent authority/security approver. |
| Store/generation provenance | Authorized immutable backup identity, source A generation/control/event, target storage/instance/catalog, retained independently issued B, complete converter/count/digest/reference reports and maximum acknowledged app/receipt history or approved loss boundary. | Data/loss owner and migration operator. |
| INSTALL authorization | Named delegated data/loss approver and independent operations/security approvers; authenticated durable authorization bound to exact source/target/generation/store/manifests/isolation plan. No local UUID, role or boolean substitutes. | Project owner assigns people; those approvers sign the exact plan. |
| Recovery ownership | Named operator/on-call, delivery ownership rules, eight-attempt exhaustion/manual-state runbook, uncertain provider/media decision authority and retained incident evidence. No lease expiry or automatic takeover. | Recovery incident owner and data/loss approver. |
| Multi-instance fencing | Inventory every API instance, job, CLI, DB session and credential holder; stop/revoke old Mongo/PG/authority writers; observed network/session isolation, restart freeze and all new artifacts using authenticated fenced adapters. Test stale process/session and reconnect in the intended topology. | Deployment/isolation owner with independent observation. |
| Safe deployment and rollback | Artifact/branch/ingress map, independent physical clusters/volumes/credentials/backup domains, verified TLS, private versioned object retention, connection reserves, RPO/RTO and monitoring. Prove before/after-ack rollback procedures; source Mongo is stale after PG writes. | Operations/release owner and data owner. |

Only after these gates may separately reviewed durable INSTALL/IMPORT/RECONCILE
protocols be implemented for the intended trust root. Preserve sequential intents:
source A SEAL -> B CLOSED INSTALL -> binding IMPORT -> RECONCILE -> OPEN app first,
authority last. Same-lineage synthetic OPEN is not this procedure. Continuity-A
requires its separate no-loss proof/approval and is not selected here.

Single-node test `synchronous_commit=on` establishes local durability settings,
not production Mongo majority equivalence. Inventory the actual source
acknowledgment/failover policy and require approved synchronous standby/quorum,
failure-domain and promotion rules independently for app and authority. Never
silently lower durability when quorum is unavailable.

## Security and publication decision

HS256 signing/verification is explicit; local prior remediation evidence records
old-key rejection and a replacement local key. This session does not reread or
change developer credentials. That evidence does not establish remote verifier
restart/key replacement. Historical exposed JWT/Mongo values remain in reachable
history. Mongo replacement connectivity/user-reported rotation is recorded;
old credential rejection, live sessions, Atlas roles/network/consumer inventory
and activity review remain unverified.

Current/staged/publication scanner policy uses exact reviewed fixture identities
and narrow historical identities; current/staged content has no historical-secret
exception. Tracked hook templates call the scanner, but **local enforcement is
absent**: `core.hooksPath` is unset and `.git/hooks` contains only samples, with no
installed pre-commit/pre-push hooks. Explicit scanner execution passes; deliberate
hook installation and hosted enforcement still need confirmation. CI's
`secret-security` job fetches full history,
uses pinned actions and is a dependency of the component/release jobs. The complete
pending range is scanned in M5 in addition to the policy's usual base. These checks
prevent publication only if hooks/hosted required-check controls are enforced.

Fresh GitHub reads of `quality.yml` at both observed remote tips (main `20fa2ac`,
migration `94f0459`) return blob `eca3041ff4f3cdc065e7691ad3b18456aabff4cf`,
which has **no `secret-security` job**. The scanner CI job is still part of this
unpublished local branch range; it is not currently installed by either inspected
remote workflow. No hosted run for this candidate is claimed.

Fresh GitHub read-only checks returned an empty visible ruleset collection; branch
protection reads for main and migration returned integration-permission 403. This
does not prove branch protection is absent. An administrator must confirm required
secret-security checks, bypass/push-protection settings and their branch coverage.
The tracked workflow contains no deploy step, but external GitHub Apps, webhooks,
hosting branch mappings, environment automation, deploy keys and build hooks remain
uninspected. Publication safety is **UNVERIFIED**. No GitHub setting is modified.

## Executable synthetic rehearsal and M6 entry

**Conditional entry:** isolated synthetic preparation can proceed after accepted
M5 tests and explicit new disposable identities. Integrated staging/cutover stays
blocked by C1-C3 and H1-H4. No real backup, Atlas export, live authority or media
operation is part of these commands.

Existing executable building blocks, from repository root in PowerShell:

Before creating another fixture, verify available network address capacity. M5
exhausted this retained host's default Docker pools and completed its final physical
run using an ignored copy of the same harness with one verified unused internal
`10.253.77.0/24` IPAM overlay. That network is now retained too. A subsequent run
needs another verified unused subnet/profile or available pool capacity; the
default commands below fail closed if capacity is absent. Do not prune old
networks to make room. Exact adaptation and accepted invocation are in the report.

```powershell
# New UUID-scoped evidence/project; the helper refuses retained targets.
$m6Evidence = Join-Path '.release-validation' ('migration-m5-rehearsal-' + [guid]::NewGuid().ToString('N').Substring(0,12))
New-Item -ItemType Directory -Path $m6Evidence -ErrorAction Stop | Out-Null
Copy-Item -LiteralPath .release-validation/migration-m5/run.cjs -Destination $m6Evidence
foreach ($m6Step in @('up','backend','pg-detached')) {
  node (Join-Path $m6Evidence 'run.cjs') $m6Step
  if ($LASTEXITCODE -ne 0) { throw "Rehearsal step failed: $m6Step" }
}
# Re-run collection until its retained container state is completed, then inspect JSON.
node (Join-Path $m6Evidence 'run.cjs') pg-collect
# Fresh, UUID-named physical restore + quarantined native PG transport.
# This independently creates stores; it does NOT convert Mongo or INSTALL.
& ./deployment/application-postgres/Test-GenerationRestore.ps1 -WithQuarantineImport
```

Use a fresh evidence directory/project for a new run; retain the accepted M5
directory, logs and original stores. Inspect the helper and Compose identity/mounts
first. Do not run two recovery/performance suites concurrently on this host and
interpret contention as application capacity. Do not use `down -v`, prune or reuse
a live deployment. The optional physical harness targets only its new UUID-labeled
stores; it retains original, partial, corrupt and restored volumes.

The true Mongo-backup-to-PG rehearsal is **not executable yet**: no converter,
canonical verifier or production install protocol is implemented. Required ordered
work, with explicit acceptance output:

1. Freeze a synthetic BSON fixture generator and versioned
   `LC-MONGO-PG-CANON-1` specification. Include all 13 collections, optional/null
   fields, exact IDs/owners, deleted resources/receipts, aliases, duplicate-member
   negative cases, NUL/backslashes/inert JSON keys, timestamps/DST and receipts
   with missing/null/A provenance. Generate only synthetic records on a fresh
   disposable Mongo replica set; never accept a URI to a developer/live source.
2. Build an operator-only bounded backup parser/converter accepting immutable
   artifact+manifest paths and an independently verified isolated target identity.
   Validate producer/version/schema/count/consistency boundary, manifest and raw
   hashes before import; reject unexpected collections/members/types. Do not
   implement arbitrary dump SQL execution, `ON CONFLICT DO UPDATE`, trigger bypass
   or schema auto-repair. Parent/dependent batches must checkpoint outside the
   app restore domain, with exact source/chunk/schema identities.
3. Verify every mapped row by decoded semantic canonical digest, typed source ID
   and presence/null metadata. Preserve original BSON digest separately. Produce
   all-collection/table counts and sorted length-prefixed digest inventories;
   account for posts -> likes split and all six M4 app tables. Compare owner/lesson
   links, exact unique keys, likes cardinality, XP/maps/awards/epochs, SRS/history,
   frozen receipt results/hash/provenance, control/events and immutable histories.
   Require zero unexplained quarantine or mismatches; counts alone are insufficient.
4. Interrupt conversion before/after batch commit and checkpoint, lose commit
   responses, restart processes/databases, retry the same run/chunk and competing
   worker. Require exact same-content skip or explicit conflict; never overwrite
   differing rows, duplicate effects, change key or infer a missing receipt.
5. Retain independent app/authority/witness identities, schema digests, A/B
   generation/revision/event high water and minimum configuration across physical
   restore. Use native backup manifests/`pg_verifybackup`, old app and authority
   negative controls, corrupt/partial copies, restart and quarantined all-table
   checksums. Native PG hashes verify native transport only, not BSON semantics.
6. Build read-only media inventory with exact public key, object/operation/effect
   IDs, owner, storage identity, immutable version/SHA/size/MIME and reference
   classification, including receipt-only/historical/shared/unknown objects.
   Retain the existing 500-image safety stop until a separately reviewed paginated
   snapshot proof exists. Missing/unknown observations never authorize cleanup.
7. Design/review and test the missing trust-bound sequential INSTALL/IMPORT/
   RECONCILE transitions, lost responses and recovery ownership. Until then, assert
   that quarantine candidates cannot connect as runtime or OPEN. Test full real
   business controllers, guards, DTOs, protocol errors and provider/media faults
   through actual production-intended DI in an isolated staging topology.
8. Rehearse abort before PG acknowledgments through an explicit source lineage/
   binding/reconciliation plan; preserve consumed B. After PG acknowledgments,
   rehearse forward recovery or approved loss-accounted restore/new lineage.
   Never rewind authority or automatically point back at stale Mongo.
9. Benchmark realistic synthetic sizes/concurrency with declared budgets and
   thresholds: p50/p95/p99 latency, A0/owner/lock waits, pool queue/refusals, server
   slots, transaction/provider deadlines, UNKNOWN commits, WAL/disk/backup lag,
   pending intents/deliveries/effects, witness freshness, receipt replay/conflicts,
   object inconsistencies, readiness and recovery RPO/RTO. Verify alerts and a
   named responder; green small fixtures are not capacity/HA proof.
10. Obtain independent protocol/operational review and the external security/trust
    records above. Only a separately authorized later plan may select a real
    backup, change routing, OPEN traffic, publish or remove Mongo.

## Remaining work before cutover, in dependency order

1. Assign trust, restore/isolation, data/loss and recovery owners; resolve external
   credential/publication evidence without publishing this branch.
2. Resolve compatibility decisions and implement the strict synthetic converter/
   verifier; expand corpus for every admitted legacy representation.
3. Complete production-intended authentication/allocation/read/service/DTO/error/
   protocol/readiness/abuse providers; retain disabled routing until reviewed.
4. Complete durable generic-key media binding, authenticated storage observation,
   owner-valid intents, reference exclusion, unknown-outcome recovery and serving.
5. Complete authorized sequential generation/store adoption and maintenance
   protocols; prove all legacy mutation grants and deployment artifacts cannot
   bypass them. Prove fleet isolation and reserved connection budgets.
6. Run full synthetic conversion, physical restore, integrated HTTP/provider/media
   faults, representative load and rollback rehearsals with retained artifacts.
7. Review exact production source/target manifests, loss/continuity choice and
   operational evidence; obtain separate release/traffic authorization.

No cutover date, downtime estimate, production RPO/RTO or data convertibility is
asserted from the available evidence.
