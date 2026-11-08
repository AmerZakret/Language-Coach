# M4-G inactive domain fencing and media assessment

Baseline `28c5c3483813f7f959dc45f11e30db291a40f6c6`. Mongo remains the business
database; no provider/HTTP switch, data migration, live storage access or INSTALL.
This is Codex **SELF-REVIEW**, not external independent verification.

## Exact mutation coverage register

`Yes` below means inactive tested persistence/composition, never runtime activation.
All active Mongo services remain unchanged. Every new adapter derives owner and
timeline from the same private WriteTx admission, requires a valid operation key,
sets legacy receipt policy false, and exposes no raw repository/receipt writer.

| Actual path / source | PG repository | M4 WriteTx and fence before effects | Replay / recovery | Real tests | Remaining activation blocker |
| --- | --- | --- | --- | --- | --- |
| Auth register/guest -> users.create | users create exists | Unsupported | No permanent allocation receipt; unkeyed ambiguity retained | M3 users + Mongo/auth | Auth-derived creation/guest admission, hash preparation and allocation uncertainty |
| users.updateProfile | users | Existing owner-bound WriteTx, A0 -> owner | Unkeyed; no invented exactly-once recovery | M3/M4 profile + new rollback/lifetime regression | Runtime authenticated provider |
| Lesson catalog seeding/replacement | lessons read persistence; no runtime catalog writer | Unsupported operator maintenance | No destructive replay | M3 reads/tool denials | Reviewed CLOSED catalog/backup workflow |
| progress.completeLesson | progresses/users/lessons | Existing A0 -> owner -> completion | Unique owner/lesson, epoch/revision, one award/max score | M3 progress, M4 | Runtime provider, legacy/capacity decisions |
| progress.resetProgress | progress resets/progresses/users | Existing A0 -> owner -> permanent receipt | Key/expected epoch/original timeline; atomic reset | M3/M4 reset | Runtime provider |
| reset receipt GET | progress resets | Existing fenced mutable-GET contract retained | Read-only exact receipt; absent never executes reset | M3/M4 recovery | Runtime provider |
| flashcards.create/update-existing | flashcards/operations | Unsupported: repository invokes context provider after replay miss | M3 current-resource/tombstone receipt semantics only | M3 contracts/parity | Bounded provider preparation/cancellation, scope/final checks and retry policy |
| flashcards.update | flashcards/operations | Unsupported: even note edits regenerate context in source | M3 only | M3 contracts/parity | Same provider boundary; no substitute context fabricated |
| flashcards.review | flashcards/operations | **New** A0 -> principal owner -> receipt -> owned card | Keyed review once; replay current owned card/tombstone; JS SRS/calendar unchanged | Real concurrent same/different keys, lost COMMIT reply, owner/rollback/timeout | Runtime adapter; GET-only recovery not added |
| flashcards.delete | flashcards/operations | **New**, same client/owner/fence | Permanent operation survives deletion; same-key replay returns prior deletion | Real review/delete/tombstone tests | Runtime adapter |
| Chat send -> barrier/pair/ai-send receipt | chat/barriers/mutation receipts | Unsupported: provider invocation remains outside proven new subset | M3 frozen pair result; no half-pair in enclosing tx | M3 Chat/parity | Provider budgets/cancellation/preparation/final checks |
| Chat clear -> barrier/history/ai-clear receipt | chat/barriers/mutation receipts | **New** A0 -> owner -> receipt -> canonical language barrier | Atomic clear+barrier+frozen deletedCount; replay does not clear later messages | Real owner/language replay + M3 regressions | Runtime adapter |
| Community text create | posts/mutation receipts | **New** A0, principal-derived author name, owner/receipt and post | Frozen result/key/hash; authenticated principal cannot supply another owner/name | Real create/replay/hostile input | Runtime adapter and legacy ordering/capacity |
| Community text edit/CAS | posts/mutation receipts | **New** A0 -> owner -> receipt -> owned post | Exact revision CAS; frozen replay; existing image retained unchanged | Real concurrent CAS/owner/rollback | Runtime adapter |
| Community delete without image | posts/likes/mutation receipts | **New** A0 -> owner -> receipt -> owned post | Atomic metadata/likes deletion and frozen result; receipts never cascade | Real owner, membership cascade, replay | Runtime adapter |
| Community desired like/unlike | posts/likes/mutation receipts | **New** A0 -> actor -> receipt -> parent -> membership | Desired membership, derived count, frozen per-key result; not edit revision | Real concurrent desired likes + M3 full membership contracts | Runtime adapter, legacy set ordering/capacity |
| Community upload/create/replace/remove image | M3 metadata + synthetic capability only | **Unsupported** by new domain facade; no image/removal capability accepted; existing image deletion fails closed | No object effect reconstructed from metadata absence | Real refusal and existing image/reference negatives | Durable public-key/internal-UUID binding, permit/version/effect and reconciliation workflow |
| General mutation prepare/replay probe | complete mutation receipts | No new general prepare/provider bridge | Only domain-specific current-key replay inside WriteTx | M3 receipt tests | External preparation and uncertain outcome integration |
| App CLOSE / same-lineage OPEN / SEAL | control/events/binding/adoption/seals | Existing operator coordinator H0 release before A0; app event/control atomic | Immutable intents, deliveries/outcomes, exact bounded discovery/replay | Full M4-B through F regressions | Production isolation/trust and runtime operational rollout |
| INSTALL / authority IMPORT / RECONCILE | No supported executor | Disabled | No provisional success or synthetic authorization | Existing refusal + M4-F evidence | External trust plus reviewed sequential protocols |
| Audit repair/apply/rollback and catalog tools | progress audit evidence read-only PG | PG destructive maintenance unsupported | No automatic repair or historical receipt fabrication | Existing audit/tool/security tests | Reviewed epoch/revision CAS, backup and operator policy |
| Authority transitions / permits / object begin/record/claim | Existing independent C2/M4 SQL | Authority-local functions; no cross-store transaction | Durable effect IDs/status/events; ACTIVE/orphan not silently reaped | Existing C2 tests + new actual journal functions in disposable PG | Fleet isolation, runtime effect adapter and production trust |
| Media recovery / object reconciliation tools | Existing C2 journal + app references | **New read-only assessment**, no write/claim/finish/adopt/delete | PENDING / UNKNOWN / COMPLETE observation / INCONSISTENT; never action authorization | Real separate DBs/connections/processes + in-memory version store | Actual trusted storage observations, stable reference exclusion, durable operation binding and reviewed actuator |
| Startup development indexes (Flashcards/Chat) | No PG index startup mutation | Remain Mongo development behavior; no M4 provider activation | No import/cleanup fallback | Existing backend tests | Runtime migration separately reviewed |
| Login/JWT reads; writing/pronunciation/stateless inference | User lookup/read; no result collection to migrate | No new persistent PG mutation | External/provider behavior unchanged | Full backend/e2e; unchanged client/service equivalence | Authenticated runtime providers and inference budgets remain existing concerns |

