# Users and Lessons PostgreSQL repositories — M3-B1

MongoDB remains the sole active application database. These TypeScript modules
are not Nest providers and are not imported by AppModule, controllers, authentication
or business services. There is no backend switch, client flag, startup seed,
mirroring or dual write. No SQL migration, role grant or authority code changes.

## Disposable-only composition

`src/persistence/users-lessons.repositories.ts` (under `lingua_ai_backend`) exports:

```ts
const { transactions, users, lessons } = createDisposableUsersLessons(
  database, // existing M3-A ApplicationDatabase, not another pool
  'synthetic-users-lessons-tests',
);
const profile = await transactions.run(async tx => {
  const user = await users.findById(tx, existingObjectId);
  const catalog = await lessons.findAll(tx, 'en');
  return { user: user && serializePgUser(user), catalog: catalog.map(lessonSummary) };
}, { readOnly: true });
```

Without explicit confirmation, enabled M3-A disposable configuration and the
application runtime identity, factory construction fails DISABLED. A private
WeakMap binds the disposable repository scope to one existing transaction manager.
All operations require that manager's live FoundationTx. Unknown, completed,
foreign-provider and wrong-scope handles fail; read-only writes fail in PostgreSQL.
No repository calls pool.query, opens a connection or starts a hidden transaction.

This confirmation is a developer test guard, **not M4 admission or authorization**.
Do not register this composition in production or remove its guard to activate it.
M4 must provide validated admission/fenced write capabilities and lifecycle/owner
integration before any PG business route. The current FoundationTx is intentionally
not WriteTx; ordinary application startup remains Mongo-only.

## Interfaces and behavior

`users.repository.ts` implements `UsersRepository`:

```ts
findById(tx, objectId): Promise<UserRecord | null>
findByEmail(tx, exactEmail): Promise<UserRecord | null>
create(tx, { name, email, passwordHash, isGuest? }): Promise<UserRecord>
updateProfile(tx, authenticatedOwnerId, { name?, targetLanguage? }): Promise<UserRecord | null>
```

IDs remain lowercase24-hex strings, including `_id.toString()`/`id` use and JWT
sub. ObjectId query parameters accept uppercase and cast lowercase exactly where
Mongoose does; logical lesson IDs and emails are never case folded or trimmed.
New IDs use four epoch-second bytes, five process-random bytes and a three-byte
counter. The named users_pk conflict alone permits up to three fresh ID allocations
inside the same transaction; exhaustion is DATABASE, not an email UNIQUE conflict.
Email conflicts and uncertain COMMIT never replay.

User creation preserves defaults, opaque password hashes and the guest sentinel.
No bcrypt/JWT policy or AuthService changes. UserRecord keeps passwordHash
nonenumerable; JSON produces only the established public profile and Node inspect
is redacted. `serializePgUser` matches users/user-response.ts: level derives from
totalXp, guest is strict true, and language aliases/fallbacks are preserved. Stored
level is retained internally. Safe SQL bigint values become JS numbers explicitly.

Profile writes SELECT the owner row FOR UPDATE in the caller transaction. Like
Mongoose save(), even an empty patch materializes absent hydrated schema defaults
and updates their presence metadata. Existing values, including explicit null,
are preserved. Only an explicitly dirty name/language patch changes updatedAt;
missing createdAt and document version are never invented. Email, guest,
password, XP, epochs and ownership cannot be patched. No account deletion exists.
As with current UsersService, the trusted caller must obtain owner ID from the
authenticated principal, never the request body; the repository is not an RLS
or independent authorization boundary. Cross-owner/non-whitelisted patches are
tested, but M4 authenticated admission is still absent.

`lessons.repository.ts` implements the actual read surface:

```ts
findOne(tx, exactLogicalLessonId): Promise<LessonRecord | null>
findAll(tx, targetLanguage?, level?): Promise<LessonRecord[]>
```

