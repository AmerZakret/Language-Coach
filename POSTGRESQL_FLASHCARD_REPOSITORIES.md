# Flashcard PostgreSQL persistence — M3-B3

MongoDB remains the sole active application database. These repositories have no
Nest registration, HTTP adapter, startup hook, production flag or authority client.
No SQL migration, grant, ORM, second pool or active mirroring is added.

## Composition and interfaces

Under `lingua_ai_backend/src/persistence`, explicit test composition is:

```ts
const { transactions, flashcards, operations } = createDisposableFlashcards(
  existingApplicationDatabase,
  'synthetic-flashcards-tests',
  { generateContext: syntheticContext, now: optionalFixtureClock },
);
```

The existing M3-A provider must have enabled disposable foundation-test configuration,
synthetic identity and the application runtime role. Every operation requires this
composition's live FoundationTx. Nothing opens a hidden transaction or connection.
The context callback is a synthetic dependency, not authorization to connect a real
provider. M4 must integrate real provider budgets/admission/cancellation separately.

| Existing source contract | Repository surface |
| --- | --- |
| `FlashcardsService.getAll` | `getAll(tx, authenticatedOwnerId, language?)` |
| `getDueCards` | `getDue(tx, authenticatedOwnerId, language?)` |
| Create or update an existing matching word | `mutate(tx, owner, {type:'create-flashcard', input}, testAdmission)` |
| Scalar update | `mutate(..., {type:'update-flashcard', id, input}, ...)` |
| Review/SRS append | `mutate(..., {type:'review-flashcard', id, score}, ...)` |
| Delete | `mutate(..., {type:'delete-flashcard', id}, ...)` |
| Durable operation lookup | `operations.findReceipt(tx, owner, operationType, operationId)` |
| Complete immutable operation persistence | `operations.insertComplete(tx, owner, {operationType, operationId, requestHash, resourceId, dataTimelineId})` |

`testAdmission` has a synthetic timeline UUID, optional legacy-receipt policy and
optional operation ID. It is explicitly not M4 admission. The caller must derive
owner from its authenticated principal. The low-level complete-receipt method is
trusted test persistence, not an authorization or generic business-work callback.

## Actual Mongo contracts and transaction design

Reviewed schemas, DTOs, controllers, FlashcardsService, FlashcardIdempotencyService,
SM-2 calculator, AI context service and existing idempotency/offline tests; M2 T08–T11,
receipt provenance rules; M3-A DDL/ACLs and B1/B2 scopes/mappers.

All mutations take the owner row lock first, then look up the owner/type/key receipt
and lock resource rows. One-owner mutation transactions serialize same-word creates,
scalar patches, review history/SRS and delete. Multi-owner maintenance batching is
not supported. Missing rows rely on uniqueness, not a nonexistent-row lock.

All caller-owned command/input/admission values are captured and validated before
the first await. The operation hash sorts only original top-level request keys,
matching the controller input exactly: create includes canonical authenticated
userId; update/delete/review preserve the original path-ID spelling. Language alias
spelling, explicit null and omission remain distinct. No LC-PG encoding or generated
AI content enters the request hash.

The operation identity is owner/type/key across timelines, with no TTL. Replay checks
provenance before hash, then returns the current card or stable `_id` tombstone.
Delete replay returns the original deletion message. Existing-key replay never calls
context generation, repeats a review, resurrects a renamed/deleted card or overwrites
newer edits. Missing/null/mismatched provenance retains the source distinctions.

PostgreSQL inserts a complete receipt with the actual result resource ID only after
successful mutation, in the same caller transaction. It never commits a provisional
claim or changes an immutable receipt. The owner lock serializes competing keys;
SQL uniqueness remains a final backstop. Resource IDs deliberately have no card FK,
so deletion does not erase replay evidence. User FKs remain restrictive.

New-key create of the same word legitimately refreshes details/context. Matching uses
the source regex and owner-default fallback for a *missing* language; explicit null
does not match that fallback. Same-language updates preserve raw historical alias
keys. Language changes use canonical codes and update the indexing hint. No aliases
are merged, normalized globally or backfilled.

Review uses the existing SRS calculator's numbers and local calendar-day scheduling,
appends one history record and increments review count and array document version.
Scalar edits on stored arrays do not increment `__v`. Materializing a missing legacy
history array on save increments the version (missing version starts at one), as
Mongoose does, including otherwise unchanged scalar edits. Default values are saved
from the original hydration, so an awaited context callback cannot move a missing
due date to the later save time. Generated IDs for existing history entries lacking
one are response-only on scalar saves, matching Mongo; reviews persist appended
history. There is no public expected-revision parameter
to invent. New review scores are integers 0–5; overflow/unsupported stored shapes
fail safely. Real deployment timezone equivalence still needs review; tests explicitly
align source/PG fixture calendar behavior to Europe/Istanbul.

