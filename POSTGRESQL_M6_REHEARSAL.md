# M6-A: isolated synthetic migration rehearsal

Baseline: `3cfd9af670617226caccedf6bba083690c3272fa` on
`migration/postgresql-primary`. Prepared 12–13 November 2026. This checkpoint
delivers bounded offline conversion and disposable rehearsal tooling. Production
cutover remains blocked. Detailed evidence: `.release-validation/migration-m6-a/REPORT.md`.
Implementation self-review is Codex self-review, not external certification.

**HIGH-WATER TRUST: UNVERIFIED. INSTALL: DISABLED. PG BUSINESS TRAFFIC: DISABLED.
REAL DATA MIGRATED: NO. MONGODB REMOVAL AUTHORIZED: NO. REMOTE PUSH AUTHORIZED: NO.
PRODUCTION RELEASE AUTHORIZED: NO.**

## The three M5 critical findings remain critical

The exact findings and activation impacts are retained in
[M5 readiness](POSTGRESQL_M5_READINESS.md). No synthetic result resolves an
external deployment assertion.

| Finding | Required correction and verification | Ownership / remaining evidence |
| --- | --- | --- |
| **C1: external high-water trust.** Coherent rewind of authority, witness and pinned minimum can forget acknowledged generations/effects. | Independently retained immutable high-water/history and backup/WAL provenance; app, authority, witness and configuration restore privileges separated. Negative restore/revocation tests must use actual deployment principals. Bind observed source/target/generation and loss policy to explicit INSTALL approval. Keep INSTALL denied until this is verified. | Name retention, restore, incident/loss and independent INSTALL approvers. Obtain actual IAM/grants, retention and immutability settings, access logs, restore procedures and independently reviewed observations. **External evidence required; not code-only.** |
| **C2: fleet integrity.** A0 protects cooperating PG writers; legacy Mongo writers, tools, credentials, sessions and restarts are outside that guarantee. Mixed routing or endpoint rollback after PG acknowledgment can split/lose history. | Inventory every instance/job/tool/artifact and restart controller; drain, close, stop/revoke source writers, sessions, credentials and network paths. Specify one adoption/recovery owner with durable epoch/takeover checks. Test real multi-process stale-writer rejection, restart, authority outage, worker takeover and rollback topology. No automatic Mongo fallback. | Fleet, credential/network and recovery owners must provide observed isolation and restart-denial evidence. Rollback after PG acknowledgment requires authorized forward recovery, not reconnection to stale Mongo. **Code and external evidence required.** |
| **C3: media integrity.** Synthetic observations lack durable public-key→UUID/version binding, authenticated storage evidence and all-writer reference exclusion. Activation could duplicate uncertain effects or delete needed bytes. | Review immutable public URL/object/version/owner binding; retain inventory, versions and checksums. Persist effect intent before dispatch; fence all reference writers; recheck references/version; recover uncertain outcomes without blind redispatch. Test concurrent references, lost replies, replacement, restart and ambiguous removal with the supported storage protocol. | Name storage/reference and manual recovery owners. Obtain actual storage identity, permissions, version/observation and retention proof. Upload/delete dispatch remains denied. **Protocol code and external evidence required.** |

The synthetic local import witness introduced here is a test artifact. It is
not an independent authority, production high-water root, cutover receipt or
INSTALL authorization. Coherent rollback of database and witness remains C1.

## Implemented scope

`rehearsal-contract.ts` defines `LC-SYNTHETIC-BSON-1`: exact raw BSON documents
in canonical strict base64, all known collection inventories, counts and hashes,
source synthetic identity/timeline/control-version pin, M2 manifest digest and
whole input identity. Documents sort deterministically; cursor order cannot
change the bundle. Exact BSON deserialize/reserialize comparison catches lossy
projection, including duplicate document members. Source bytes are retained.

`synthetic-converter.ts` and `rehearsal-fields.ts` explicitly map all thirteen
collection families to the existing M2 schema. No source mutation, generated
source ID, timestamp repair, guessed award, receipt rehash or schema change exists.
All conflicting records quarantine, then dependent references quarantine. Reports
identify every exception by family, ordinal, original BSON digest and bounded
reason, without payloads. Any quarantine blocks the whole import. Over-capacity
artifacts refuse rather than emit truncated quarantine or partial success.

