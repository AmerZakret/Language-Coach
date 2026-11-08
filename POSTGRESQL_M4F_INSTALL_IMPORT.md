# M4-F inactive INSTALL assessment and quarantine store transport

Baseline `d989c2c5c7e074e5175b410533443cb9c7a13e1e`, branch
`migration/postgresql-primary`. M2 sections 6, 7 and 10 remain authoritative.
No production INSTALL, generation adoption, cutover or business PG activation.

## Trust root and failure model

The M4-E test trust root is **both** the separately retained checkpoint database
(identity, authenticated append-only observations, chained hashes) **and** the
reader's independently retained `minimumCheckpointId` configuration. A fresh
authority snapshot must exactly match the latest retained observation, including
generation, revision, issuance/audit counts, timeline, mode and store binding.
The chain is integrity evidence under trusted administration, not an external
signature or proof against a malicious checkpoint administrator. Application
metadata, an artifact checksum and authority internal counts are not independent
anti-rollback proofs.

| Failure / adversary | Supported response | Trust limit |
| --- | --- | --- |
| Stale app image, coherent old OPEN/control/admission | Current authority/witness checks reject writes; SEAL closes exact A, retaining A | Raw old SQL guard alone can accept old metadata; all writers must use the proven facade |
| Authority process/server restart | Re-read durable state plus retained witness; no cached OPEN | Restart is not backup rollback; no production HA guarantee |
| Older authority backup restored to separate cluster | Current independent witness rejects coherent old authority | Demonstrated physical copy; original authority is never rewound |
| Checkpoint database/config both rolled back or compromised | No local mechanism proves their former higher state | BLOCKED BY EXTERNAL TRUST; retention/quorum/restore ownership needed |
| Missing, stale, unavailable, contradictory checkpoint | Refuse assessment/admission; never bootstrap from application | Outage is not permission to lower a floor |
| Store/lineage/schema/manifest substitution | Exact request, identities, catalog seals, immutable receipt and inventory must agree | Trusted source must itself be reviewed; arbitrary SQL dumps are forbidden |
| Independent database or transport failure | Remain denied/pending; inspect durable evidence before retry | No shared snapshot/transaction or automatic repair |
| Duplicate/conflicting operation, uncertain response | Retain original identity and evidence; exact observation/replay only | Absence is not proof of abortion; no ownership stealing |
| Competing recovery or delayed worker | Existing H0 execution epochs fence authority progression; app exact-plan A0 checks | Epoch change does not cancel executing remote SQL; shared operator is trusted |
| Compromised app rows or evidence/grants | Fresh sealed catalog plus exact source inventory/receipt check; refuse contradiction | Superuser/fleet compromise is outside synthetic isolation proof |
| Split brain / delayed old deployment | Require external termination, credential/network isolation and restart freeze before INSTALL | No local fixture proves fleet-wide isolation or maximum acknowledged history |

Locally trusted facts: real PostgreSQL 17.9 durable settings, checked schema/roles,
exact fixture identities, new owned volumes, retained independent test witness and
minimum configuration, real native backup verifier, bounded same-intent recovery.
Unresolved assumptions: production trust owner, immutable/offsite retention,
quorum/failover history, maximum acknowledged app/receipt revision, restore/loss
approval, old Mongo/PG/authority actors and credentials/network isolation, object
version retention, and independent external review. Synthetic generation B is
issued through the existing privileged fixture; it is not a production issuance
protocol. Shared local Docker administration is not production independence.

## Required INSTALL protocol (specification, not enabled)

INSTALL must be a separate durable authority intent after completed SEAL(A).
Its immutable request must bind intent/event/coordinator identities, authenticated
actor, environment and both stores, source A timeline/generation/CLOSED event,
control/floor/inventory/schema, issued target B timeline/generation, exact current
authority revision/checkpoint, artifact/producer manifest and independently
verified operational isolation authorization. B must be newer, never reused.
An app-side CLOSED marker alone cannot authorize the operation.