M3-A supplies SQLSTATE sanitization, rollback, deadlines, handle invalidation and
unknown-COMMIT classification. Repositories do not retry automatically. Do not use
database-only retry around real provider effects. Callbacks must await statements
and let failures escape; swallowed SQL failure cannot commit. Unknown commit needs
same-operation recovery, not a new key or blind provider resend. No cross-store
atomicity or M4 guarantee is claimed.

## Mapping, ordering and compatibility limits

Identifiers stay lowercase 24hex; query IDs accept uppercase Mongo ObjectId casting.
Strings/JSON use LC-PG-TEXT-1 once, including backslashes/NUL, prototype-safe keys and
bounded traversal. Fixed field maps are the only source of SQL column identifiers.
New input limits reuse the actual DTO length validator, including surrogate pairs
and variation sequences; UTF-16 code-unit counting is not substituted.
All values are parameters. No caller SQL or arbitrary column name is accepted.

Metadata preserves missing versus explicit null and absent legacy timestamps/version.
Hydrated SRS/history defaults match Mongoose; due filtering examines the *stored*
review date, so a hydrated missing-date default does not make the record due. History
IDs, array order, nullable entries/fields and millisecond BSON-date projections are
retained. Loose legacy AI JSON arrays/scalars/null remain readable. New context output
must satisfy the existing provider member checks; extra provider JSON is retained.

Mongo save still validates required word/translation/language on legacy records.
Thus create-on-existing with a missing language fails without a receipt; it is not
silently backfilled. Read compatibility does not imply write validation is bypassed.
Unsupported BSON exceptions/deep shapes or malformed numeric records fail CHECK for
M5 disposition; no row is silently dropped/reassigned. Exact future HTTP error mapping
for raw driver/legacy failures remains deferred: these are not active HTTP adapters.

There is no pagination contract in the source API. All-list natural order and equal
due-date order are unspecified. PG uses provisional timestamp/ID fallback and exact
ascending due date; tests compare full all-list members and exact untied due order.
When multiple raw alias/missing-language records match create, source winner order is
also unspecified; PG selects a deterministic timestamp/ID candidate without merging.
Ordering/winner parity is therefore PARTIAL and requires a cutover decision.

Synthetic Mongo differential tests use actual services, models, transactions,
idempotency logic and SRS; only timeline admission, external context and test time
are substituted. Generated IDs are checked and mapped one-to-one for comparison;
dates, null/omission, history order, numbers and versions are not erased. A moving
hydrated default date is compared at a supplied common fixture time. This does not
certify cross-engine wall-clock synchronization or arbitrary legacy dataset conversion.

## Run isolated tests

Generate the new synthetic oracle from repository root:

```powershell
$env:APPLICATION_PG_EXPORT_FLASHCARD_PARITY='true'
$env:MONGOMS_DOWNLOAD_DIR=(Join-Path (Get-Location) 'lingua_ai_backend/node_modules/.cache/mongodb-memory-server')
Push-Location lingua_ai_backend
node node_modules/jest/bin/jest.js --runInBand src/persistence/flashcards-mongo.parity.spec.ts
Pop-Location
Remove-Item Env:APPLICATION_PG_EXPORT_FLASHCARD_PARITY
```

The combined suite also needs the retained B1 and B2-R1 synthetic oracles; generate
them with their documented export commands if absent (B2 export mode `r1`). Use the
existing M3-A tools image and disposable Compose environment:

```powershell
docker --context desktop-linux compose --project-name language-coach-m3-b3 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.flashcards.json up -d --wait app-postgres
docker --context desktop-linux compose --project-name language-coach-m3-b3 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.flashcards.json run --rm --no-deps tests
docker --context desktop-linux compose --project-name language-coach-m3-b3 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.flashcards.json down
```

PostgreSQL is pinned to 17.9. Source/oracles mount read-only; developer dotenv is not
mounted. No DB port or authority network/volume is added. Generated fixture databases
and the named evidence volume are retained; never use `down -v` or global pruning.

M4 admission/final timeline checks, cross-database lock order/capacity, authenticated
provider/HTTP integration and stale-lineage rejection remain unvalidated/deferred.
No active PG traffic, real migration, authority change, Mongo removal, publication
or deployment is authorized. Results: `.release-validation/migration-m3-b3/REPORT.md`.
Corrective review: `.release-validation/migration-m3-b3-r1/REPORT.md`. Its retained
oracle uses export mode `r1`; a local Compose override mounts that oracle at the same
read-only `/workspace/b3-mongo-parity.json` target. The default `true` export also
includes the corrective fixtures when regenerating the original documented setup.