| Source collection | Destination | Preserved / independently checked boundary |
| --- | --- | --- |
| users | users | Public IDs, owner roots, exact email/hash/profile, XP/epoch/revision, map values, missing/null metadata |
| lessons | lessons | Logical IDs, raw language, question order/known subdocument IDs, finite order/duration, safe XP |
| progresses | progresses | ObjectId owner and logical lesson FK, score/award/epoch, version and timestamps |
| progressresets | progress_resets | Owner/operation identity, expected→next epoch increment, legacy/current timeline presence |
| flashcards | flashcards | Raw language/word uniqueness, owner, dates, ordered history IDs/types, JSON context, nullable legacy fields |
| flashcardoperations | flashcard_operations | Owner/operation/type/hash/timeline, deleted resource identity retained without inventing an FK |
| communityposts | community_posts + community_likes | Exact string owner, text/media URL, stored author/revision, ordered unique likes and count agreement |
| mutationreceipts | mutation_receipts | Owner/type/key/hash/timeline and frozen result; JSON null completion distinguished from missing result and SQL NULL |
| chatmessages | chat_messages | Typed owner, raw language, role/message, tied timestamp and ObjectId order |
| chatbarriers | chat_barriers | Exact string owner/raw language, clear revision and document version |
| timelinecontrolevents | application_timeline_events | Event/request identity and projections, previous timeline, state/version/timestamp |
| timelinecontrol | application_timeline_control | Exactly one CLOSED source, pinned timeline/version, matching terminal event, original fence/version/time |
| progressauditrepairs | progress_audit_repairs | Owner, repair/status, fingerprints, before/after/fields, optional revision/rollback timestamp |

Missing fields and explicit null remain distinct through `legacy_meta`; imported
rows supply every mapped column explicitly, bypassing target defaults. Completed
receipt `result:null` becomes JSONB null plus explicit null metadata. Other nullable
columns use SQL NULL as required by their object/array checks. Unicode, NUL and
literal backslashes use the existing reversible LC-PG-TEXT-1 codec exactly once,
including JSON keys. No Unicode normalization or raw-language normalization occurs.
Only the existing language query membership projection populates `language_key`.

The importer (`isolated-migration-import.ts`) requires an authentic COMPLETE plan,
explicit synthetic confirmation and validated disposable migrator credentials for
a random `lc_app_test_*` candidate. It verifies the exact base M2 schema/catalog,
denied runtime/reader/operator CONNECT privileges and absence of non-fixture
sessions. Existing migration advisory exclusion, relation locks and one bounded
SERIALIZABLE transaction protect the import. Existing constraints and immutable
history triggers remain enabled. No overwrite/upsert, delete, truncate, provider
activation, authority call or external storage operation is exposed.

Reconciliation compares counts and sorted typed-value checksums for all fourteen
tables, including presence and derived metadata. Raw BSON backup identity is
separate from logical projected PG hashes. The raw JSONB parser preserves the
difference between SQL NULL and JSON null. A native JSONB comparison verifies
that parsing and canonicalizing each value did not round a PostgreSQL numeric.
Manual field assertions, M3 repository reads and converted receipt replay
supplement the shared mapping checksums.

WP3 uses a single retained Linux fixture evidence directory per candidate. It
must be shared by its test coordinators and preserved independently of the
candidate snapshot. The exclusive migrator advisory lock covers inspection,
transaction, and evidence publication. Sorted relation locks are acquired before
the first transaction snapshot. The importer refuses CONNECT for other ordinary
login roles, and rejects any other non-bootstrap session on the target. The
fixture administrator controls the roles, target and evidence directory.

- **Prepared.** Exclusive-create and fsync the versioned intent and its parent
  directory before inserting rows. The intent binds the source pin, whole artifact
  identity, schema, exact target identity and table digests. Rollback before the
  commit boundary leaves only an identical retry eligible.
- **Commit pending.** Retain and sync the dispatch marker before sending COMMIT.
  The same SQL transaction installs the imported rows and an intent-bound table
  comment on the sealed quarantine metadata table. A lost acknowledgment or a
  crash leaves the commit pending. If the SQL marker is missing, automatic
  recovery stays pending even when the candidate is empty.
- **Verified.** A positive acknowledgment or exact SQL marker permits
  publication only with a complete reconciliation. Subsequent attempts make an
  observation under the same lock. A completed witness and missing SQL marker
  indicate rollback. Matching rows alone cannot supply import provenance.
- Exact version 1 witnesses can still verify already imported synthetic rows.
  Corrupt or conflicting evidence is preserved for manual inspection. Bootstrap,
  an alternate witness directory and coherent rewind are outside the fixture
  trust boundary.

The result explicitly denies INSTALL, import binding and deletion. The target
remains CLOSED with no adoption and an empty cutover receipt table. Production
high-water and restore isolation remain open. See
`.release-validation/migration-wp3/REPORT.md` for observed evidence.