| Phase | Required durable evidence / transition |
| --- | --- |
| Before PREPARED | Fresh retained high water; exact complete SEAL; verified source/artifact; no pending intent; exclusive authorized coordinator and independently proven old-actor isolation |
| PREPARED | H0/state/intent CAS authorizes exact INSTALL and deny-admission MAINTENANCE/B; commit intent/audit/step, release every authority lock/client; independently retain authorization checkpoint |
| Application commit | A0 verifies current CLOSED/A tuple and immutable source proof; atomic event and B CLOSED control/binding installation, increment control version/floor, retain original A evidence/receipts; no domain replay or receipt rewriting |
| APP_COMMITTED | Fresh exact committed event/control/binding/schema/inventory observed; authority-only delivery-fenced step appended |
| VERIFIED | Repeat fresh app and trusted authority/checkpoint verification, immutable evidence agreement; no phase skips |
| COMPLETE | Exact current intent and epoch; append completion/audit under H0; remain MAINTENANCE/B and retain independent completion checkpoint; verify all stores again before returning completion |
| Unknown commit / process loss | Preserve pending intent and same IDs; independently inspect actual durable evidence, then exact bounded retry; never infer success, cancellation or rollback from a lost client |

One pending authority intent at a time. Different digest under the same identity
conflicts. Delivery epochs preserve original coordinator ownership and are not
leases or ownership transfer. A0 spans app transaction through commit; no H0 spans
app/checkpoint SQL. A stale worker cannot finalize after epoch supersession, but
may finish an already executing idempotent app operation before the newer barrier.
All counters/floors advance monotonically; no downward repair, cancellation to
OPEN, expiry-based takeover, arbitrary step jump or automatic background retry.

After INSTALL completes, separately authorized IMPORT **binding** must verify
conversion/native artifacts, exact target CLOSED/B event, store identity, schema,
counts, references, receipts and object obligations, append immutable cutover
receipt, then bind authority without changing mode. RECONCILE subsequently verifies
retained object versions/effects and the exact barrier before authority CLOSED/B.
Only then may a separately validated OPEN run, opening authority last. M2 IMPORT
is not a parent intent wrapping SEAL/INSTALL or a data converter.

These transitions are unavailable because external isolation/retention proof and
reviewed INSTALL/IMPORT/RECONCILE SQL are missing. No provisional app state can
be called installed. `install()` and `importGeneration()` still unconditionally
throw `INSTALL_ISOLATION_REQUIRED` before any mutation.

## Implemented read-only assessment

`IsolatedGenerationCoordinator.assessInstall()` captures input without evaluating
accessors, requires exact complete current witnessed SEAL, observes sealed source
under verified schema, and checks authority again. Missing/partial/superseded intent,
different owner/digest, stale floor, unavailable witness, changed source or bad
schema refuses. The frozen result always has `installAuthorized:false` and
`importBindingAuthorized:false`, with explicit external blockers. It neither
persists a new intent nor supplies an authority authorization token.

## Synthetic quarantine import rehearsal

The opt-in `Test-GenerationRestore.ps1 -WithQuarantineImport` extends M4-E's
actual physical backup/restore. Only fresh uniquely named/labeled source and
restored volumes are used. All prior and newly failed evidence volumes remain.
After restored source A is physically verified and SEAL recovery completes under
current B, the host retains the blocked assessment, source inventory and transport
intent. The helper runs only inside that session's verified restored-app container.

1. An atomic retained run directory prevents another shell process from importing
   with the same run identity. Existing output/targets are never overwritten.
   Failed target creation returns explicitly even inside a Bash conditional or
   command substitution; a real existing-target collision preserves its marker.
2. Native `pg_dump` captures only reviewed lc_app/lc_meta schemas/data, preserving
   native values, missing/null payload representation, original lineage/receipts,
   evidence and histories. No production record, arbitrary external dump or BSON
   conversion is accepted. SHA-256 producer evidence is retained separately.
3. Each candidate is a new `lc_import_test_*` database owned by fixture bootstrap,
   marked quarantine, with connection limit zero and every app role's CONNECT
   revoked. Name/marker/owner also fail supported application identity checks.
   Global function default privileges omitted by schema-filtered pg_dump are
   provisioned exactly; the reviewed catalog seal is never relaxed.
