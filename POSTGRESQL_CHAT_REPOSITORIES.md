# Inactive PostgreSQL chat repositories — M3-B4

MongoDB remains the sole active application database. These repositories are
synthetic/test-only, with no Nest provider, HTTP routing, startup migration, real
provider, authority access or dual write. **They are not cutover-ready.**

## Selected scope

Complete the cohesive chat boundary: `lc_app.chat_messages`, `lc_app.chat_barriers`
and only the `ai-send`/`ai-clear` slice of `lc_app.mutation_receipts` (M2 T16–T18).
Writing evaluation is stateless and has no persistence to port. There is no chat
edit, individual-delete, restore or arbitrary pagination API to invent.

Community posts/likes and Community receipt operations are deferred as a whole.
Their create/edit/delete contract includes prepared image storage, conservative
cleanup and independent deletion intent (T13–T15); those deserve a separate
coherent phase, rather than superficial CRUD or a weaker image/authority protocol.
The chat receipt repository explicitly rejects Community operation types.

## Composition and contracts

```ts
const { transactions, chat, receipts } = createDisposableChat(
  existingApplicationDatabase,
  'synthetic-chat-tests',
  { generateReply: syntheticReply, now: optionalFixtureClock },
);
```

Reuse the existing M3-A database, pool and transaction manager. Factory construction
requires explicit disposable/synthetic configuration and the runtime role. Each
method requires the composition's live FoundationTx. No hidden transaction, new
ORM or independent pool implementation is introduced.

| Mongo service contract | Isolated surface |
| --- | --- |
| `AiCoachService.getHistory` | `chat.getHistory(tx, authenticatedOwnerId, targetLanguage?)` |
| `sendMessage` persistence + frozen result | `chat.send(tx, owner, {message, language, targetLanguage?}, testAdmission)` |
| `clearHistory` | `chat.clear(tx, owner, targetLanguage, testAdmission)` |
| Exact canonical barrier persistence inspection | `chat.getBarrier(tx, owner, targetLanguage?)` |
| Durable keyed receipt lookup/completion | `receipts.findReceipt(...)`, `receipts.insertComplete(...)` |

The low-level complete-receipt method is trusted synthetic persistence, not an
authorization or generic work callback. Callers must derive owner ID from the
authenticated principal. There is no RLS or independent authentication boundary.
`testAdmission` has a required operation key, synthetic timeline UUID and optional
legacy-receipt policy; it does **not** grant M4 admission.

DTO-valid send input preserves Unicode character limits and interface language
`en`/`tr`. Omitted target language defaults to `en`. The canonical target code enters
the request hash, so equivalent aliases replay the same operation. Missing, invalid
or changed keys fail explicitly. Hashing sorts only top-level original business
keys as the source service does. Caller input/admission/effect functions and nested
receipt JSON are captured before waits; later mutation cannot alter persisted work.

## Transactions, barriers and replay

All supported mutations lock owner first, inspect the owner/type/key receipt, then
upsert/lock/increment the canonical-language barrier. Messages and complete receipt
commit in the caller's same transaction. A send inserts a user/assistant pair;
failure of the second insert or receipt completion rolls back both and the barrier.
Clear advances that same barrier before deleting owner-scoped matching aliases.
Different language barriers remain separate; owner locking additionally serializes
an owner's app-PG writes. Multi-owner maintenance batches are unsupported.

Barrier revision is internal ordering metadata, not a public expected-revision API.
An absent legacy revision becomes one on increment; an existing missing version
stays missing. Null revisions/unsafe overflow fail without effects. Alias barriers
are retained as raw separate keys; normal writes touch only the canonical key.

Receipts are permanent owner/type/key identities across timelines. Replay checks
provenance before hash and returns the frozen JSON result, including original IDs,
ISO dates and deletedCount. A send replay after clear never recreates history; an
old clear replay never deletes later messages. Provider/barrier/message work is
bypassed on replay. There is no TTL, mutable committed claim or provisional update.
The existing runtime INSERT/SELECT grants and immutable-history trigger remain.