## Supported profile and unsupported source cases

Bounds are deliberate: 16 MiB artifact, 1 MiB BSON document, 5,000 source records,
10,000 target rows, 5,000 likes per post, bounded JSON depth/nodes, supported date
years 1..9999 and conservative 512-byte encoded indexed strings. Extraction limits
raw BSON to 8 MiB. These are disposable safety bounds, not a streaming production
converter or demonstrated production capacity.

Unsupported cases are never silently repaired:

- Unknown collection, manifest member or source top-level field; noncanonical,
  duplicate-key, oversized, corrupt, stale-pin or wrong-schema artifact.
- Duplicate/colliding public or unique keys; orphan owner/lesson/like references;
  duplicate likes or count disagreement. All collision participants quarantine.
- Wrong source owner type, noncanonical string owner, missing required field,
  unsupported control/event identity/state, missing terminal control evidence.
- Unsafe Long, Decimal128, negative zero, NaN/infinity, invalid counter or date;
  unsupported BSON binary, regex, code, undefined, timestamp and other non-JSON
  values. Supported numeric subtypes preserve JS logical values; retained raw
  BSON preserves the original subtype.
- Mixed BSON Date/ObjectId outside explicitly mapped fields; history entries with
  unknown members, missing nested ID or wrong ID/date/score type. Inventing nested
  IDs would change public history identity, so those records quarantine.
- Incomplete mutation receipt without result; malformed operation/hash/type;
  ambiguous explicit-null native control sourceTimelineId, which the base control
  table cannot distinguish from absence. Valid historical receipt timeline
  absence/null/old values are retained, not assigned current provenance.
- Unsupported JSON object/array shapes, malformed UTF-8 or BSON that does not
  round-trip exactly; oversized indexed keys. No truncation, coercion or inferred
  loss policy is offered.

Capacity exhaustion refuses the dataset. CLI exit 0 means conversion complete;
2 means a complete quarantine report; 1 means refusal. Only the importer can
report committed/reconciled migration success. Source=convertible+quarantined in
every per-family report; convertible does not mean imported.

## Disposable execution and evidence

Real MongoMemoryReplSet authentication uses ephemeral generated credentials. An
inspected synthetic read-only principal performs snapshot raw-BSON extraction;
MongoDB denies its write attempt and extraction rejects a root client. Before/after
source BSON inventories agree. An extra source collection prevents successful
export. No Atlas client or real-data extraction path is supplied.

The final source contains **19 records across thirteen families**, producing
**21 rows across fourteen tables**, including two ordered likes. Input identity:
`9b5ea940af35bc01b4169e6d75e0e930c41f27d20c73890a05c6d025afc6a997`.
M2 manifest digest:
`ef8b4b33fc66f8e1c2b6cdbf6df0c97d6c39c0aac3257238415d82a2477b5502`.

Retained evidence includes `mongo-source-final.json`, the fresh backend snapshot's
`mongo-extraction.json` and `mongo-conversion.json`, `reconciliation.json`, per-target
local witnesses, complete Jest JSON/logs, typecheck/lint comparisons and gate
results under `.release-validation/migration-m6-a`.

The complete disposable PG run passed **548/548 across fifteen suites**. The full
backend validation of the final source passed **975/975 across 45 suites**, plus
**4/4 e2e**, build and source typecheck. This includes the 35-case converter suite
and the expansion-limit and media evidence regressions. Final security/hygiene gates are recorded in
the detailed report. Whole-spec typechecking retains exactly
the same 121 historical diagnostics as M5; broad lint retains 1,087 historical
errors/141 warnings, with no new diagnostics. Focused new-file lint passes.
No pending run or earlier failed attempt is counted as accepted validation.

Runnable components, from a **fresh dotenv-free synthetic working copy** with
installed backend dependencies:

```powershell
cd lingua_ai_backend
$env:APPLICATION_PG_EXPORT_M6_REHEARSAL = 'true'
node node_modules/jest/bin/jest.js --runInBand --testPathPatterns synthetic-mongo-rehearsal.spec.ts
node -r ts-node/register/transpile-only src/tooling/application-convert-cli.ts --input ../.release-validation/migration-m6-a/mongo-source.json --report ../.release-validation/migration-m6-a/offline-report.json --synthetic-id synthetic-m6-11111111111141118111111111111111 --timeline 11111111-1111-4111-8111-111111111111 --control-version 1
```

