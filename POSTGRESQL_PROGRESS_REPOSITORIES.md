# Progress PostgreSQL persistence — M3-B2

MongoDB remains the sole active application database. These repositories have no
Nest registration, HTTP adapter, provider switch, startup hook or authority access.
They use the existing M3-A database and transaction manager; no pool or ORM is added.
All writes require explicit disposable test composition. This is not M4 admission.

## Interfaces and source inventory

`lingua_ai_backend/src/persistence/progress.repositories.ts` exports
`createDisposableProgress(database, 'synthetic-progress-tests')`, returning one
transaction manager, B1 users reader, progresses and resets repositories.

| Source behavior | Isolated persistence surface |
| --- | --- |
| `ProgressService.getUserProgress` | `progresses.snapshot(tx, ownerId, language?)`; requires REPEATABLE READ or SERIALIZABLE. `findByOwner` exposes stored records within a caller transaction. |
| `completeLesson` | `progresses.complete(tx, ownerId, { lessonId, score, progressEpoch })` |
| `resetProgress` | `resets.reset(tx, ownerId, expectedEpoch, operationId, syntheticTimeline)` |
| `getResetReceipt` | `resets.recover(...)`, and owner-scoped `findReceipt(tx, ownerId, operationId)` |
| Audit tool's receipt lookup | `createDisposableProgressAuditReader(database, 'synthetic-progress-audit-read-tests')`, then `repairs.findById(tx, ownerId, receiptId)` under `lc_app_audit` |
| Audit apply/rollback | DEFERRED TO M4. No writer or maintenance entry point is exposed. |

The source contracts are progress/reset schemas, DTOs, controller, service and
consistency tests; `tooling/progress-audit.ts` and its tests; reviewed M2 T04–T07,
T23 and reset/offline rules; M3-A tables and ACLs; B1 transaction scope and mapping.
No general CRUD, account deletion, progress-status filter, expected-document-version
parameter, completion operation receipt or reset pagination/ordering API is invented.

## Transactions, locks and counters

Every operation requires the composition's live FoundationTx. There are no hidden
transactions or pool queries. Callers await every statement and let errors escape
the transaction callback; they must not catch domain failures and commit partial
work. M3-A also prevents commits after swallowed SQL failures. Multi-owner
maintenance transactions are outside this interface; no cross-owner lock order is
claimed. Use one owner per mutation transaction.

Validated completion values and reset provenance/legacy policy are copied before
the first database await. A caller changing its input object while waiting for the
owner lock cannot change the lesson, score, epoch, timeline UUID or replay policy.
The formal `ProgressesRepository` interface includes the snapshot read contract.

READ COMMITTED mutations acquire the owner row FOR UPDATE before progress/receipt
work. Lesson reads do not lock. Current epoch is checked under that lock, including
duplicate and score-only completions. New completion, authoritative global/canonical
language XP increment, derived levels and write revision commit together. Existing
completion updates only a greater score; XP is never awarded again. Alias buckets
remain additive and unchanged except the canonical award. Every accepted completion
increments `progressWriteRevision`; `__v` remains unchanged. That revision is not a
public optimistic-CAS parameter. Stale/future epoch conflicts retain source codes.

Reset takes the same owner lock, checks the old receipt **before** current epoch,
then atomically inserts a complete immutable receipt, deletes all owner progress,
zeros XP/maps/streak/level and increments epoch. Reset does not increment the
completion write revision. Same-key replay returns the original result after later
resets; changed expected epoch conflicts. Recovery never executes a missing reset.
Different operation keys retain distinct receipts; no TTL or cleanup exists.

M3-A supplies bounded acquisition/lock/statement/transaction deadlines, rollback,
handle invalidation and unknown-COMMIT classification. Repositories never retry
automatically. Unknown commit requires operation-specific reconciliation; completion
repetition still increments its write revision, as the source does. This is not
general exactly-once delivery. No cross-database atomicity is claimed.

## Mapping, security and measured limitations

Public lowercase 24hex IDs and exact logical lesson IDs remain intact. Owner IDs
accept Mongo's uppercase ObjectId casting. Every query uses parameters and fixed
identifiers. The trusted caller supplies the principal; this is not RLS or HTTP
authentication. Extra/inherited/accessor mutation properties are rejected. Runtime
cannot write lessons, delete users, mutate resets or access audit repairs. Safe
ApplicationPgError classifications contain no SQL, parameter values or credentials.
Known progress errors additionally expose a fixed `code` and suggested `status`;
there is no active HTTP translator.

