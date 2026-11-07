# Inactive Community PostgreSQL repositories — M3-B5

MongoDB remains the sole active application backend. No HTTP/Nest provider,
startup migration, real storage effect, authority change or PG business routing is
added. This is synthetic disposable persistence, **not production/cutover ready**.

## Domain contract and composition

M2 T13–T15 map Community posts/likes to `lc_app.community_posts`, normalized
`lc_app.community_likes` and four Community `lc_app.mutation_receipts` types.
Actual CommunityService/controller/DTO/schema, MutationReceipts, image lifecycle and
existing security/offline tests define the contracts. No new restore, ownership
transfer, visibility flag or post-creation language-change operation is invented.

```ts
const { transactions, community, receipts, prepareSyntheticImage } =
  createDisposableCommunity(existingApplicationDatabase, 'synthetic-community-tests',
    { now: optionalFixtureClock });
```

The existing M3-A pool/configuration/transaction manager is reused. Every method
requires its composition's live FoundationTx. Callers supply the authenticated
principal and, for create, the authenticated display name. This is not RLS.

| Source contract | Isolated surface |
| --- | --- |
| `findOne` service read | `community.findOne(tx, id)` |
| Authenticated public feed | `community.feed(tx, principal, page?, limit?, language?)` |
| Create | `mutate(..., {type:'community-create', authorName, learningLanguage, text?, image?}, admission)` |
| Edit | `mutate(..., {type:'community-update', id, expectedRevision, text?, removeImage?, image?}, admission)` |
| Delete | `mutate(..., {type:'community-delete', id, expectedRevision}, admission)` |
| Desired reaction | `mutate(..., {type:'community-reaction', id, liked}, admission)` |
| Frozen receipt lookup/completion | Domain-limited `receipts.findReceipt/insertComplete` |
| Cross-author image-reference existence | `references.exists(tx, exactImageUrl)` |

The B4 complete-receipt code is extracted into `mutation-receipts.repository.ts`
because Community shares its table/contract. Chat's existing exported API wraps the
same implementation with its original two allowed operation types; Community has
its own four-type allowlist. No completed Chat behavior is reimplemented or enabled.
The original fixed receipt field map/ObjectId generator remain reused.

`createDisposableCommunityReferenceReader(existingReferenceDatabase,
'synthetic-community-reference-tests')` restricts the same reader to the existing
lc_app_reference identity. It can inspect only id/image_url, not post content,
passwords or writes. It returns a boolean across all authors sharing a reference.
False is only a snapshot observation; M4 must supply ordering, capacity and verified
deletion authority before cleanup. No new pool implementation or grant is added.

## Transaction, replay and reaction semantics

Capture and validate all command/admission/media evidence before awaits. Writes
lock **actor user → owner/type/key receipt → post parent**. Check ownership and
expected revision on the locked post for edits/deletes; reactions are permitted on
other authors' visible posts. A fresh edit, including an otherwise empty edit,
increments revision; reactions change updatedAt and membership/count, not revision
or document version. Null/missing revision compares as zero, matching source.

Lock the parent before ordinal allocation/membership changes or deletion. Existing
desired likes do not allocate a new ordinal; unlike then later like appends. Counts
derive from members. Unique membership/ordinal constraints and restrictive user FKs
remain; only parent post deletion cascades likes. Each mutation and complete frozen
receipt commit atomically. Any post/member/receipt failure rolls everything back.

Permanent receipt identity is owner/type/key across timelines. Provenance is checked
before original request hash; aliases canonicalize only where the source does.
Original resource-ID spelling, omitted versus null text, boolean removeImage,
revision and raw upload fingerprint retain source hash distinctions. Replay returns
the original JSON, even after later edits/deletion, without redoing mutations or
media work. It never silently acknowledges unsupported fresh work.

M3-A supplies safe SQLSTATE categories, transaction failures, bounded waits/cleanup,
handle invalidation and unknown-COMMIT handling. No implicit retries or database-only
retry around media/provider effects are introduced. Single-owner mutation units are
supported; multi-owner maintenance batching is not. No M4/cross-database guarantee
follows from these app-PG locks.

## Media boundary: synthetic metadata only

`prepareSyntheticImage(owner, admission, fingerprint)` mints an opaque capability
inside this composition. Fingerprint fields preserve source SHA-256/MIME/extension
hashing. The capability binds owner, operation and synthetic timeline. Its URL is
`synthetic://community/...`, never a real object key/serving path. Only captured
evidence identity can link a synthetic reference; plain forged descriptors fail.