Exports/reports use exclusive creation: retained evidence is never overwritten by
these components. For PG, combine the existing application Compose overlays
through `compose.adapters.json` with `compose.rehearsal.json`, an inspected unused
internal subnet overlay and a new project/evidence directory. Mount the exported
source read-only at `/evidence/mongo-source.json` and a writable synthetic evidence
directory at `/evidence`. Use `jest.rehearsal.config.cjs` to run the full suite, or
`--testPathPatterns application-migration.integration.ts$` for the new rehearsal.
No database ports are needed. Do not reuse/delete old volumes to obtain address
capacity. Exact accepted local runner commands and mount configuration are retained
in the detailed report and `run.cjs` beside it.

## Inactive runtime, media and remaining compatibility work

Existing production controllers and services remain on Mongo. No PG Nest provider,
authentication strategy, login/allocation flow, read routing or environment switch
is registered. The complete 33-route/T01–T23 inventory remains in M5; no production
route is newly covered by this converter. Existing M4 test adapters validate JWT
subject, principal lookup, expected store/generation, owner, WriteTx and receipt
boundaries; those are synthetic adapters. A real provider still needs the complete
DTO/error/protocol/readiness/abuse/service graph and C1/C2 authorization. There is
no reproduced safe runtime defect that justifies activating unfinished protocols.

Synthetic media reconciliation binds its digest to source identity and sorted
observations, including owner, version and byte checksum. It classifies references as retained,
missing, duplicate, owner-conflicting, pending or unknown. Unreferenced observations
are retained. Restart/replay yields stable evidence; deletion/completion permission
is always false. No real object storage, removal or upload is wired. C3 remains.

Before any cutover, prioritize behavior/integrity differences that affect users:
Mongo type-bracketed ownership, legacy orphan/unique collisions and incomplete
receipts need explicit data decisions; Unicode/encoded-text ordering, tied/missing
timestamp sorts, future like-member ordering and case/alias regex membership need
accepted response/query parity. Preserve source SRS timestamps/history order and
receipt request hashes. Do not normalize legacy records merely to make checks pass.
PG immutable repair history also needs a separately reviewed maintenance protocol
before enabling Mongo-equivalent repair rollback. Larger real inventories require
bounded pagination/streaming, interruption/resume design and capacity testing.

Mongo natural collection order is not an exported application contract in this
bundle. The source lesson sort is stable for tied weight/order, card listing can
have no explicit sort, and feed timestamps can tie. Preserved IDs/timestamps do
not prove those responses retain their earlier natural order. Explicit accepted
ordering policies and differential tests remain a staging/cutover gate.

## Ordered work before integrated staging or cutover

1. Assign C1–C3 owners and obtain independently reviewable external trust,
   fleet/restore/credential/network/restart and media binding evidence. Keep all
   activation gates closed while designing the remaining protocols.
2. Resolve legacy quarantine and user-visible ordering/coercion decisions. Extend
   synthetic fixtures and independent parity checks from those decisions; obtain
   organizational review of converter/importer and their limits.
3. Design and review authorized SEAL→INSTALL→IMPORT→RECONCILE→OPEN, exact authority/app
   generation provenance and recovery ownership. Implement production INSTALL only
   after its trust root is verified. Never use this local witness as that root.
4. Complete inactive runtime provider/auth/read/login/allocation/DTO/error/protocol,
   abuse and readiness integration against the whole M5 route matrix; then prove
   fleet stale-writer/recovery-worker coordination with real multi-instance tests.
5. Complete media identity/intent/dispatch/reconciliation under C3; prove uncertain
   effect recovery and all-writer reference exclusion before permitting removal.
6. Expand disposable rehearsal to approved scale: measured extraction/import and
   validation time/memory/WAL/locks, pool saturation, disk/backup growth, contention,
   authority availability, restart/takeover and operator response monitoring.
   Thresholds, alerts and recovery SLOs require named operational ownership.
7. Confirm old Atlas credential/session rejection, Atlas roles/network/activity,
   remote JWT remediation, hosted scanning/required checks/push protection and every
   external App/webhook/hosting branch trigger before any publication. Tracked
   Actions without deploy steps do not exclude external deployment.
8. Rehearse the complete authorized topology with synthetic staging artifacts,
   independently validate manifests/counts/checksums/references/media/provenance,
   and record rollback/restore recovery before and after first PG acknowledgment.
   Obtain explicit real-data/cutover approval separately. None is granted here.

Safe offline synthetic follow-up is ready within these bounds. Integrated staging,
production trust, real data migration and cutover remain **blocked/conditional**
on the evidence and protocols above.