M3-A supplies bounded acquisition/transaction/query deadlines, SQLSTATE redaction,
rollback, failed-handle checks and unknown-COMMIT handling. No automatic repository
retry is added. A timed-out callback cannot continue using the transaction, but
database rollback does not prove remote provider cancellation. Unknown commit needs
same-key recovery, not a blind new key/provider resend. This proves no cross-store
atomicity, timeline fencing or independent authority lock order.

## Mapping, ordering and compatibility

Public ObjectIds stay 24hex. New IDs follow B1's process-random/counter layout;
existing IDs are never replaced. Fixed field maps, parameterized SQL, safe integer
checks and one-time LC-PG-TEXT-1 conversion preserve backslashes/NUL and inert JSON
keys. Frozen JSON preserves nested order, numbers, null and omission; new unsupported
JSON, accessors, cycles, prototypes and nonfinite numbers fail safely.
Ill-formed UTF-16 is rejected before effects. The source driver replaces isolated
surrogates on storage, so its first response and later replay can differ. This
source coercion is deliberately not reproduced; such inputs are unsupported and
the compatibility gap blocks cutover, not inactive synthetic persistence acceptance.

History matches raw source language regexes before applying the latest-50 window,
then reverses the descending `createdAt, _id` order. SQL uses `DESC NULLS LAST, id
DESC`, matching source missing/null dates. Synthetic fixed-ID tests compare exact
ties and window membership, not unspecified natural order. There are no page/offset
parameters. Raw language hints are not trusted to authorize membership. Current
filtering materializes an owner's rows; query pushdown/large-dataset capacity must
be reviewed before cutover.

Field metadata retains missing versus null timestamps/versions. Legacy half-pairs
remain readable without fabricated repair. Arbitrary malformed BSON, string owners
in ObjectId message paths, orphan references, invalid roles/missing required text,
unsafe numeric/date values and unsupported metadata require M5 disposition. A legacy
receipt lacking a result fails CHECK; the source's undefined result is not accepted
as proof of completed work. No active Mongo behavior is changed. Exact integrated
HTTP translation for raw legacy/driver errors is deferred; safe local domain codes
retain operation conflict/provenance distinctions and infrastructure errors remain
sanitized ApplicationPgError categories.

## Synthetic reproduction

From repository root, generate the actual-Mongo oracle (no developer dotenv):

```powershell
$env:APPLICATION_PG_EXPORT_CHAT_PARITY='true'
$env:MONGOMS_DOWNLOAD_DIR=(Join-Path (Get-Location) 'lingua_ai_backend/node_modules/.cache/mongodb-memory-server')
Push-Location lingua_ai_backend
node node_modules/jest/bin/jest.js --runInBand src/persistence/chat-mongo.parity.spec.ts
Pop-Location
Remove-Item Env:APPLICATION_PG_EXPORT_CHAT_PARITY
```

The oracle uses actual source services/models/transactions, replacing only timeline
admission, the external reply and fixture time. Retained B1/B2/B3-R1 oracles are also
required; regenerate them with their own documented export commands if absent.

```powershell
docker --context desktop-linux compose --project-name language-coach-m3-b4 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.chat.json up -d --wait app-postgres
docker --context desktop-linux compose --project-name language-coach-m3-b4 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.chat.json run --rm --no-deps tests
docker --context desktop-linux compose --project-name language-coach-m3-b4 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.chat.json down
```

PostgreSQL is pinned to 17.9, with no host DB port, authority network or developer
dotenv mount. Source/oracles are read-only. Retain all fixture databases and named
volumes; never use `down -v` or global pruning. Final evidence and self-review:
`.release-validation/migration-m3-b4/REPORT.md`. Self-review is not external review.

M4 admission/final timeline checks, stale writers, cross-database lock ordering,
capacity, real provider/HTTP/offline recovery and production authority separation
remain unvalidated. No cutover, real migration, Mongo removal, push or deployment is
authorized by this implementation. M3-B3 ordering/legacy limits remain unchanged.