These APIs accept **no file bytes**, arbitrary imageUrl, storage service or external
callback. They do not normalize/upload/delete/read files, contact SeaweedFS/S3,
issue a C2 DELETE_PENDING intent or authorize any real effect. Synthetic references
are retained conservatively in memory across rollback/deletion; this is fixture
evidence, not a durable object ledger or recovery mechanism.

Metadata create/replace/remove/delete can exercise a complete synthetic lifecycle.
Existing unknown/real-looking references stay readable and may be retained during
text-only edits/reactions. Removing/replacing/deleting such a reference returns
`MEDIA_INTEGRATION_REQUIRED` before metadata changes, rather than bypassing the
source's prepareDelete boundary. Synthetic references from another composition also
need explicit future integration. Production reference capability preparation,
normalization, delete intent, commit/unknown-result reference checks, shared-reference
retention and cleanup remain **DEFERRED TO M4**. No weaker production hook exists.

## Mapping and parity limits

Fixed field maps and parameterized values preserve public IDs and owner references,
millisecond dates, Unicode character bounds, backslashes/NUL, nullable/missing fields
and legacy hydrated defaults. Scalar saves materialize missing defaults and version
an absent likes array as Mongoose does. Reactions explicitly normalize null/absent
membership without fabricating edit revision or version. Ill-formed Unicode fails
the existing codec before SQL effects; raw driver coercions are not reproduced.

Feed pagination matches controller bounds (page 1–10000, limit 1–50). Source language
regex membership is applied to decoded values before slicing; unverified language
hints are not trusted. Live author-name lookup falls back to stored name; feed adds
likedByMe and canonical display language. A single SQL projection reads ordered
membership/count together. User-name refresh remains a separate read, as in source.
Filtering currently materializes posts; query pushdown/capacity needs cutover review.

Mongo feed sorts only createdAt; equal-date natural order is unspecified. PG uses
provisional descending ID ties for stable static pages. Offset pages can still
shift under concurrent insert/delete, as with source; no keyset guarantee is added.
Mongo $setUnion/$setDifference do not establish likes array order: the actual oracle
reorders likes while PG preserves M2 ordinals. Tests compare **membership/counts**
and retain explicit order diagnostics; they do not claim exact set-array ordering.
Both ordering differences require a cutover decision.

Malformed/orphan/string-type historical references, duplicate likes or original
likesCount disagreement block conversion under M2/M5 rather than silently deduping
or repairing data. Source reactions can repair those malformed Mongo rows, which
cannot be represented faithfully by normalized PG constraints. Required fields,
arbitrary malformed BSON/numbers and future raw HTTP error translation remain
PARTIAL. No active Mongo behavior is changed to hide a mismatch.

Audit apply/rollback remains deferred: runtime has no access, audit is read-only,
immutable receipts conflict with source's in-place rollback update, and M2 T23 needs
fenced maintenance/CAS/backup review. Catalog writes remain operator work. Timeline
control/events and cutover/adoption writes belong to M4/M5, not this repository.
See the complete 17-table coverage matrix in the local B5 report.

## Reproduction

Generate the synthetic Mongo oracle with `APPLICATION_PG_EXPORT_COMMUNITY_PARITY=true`
and run `src/persistence/community-mongo.parity.spec.ts` from the backend using its
local Jest and ignored Mongo binary cache. Ordinary backend tests do not export.
The oracle runs actual services/models/transactions; admission/time and the media
port are synthetic. It does not validate real object-store/authority behavior.

```powershell
docker --context desktop-linux compose --project-name language-coach-m3-b5 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.community.json up -d --wait app-postgres
docker --context desktop-linux compose --project-name language-coach-m3-b5 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.community.json run --rm --no-deps tests
docker --context desktop-linux compose --project-name language-coach-m3-b5 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.community.json down
```

The combined suite requires retained B1–B5 synthetic oracles. PostgreSQL is pinned
to 17.9 with read-only sources, no developer dotenv/host port/authority network.
Retain every evidence database/volume; never use `down -v` or pruning.
Evidence: `.release-validation/migration-m3-b5/REPORT.md`. Review is SELF-REVIEW,
not external independent verification. M4 fencing, real-data migration, provider
activation, Mongo removal, publication and production release remain unauthorized.