No account-delete mutation exists. Progress reset is not account deletion. Other
read-only lists do not become mutable adapters; M3 read-order/capacity decisions
remain recorded. All-domain completion and production cutover are not claimed.

## Fenced domain contract and lock order

`createIsolatedWriteRepositories` composes seven additional database-only mutation
operations using the existing branded registry. The internal domain factory must
prove the exact real manager owns its repository scope; duck-typed managers and
M3/foreign scopes cannot substitute a principal. Caller input is captured before
awaits, keys are required, and no supplied timeline/owner/legacy policy is accepted.
Provider-requiring create/update/send paths explicitly throw DISABLED.

Authority snapshot/intent/generation/revision/store/adoption checks precede effects.
Order: authority read/release -> app A0 -> principal/receipt -> barrier/resource ->
child rows -> fresh authority check -> app COMMIT. No authority transaction/lock
spans application work. A0 remains held through commit/rollback, and CLOSE cannot
finish its barrier until existing writers drain. A final authority rejection rolls
back the whole domain transaction. No instantaneous cross-database revocation.

The manager now tracks facade lifetime separately from an executing SQL query.
Overlapping or unawaited facade operations poison the transaction, including gaps
between SQL calls. A failed/swallowed facade error also poisons it. Expired/forged/
foreign handles cannot resume SQL after completion. Retry remains opt-in DB-only,
bounded to known aborted serialization/deadlock; unknown COMMIT is not retried.
Same-key fresh execution can observe the permanent committed receipt after a lost
reply. No unkeyed success or missing receipt is reconstructed.

