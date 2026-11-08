# M4-D inactive recovery delivery and import assessment

Baseline `6c0aa094f41529ccc87fd00f80899cc16d01c101`. Protocol decision before
implementation; no live application integration or cross-database atomicity.

## Invariants and supported state machine

M4-B CLOSE first commits authority CLOSED, then application A0 drains writers and
commits its barrier. M4-C OPEN requires the latest completed CLOSE, adopts the
same bound lineage/store, and opens authority last. WriteTx pins authority revision,
generation, store and current immutable adoption inside A0, before owner/receipt/
resource effects; fresh authority checks precede commit. A pre-barrier writer may
commit after its final check; no instantaneous cross-database revocation exists.

Recovery never creates an opposite intent, changes immutable coordinator ownership,
allocates a generation or infers abortion from absence. It discovers the durable
original request under the authenticated operator, then resumes only that request.
PREPARED -> APP_COMMITTED -> VERIFIED -> COMPLETE remains the sole progression.

Delivery epochs are **execution fences for the same original authorization**, not
leases or intent ownership transfer. A new bounded delivery atomically appends a
monotonic epoch under H0. Every authority progression checks its exact delivery
UUID/worker/epoch/request digest under H0 in the same local transaction. Earlier
deliveries and unfenced original executors cannot subsequently finalize. No clock,
TTL, expiry, lease steal, coordinator-ID rewrite or credentials takeover exists.
Different workers execute the same persisted coordinator authorization; any actual
operator/coordinator ownership transfer still needs separately verified isolation.

Application execution is the existing exact-plan idempotent CLOSE/OPEN step. An
older delivery may finish that same local operation before a newer delivery's
authority step; it cannot finalize authority. Delayed application statements after
supersession fail event/control-version/revision/generation checks. There is no
claim of remote cancellation when an authority epoch changes. Never use delivery
epochs to authorize non-idempotent domain or external effects.

H0/state/intent/delivery append -> local COMMIT -> release authority locks/client ->
application A0 and local COMMIT -> release app -> fresh observation -> H0/CAS.
No H0 spans an app query. A0 order remains owner, permanent receipt, barrier,
resource, child. Discovery/attempt/outcome evidence is durable and append-only.
At most eight new deliveries per intent; exact delivery replay does not consume
another attempt. Exhaustion requires manual review, not automatic counter reset.
One invocation performs one bounded recovery pass; no startup/background loop.

Outcome classes remain VERIFIED_COMMITTED, VERIFIED_REJECTED_ABORTED (invalid input
only), PENDING_RECOVERY (including unavailable/unknown commit), and
INCONSISTENT_MANUAL_INTERVENTION. Final authority journal success must still match
the exact current COMPLETE intent and latest state event. Lost journal acknowledgments
are inspected using the same delivery ID; missing journal evidence is not success.
Unknown unkeyed business writes remain ambiguous. Keyed reset inspection remains
read-only, owner/key/epoch/original-timeline bound and never replays a mutation.

## Generation import decision and provenance boundary

M2 sections 6.2/6.3/10.4 require completed source CLOSE plus independently proven
old-process isolation and current authority high water, fresh authority issuance B,
separate SEAL(A), INSTALL(B CLOSED), IMPORT binding and RECONCILE intents. Applied
M4-C schemas cannot express those transitions: generation binding is immutable and
OPEN explicitly requires the same lineage. Internal issuance/audit counts cannot
detect a coherent authority rollback. A JSON reference or synthetic hash is not an
independent high-water witness, isolation proof, converted backup or media inventory.

Implement read-only candidate inspection and durable **assessment-only** provenance
in the synthetic authority. It binds actual current authority/app observations,
schema seals, source inventory fingerprint and caller's candidate identity. It
never updates state/issued/binding/control, inserts converted rows or reports an
import committed. A restored/mismatched source requires SEAL/INSTALL; even a matching
store remains blocked for production import by missing external proof. Unsupported
issuance/install/adoption APIs do not exist. Real restoration and physical recovery
remain NOT VALIDATED; administrative stale-control injection is labeled accordingly.

## Domain/effects boundary

Integrated isolated WriteTx: users me/profile, learning completion, progress reset
and keyed reset recovery. Pending recovery covers CLOSE and same-lineage OPEN.
Missing adapters: user creation/auth flow; privileged lesson catalog writer;
flashcard CRUD/review plus permanent operation receipts; Community desired likes,
post CAS/media metadata and mutation receipts; Chat owner/language barrier plus
pair/clear/frozen receipts and provider cancellation/final checks; audit maintenance
with epoch/revision CAS and append-only rollback evidence; conversion/cutover tools.
Each needs the existing branded transaction dispatcher, A0 before owner/receipt/
barrier/resources, poison-on-error semantics and actual authorized principal.

Media remains deferred. Metadata intent/operation identity must precede effects;
retained object version/key/hash/size/MIME acknowledgment establishes an effect,
not an HTTP timeout or absent metadata reference. Permanent owner/type/public-key
to internal-effect binding prevents duplicate effect allocation. Unknown PUT/DELETE
retains evidence/permits and requires isolated full inventory reconciliation. No
live bytes, storage configuration or storage/DB atomicity is implemented here.

## Validation obligations

Real independent app/authority services, actual role denials, delivery conflicts,
duplicate deliveries, stale execution tokens, two recovery processes, process death,
lost authority/app COMMIT responses, pending discovery after database restart,
control/generation corruption, immutable evidence, known-abort rollback, timeouts
and bounded attempts. Existing M3/M4-A/B/C suites must still pass. Administrative
faults and external-proof limitations remain explicit; global fencing and physical
restore validation are not inferred from local green tests. Dedicated SELF-REVIEW
and final evidence matrix are retained in the M4-D local report.