LC-PG-TEXT-1 is applied once, including exact backslash/NUL lesson references.
Legacy metadata preserves missing versus null, document versions, stored finite
fractional/negative scores and optional award/epoch evidence. Reads include every
status, matching Mongo. Missing progress language falls back to lesson membership;
explicit null does not. Created/updated dates retain milliseconds and absence/null;
snapshot reproduces the source's read-time fallback for a missing/null completion
timestamp. Its clock value cannot be compared exactly across engines.
Language membership uses the source's actual `targetLanguageQuery` regex; this is
distinct from the case-folding helper used by source XP aggregation. Filtered
snapshots validate global XP before deriving language statistics, as Mongo does.
Fixed legacy millisecond timestamps are compared exactly in corrective tests.

**Ordering parity is PARTIAL.** Mongo's progress query has no explicit sort and its
observed index/natural order differs from the provisional PG created-at/ID order.
Tests compare complete members and all other results exactly; they retain the
observed Mongo order in the oracle. This does not approve a new API ordering contract.

**Legacy/error parity is PARTIAL.** DTO-valid new scores are integer 0–100; arbitrary
raw service coercions are not a repository input contract. Malformed typed BSON
references/unsupported metadata are refused, never reassigned. SQL FKs reject orphan
records that raw Mongo can retain. Invalid legacy XP/revision shapes fail safe CHECK;
the source may raise an internal/driver error. Null revision and numeric overflow
are refused; missing owner epoch/revision use hydrated source defaults. Conversion
quarantine and future HTTP error mapping still require review.

**Audit mutation blocker:** M3-A grants runtime no SELECT/INSERT on
`progress_audit_repairs`; audit has SELECT only. Its immutable trigger also rejects
the source rollback tool's in-place `status`/`rolledBackAt` update, even for a trusted
fixture administrator. T23 leaves required-mode repairs disabled. Tests persist only
synthetic evidence through separate bootstrap fixture SQL, then compare the audit
reader's complete result to an actual Mongo tool receipt. This verifies storage/read
mapping, not an implemented application audit writer. No grants, schema bytes,
fingerprints, repair algorithms or authority guards are changed to bypass the blocker.

The M3-B2-R1 review confirms deferral decision B: M2 T23 and the permissions section
explicitly require a separately reviewed fenced maintenance/CAS/backup path.
Applied and rolled-back source audit records, including nullable revision evidence
and exact rollback timestamps, are tested through the protected read-only reader.

Synthetic timeline UUIDs test receipt provenance only, including distinct missing,
null and mismatched cases. M4 still must implement authority admission, F/control
locking, final checks, cross-database lock ordering, authenticated principal binding,
reserved capacity, stale timeline rejection and all maintenance paths. A caller's
fixture UUID is not evidence that a timeline is current or open.

## Reproduce

From repository root, with the existing backend test dependencies and Docker engine:

```powershell
$env:APPLICATION_PG_EXPORT_PROGRESS_PARITY='true'
$env:MONGOMS_DOWNLOAD_DIR=(Join-Path (Get-Location) 'lingua_ai_backend/node_modules/.cache/mongodb-memory-server')
Push-Location lingua_ai_backend
node node_modules/jest/bin/jest.js --runInBand src/persistence/progress-mongo.parity.spec.ts
Pop-Location
Remove-Item Env:APPLICATION_PG_EXPORT_PROGRESS_PARITY
```

Generate the B1 oracle using its documented command if its retained synthetic JSON
is absent. Then use the new explicit test override:

```powershell
docker --context desktop-linux compose --project-name language-coach-m3-b2 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.progress.json up -d --wait app-postgres
docker --context desktop-linux compose --project-name language-coach-m3-b2 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.progress.json run --rm --no-deps tests
docker --context desktop-linux compose --project-name language-coach-m3-b2 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json down
```

The existing tools image must already be built as documented in M3-A. Source and
the two explicit synthetic oracle files are mounted read-only; no developer dotenv
or Atlas configuration is mounted. PostgreSQL is pinned to 17.9; the new progress
suite verifies the actual server patch. No published port, authority network or
authority volume is used. Each suite creates generated synthetic databases; retain
them and the project volume as evidence. Never use `down -v` or global pruning.

Results and known gaps: `.release-validation/migration-m3-b2/REPORT.md`. No release,
commit, push, active PG routing, real-data conversion or Mongo removal is authorized.