`lessonDetail` preserves `_id`, logical id, nested question IDs/JSON, `__v`, ISO
millisecond dates and lean omission/null semantics; it normalizes only the response
language as the current controller does. `lessonSummary` uses the existing list
projection and omits questions. Missing IDs return null; future controllers retain
their current404 handling. IDs such as `01`, `1garbage` and SQL-looking text never
alias numeric prefixes or other lessons. There is **no pagination contract** in
the current service/API, so no pagination parameters are invented.

The source catalog filters decoded language aliases and sorts by custom level
weights, then `(order || 0)`. B1 fetches the bounded-by-dataset catalog and applies
those existing helpers/comparator in memory. It does not compare/regex/order the
LC-PG-TEXT-1 encoded payload strings in SQL, or trust unverified legacy language_key
values. Unknown stored levels use a Map lookup with weight 99, so values such as
`constructor` cannot inherit Object.prototype entries. The Mongo comparator's
prototype lookup is accidental behavior, not a contract to reproduce. This
retains current O(n) materialization; no scalability benchmark or new
index claim. Query pushdown needs verified alias/projection parity before use.

Runtime credentials intentionally have SELECT-only lessons access. There is no
lesson write/seed method or new grant. Tests insert controlled fixtures with the
separate synthetic bootstrap identity. Existing Mongo operator replacement script
`scripts/update-english-db.ts` remains untouched; porting its destructive replacement
workflow is deferred to a separately reviewed catalog/operator phase, not exposed
as an application repository operation.

## Presence, encoding and validation

`domain-row-mapping.ts` decodes scalar strings and JSONB exactly once using the
reviewed LC-PG-TEXT-1 helper. SQL NULL is interpreted only with consistent metadata.
Hydrated user reads project documented defaults for absence; lean lesson reads
omit absent properties; explicit null remains null. No absent legacy timestamp
is fabricated. Known numeric/date/map shapes and the fixed presence vocabulary
are checked. Unknown BSON exceptions, unknown presence fields, inconsistent
metadata and invalid deep user maps fail CHECK pending M5 disposition.

Lesson questions retain JSONB array/null structure, strings, nested IDs and order.
No reader invents defaults for absent legacy question arrays. New operator content
must still pass existing LessonSchema validation; the read-only repository does
not authorize arbitrary JSONB ingestion. SQL object/null shape constraints remain.

Values use parameterized queries; SQL columns/tables are fixed reviewed constants.
No password/parameter/token logging. Errors propagate as sanitized ApplicationPgError
categories. Duplicate Mongo11000 maps to PG UNIQUE/23505; malformed ObjectId/caller
input maps to CHECK; unknown IDs remain null. Existing HTTP DTOs/controllers and
their400/401/404/409 behavior are unchanged because they remain Mongo-backed.
A future endpoint adapter must validate before transaction admission and translate
categories deliberately; these repositories are not drop-in Mongoose Documents.
The existing manager sanitizes arbitrary exceptions; public HTTP exceptions should
not be thrown from an unreviewed future transactional callback and assumed preserved.

Create/profile inputs accept only own data properties of plain or null-prototype
objects, with fixed allowed keys. Accessors, symbols and inherited properties are
rejected before reading values. ObjectId inputs must be strings; Mongoose's direct
service coercion of one-element arrays or `{ _id }` objects is not an accepted
repository input or JWT identity contract. The existing JWT strategy rejects
nonstring subjects. Null/missing/numeric/boolean raw-ID calls deliberately fail
CHECK rather than reproducing Mongo casting quirks.

## Measured parity boundary and cutover decisions

The Mongo oracle uses actual UsersService, LessonsService, LessonsController and
UserSchema/LessonSchema on MongoDB Memory Server with synthetic records. Only the
timeline admission object is replaced with a real Mongo transaction callback;
this is not a global timeline proof. An opt-in export supplies those exact response
fixtures to real PostgreSQL tests, never reads a real application backup/database.

User public projections and hydrated absence/null cases are compared exactly,
including derived XP level, opaque hashes, timestamps, guest state, uppercase ID
casting, unknown IDs and profile changes. Null XP triggers the existing source
serialization failure instead of silently becoming zero. New writes require
typed service inputs; Mongoose's arbitrary raw BSON/coercion anomalies are not an
authorized import surface. Full PG auth/HTTP routing is deliberately unimplemented.