## Read-only media recovery boundary

`IsolatedMediaRecovery` is explicitly synthetic-only and has no storage adapter,
callback, dispatch, deletion, permit-finish, adoption or repair method. It inspects
the actual existing C2 object/effect/event journal through an authenticated inactive
operator, not an application copy of that journal. It checks the app database's
exact authority-bound storage/instance and lineage/generation before accepting
reference evidence. Application reference reads use a bounded read-only snapshot;
authority/object/journal evidence is observed again afterwards. No H0 spans A0/SQL.

Checks bind object ID/key/namespace/bucket/storage, original and verified lineage,
owner hash, exact retained version/hash/size/type, create/delete effect identities,
effect kind/lineage/settlement events/timestamps, object event tail and digest.
Reads are bounded by existing connection/statement deadlines, 10,000 object events
and 10,000 matching references. Cross-user references are retained contradictions.
The result exposes immutable evidence IDs/hash and literal `deletionAuthorized:false`
and `authorityCompletionAuthorized:false` in every state.

| Observed boundary | Result |
| --- | --- |
| Object intent committed, effect absent/unknown or owner connection lost | PENDING/UNKNOWN; never upload again or settle its permit |
| App reference committed, LINKED event missing | PENDING; preserve the reference/object and require reviewed link evidence |
| DELETE_PENDING with a reference | PENDING/protected; no delete action |
| App deletion committed, effect not dispatched or outcome unknown | PENDING/UNKNOWN; absence is never deletion authority or proof of completion |
| ACTIVE/orphan effect | UNKNOWN; observers do not dispatch, reap or take over |
| Contradictory owner/store/version/journal/reference | INCONSISTENT; preserve evidence/manual review |
| LINKED + settled journal + referenced matching retained version | COMPLETE **assessment only**: observed retained version, not an action permit |
| DELETED + settled matching delete journal + no reference + matching retained version | COMPLETE **assessment only**: journal recorded, version retained; not proof of permanent version purge or general S3 atomicity |

Storage tests use a local in-memory version store: immutable bytes, current-key
deletion and retained versions. Two real child processes independently observe the
same durable journals without shared media caches. No real SeaweedFS/S3 object is
read or changed. Storage evidence in this API is explicitly synthetic observations,
not authenticated production attestations. A COMPLETE observation can become stale;
it is never safe to feed it to a destructive actuator. A future actuator needs
fresh authenticated external/version evidence, a durable operation/public-key to
internal-UUID binding, exclusive valid permits, reference exclusion across all
writers and explicit unknown-result reconciliation. No PG/S3 atomicity is claimed.

## Cross-phase review and remaining decisions

Four reproduced SELF-REVIEW corrections: pending facade lifetime escaped COMMIT;
forged domain composition substituted another principal; media assessment accepted
a different valid app store; settled metadata lacked its immutable settlement event.
Real red/green evidence and exact fault classifications are retained locally in
`.release-validation/migration-m4-g/`. Raw SQL credentials/M3 disposable repositories
are not an enforcement boundary against a hostile credential holder or arbitrary
server-code execution. No existing unfenced factory is presented as production-safe.

Trust/INSTALL operational decision: `POSTGRESQL_M4_TRUST_DECISION.md`. Retain blocked
production high-water/isolation assumptions, remaining provider/media/auth adapters,
full object reconciliation, M3 compatibility/capacity gates and external review.