4. Verify producer presence and exact digest before native SQL. Restore schema,
   data, indexes, FK/check/unique constraints, functions, ACLs and immutable triggers
   in **one** psql transaction with ON_ERROR_STOP. No partial restore is successful.
5. Kill the actual psql process at a server-observed advisory-lock barrier after
   all native statements but before COMMIT. The backend can remain executing after
   client death; explicitly resolve that exact disposable backend, then observe
   no residual sessions and no application schemas before retrying the same bytes.
   Source/default-privilege provisioning remains separate from restored contents.
6. Fresh candidate verification uses one REPEATABLE READ READ ONLY snapshot with
   5-second statements/15-second transaction bound, reviewed full catalog, sorted
   counts and server-side JSON-text SHA-256 of **every** app/meta table. Per-table
   10,000-row and aggregate 4-MiB checks precede hash aggregation. Native bigints
   never round-trip through JS numbers for row content. FK reconstruction plus
   exact full contents verifies native relational consistency of this fixture.
7. A complete duplicate restore fails atomically; successful replay means fresh
   verification, not another restore. Missing/corrupt producer evidence refuses
   before SQL. A separate duplicate shell refuses retained run ownership. Real
   runtime CONNECT, immutable receipt deletion, and changed same-count contents
   are tested. Deliberately corrupted candidates remain quarantined evidence.
8. Retain dump, producer hash, assessment, pre-import inventory, host transport
   records and verification result. Verify source and current witnessed SEAL again.
   Return only `QUARANTINE_COPY_VERIFIED`, with both authorizations false. No store
   binding, generation installation, OPEN or application runtime connection occurs.

This verifies synthetic native store **transport**, not adopted generation import,
production restore authorization, malicious-dump safety, maximum-history recovery,
Mongo conversion or cross-store atomicity. Checksums require the trusted producer;
they are not authentication. The helper is not a production importer/CLI. Native
import lost-COMMIT-response, coordinator takeover and INSTALL-specific restart
interleavings are not claimed: there is no supported INSTALL executor. Existing
SEAL/CLOSE/OPEN real lost-response and multi-process tests remain applicable only
to those supported paths. Future candidate promotion must reverify everything
under a separately durable authority authorization and external trust evidence.

## Domain and media register

| M3 persistence | Existing proven M4 WriteTx coverage | Remaining integration |
| --- | --- | --- |
| users / users-lessons, lessons | Principal-bound me/profile and lesson reads in learning facade | Registration/auth/provider flow, privileged catalog writes |
| progress, progress resets | Completion, one award, epoch/revision reset, permanent reset receipt and recovery | General legacy audit/conversion disposition |
| flashcards / flashcard operations | None | CRUD/SRS/history/calendar semantics, permanent keyed receipts and recovery |
| Community posts/likes/references/mutation receipts | None | CAS, desired reaction membership/order, receipt freezing, media intents and effects |
| Chat messages/barriers/receipts | None | Owner/language ordering, pair/clear/frozen receipts, provider cancellation/final checks |
| progress audit repairs, conversion/control maintenance | Coordinator CLOSE/same-lineage OPEN/SEAL only | Privileged epoch/revision maintenance, generation installation, binding/cutover |

All M3 repositories remain inactive; no missing domain adapter is enabled.
For media, future DB evidence must durably bind authenticated owner, public
operation type/key/request hash, immutable result/tombstone, lineage/generation,
authority permit and internal UUID, storage backend/key/version/checksum and
effect completion/outcome. External mutation belongs outside retryable DB-only
callbacks. A replay observes the original receipt/permit/object version; missing
or uncertain effect evidence remains pending. Reconciliation must compare retained
object versions and durable effects, preserving orphan/unknown evidence and never
purging on absence. Empty app references or ledgers do not prove storage absence.
Existing no-effects/read-only boundaries remain; no SeaweedFS object is accessed.

Detailed current test counts, fault coverage classifications, five reproduced
corrections and local checkpoint gates are in
`.release-validation/migration-m4-f/REPORT.md` and `SELF-REVIEW.md`.