**Lesson ordering parity is PARTIAL:** the Mongo query has no database sort.
JavaScript's stable comparator preserves its incoming order within equal level/
`(order || 0)` keys, but that incoming natural order has no established stability
contract. Exact tied order cannot be guaranteed across independent engines. PG's
reviewed timestamp/ID fallback remains provisional for cutover, not a newly
approved public ordering contract. Tests compare complete records and membership
within equal-key groups while enforcing the order between groups. Seven untied
list/filter cases also compare exact sequences; all eight detail cases compare
exactly. They neither require a tie difference nor assume Mongo natural order.
Before activation, review a deterministic unique tie-breaker, cache/display impact
and corpus strategy explicitly. The active Mongo API remains unchanged and has
no pagination; supplied page/limit query keys are ignored.

An isolated HTTP harness uses the actual Auth/Users/Lessons controllers, AuthService,
JWT strategy/guards and production DTO ValidationPipe options. Forty-four cases
compare status and JSON against the real Mongo harness, including invalid JWT
subjects, owner isolation, duplicate registration, profile validation and catalog
queries. Generated identities are normalized only after checking their format,
persisted identity binding and JWT signature/subject/email/seven-day expiry. Raw
tokens are not exported. Repeated level parameters become a literal string via
Nest's primitive transform; both adapters return an empty 200 list.

The PG adapter exists only in `users-lessons-http.test-support.ts`; no production
provider imports it. It translates CHECK to generic 400, UNIQUE to the existing
409 shape and operational/uncertain errors to generic 503 without retry. It does
not install global timeline, rate, readiness or other production middleware.
HTTP parity therefore remains PARTIAL for future integrated routing. Concurrent
duplicate-registration race translation also requires future adapter review:
the active source's race can escape its precheck as a raw Mongo duplicate error.
No active authentication behavior is changed to hide this difference.

## Run disposable tests on Windows

From the repository root, first generate the synthetic Mongo source oracle:

```powershell
$env:APPLICATION_PG_EXPORT_SYNTHETIC_PARITY='true'
Push-Location lingua_ai_backend
./node_modules/.bin/jest.cmd --runInBand src/persistence/users-lessons-mongo.parity.spec.ts
Pop-Location
Remove-Item Env:APPLICATION_PG_EXPORT_SYNTHETIC_PARITY
```

This writes only `.release-validation/migration-m3-b1-r1/mongo-parity.json`. Ordinary
backend tests do not export. The existing quality dispatcher scrubs inherited
APPLICATION_PG_* values. No PG connection is needed by the Mongo oracle.

Then reuse the additive M3-A environment with the scoped domain override:

```powershell
docker --context desktop-linux compose --project-name language-coach-m3-b1-r1 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.domains.json up -d --wait app-postgres
docker --context desktop-linux compose --project-name language-coach-m3-b1-r1 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.domains.json run --rm --no-deps tests
docker --context desktop-linux compose --project-name language-coach-m3-b1-r1 --env-file deployment/application-postgres/.env.example -f deployment/application-postgres/compose.json -f deployment/application-postgres/compose.domains.json down
```

The override adds a Jest selection and read-only mounts for backend source
(needed by the actual-controller harness), test config and the explicit synthetic
oracle. It does not mount
developer dotenv, expose a port or connect authority networks/storage. The combined
suite retains all 51 foundation cases and adds 98 domain cases on generated isolated
database in the new owned server. Failed target evidence and the named volume
remain; never use down -v, global prune or remove previous evidence volumes.

M4 lock order/fencing: NOT VALIDATED. Authority anti-rollback: CONDITIONAL.
Recovery separation/global stale-writer protection/storage reconciliation: PARTIAL.
Full multi-instance safety: NO. Credential rotation/revocation: NOT VERIFIED.
No production traffic, data conversion, Mongo removal, M3-B2 or11B-D1 is authorized.
