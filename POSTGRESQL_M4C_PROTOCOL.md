# M4-C inactive same-lineage OPEN and recovery

Baseline `1faf33e64c137663e548f1f486877e58bc53bb8a`. This protocol is defined
before implementation. It extends the tested M4-B CLOSE/WriteTx subset without
claiming an atomic cross-database transaction or activating business traffic.

## Scope decision and preconditions

Support **resume adoption of an already-bound, same-lineage store** after an exact
completed M4-B CLOSE. This is a normal close/reopen cycle, not M2 IMPORT of a
converted/restored/new store. No timeline issuance, generation change, binding
rewrite, SEAL/INSTALL, conversion or orphan-effect resolution is authorized.
Those operations cannot safely be inferred from current M4-B fixtures. They need
their own reviewed intent kinds, backup/isolation evidence and media reconciliation.

OPEN requires the exact latest completed CLOSE, matching current generation,
timeline, app identity/control version, schema histories and a read-only app
inventory fingerprint. A durable adoption receipt binds those observations and
the authenticated operator/immutable plan. The only supported effects profile is
`same-lineage-no-effects-v1`: no object ledger/binding obligations, no upload/remove
effect history and no ACTIVE effects. This is synthetic-only; empty metadata is
not proof that production object bytes do not exist.

## State machine and locks

| Phase | Authority | Application | Permitted next step |
| --- | --- | --- | --- |
| Closed idle | Latest CLOSE COMPLETE, no pending intent, no effects | Exact CLOSED barrier and existing immutable generation binding | Capture inventory without authority locks |
| OPEN PREPARED | Commit CLOSED/revision+1, durable intent/adoption/step/audit under H0 | Still CLOSED | Release all authority SQL locks/client; apply exact app OPEN |
| APP_COMMITTED | Still CLOSED at begin revision | App OPEN event/control version+1 committed atomically, inventory unchanged | Fresh app observation, then authority-local step 2 |
| VERIFIED | Still CLOSED | Exact committed OPEN event/control and unchanged pre-open inventory | Fresh verification, then authority-only completion |
| COMPLETE | Commit OPEN **last**, revision+1, step/audit; adoption immutable | Already OPEN | New fresh WriteTx admissions; completed retry observes current control only |

Use the existing shared authority intent/step tables and unique pending-intent
constraint so OPEN and CLOSE cannot pass each other. Plan identities, logical
coordinator UUID, actor/session_user, source CLOSE, generation/revision, app event
and adoption fingerprints are immutable. No expiry, opposite transition, automatic
takeover, phase skip or cancellation is invented.

Authority order is H0 `(110013,1)` → state/intent rows → local commit. No authority
lock/client spans app acquisition or observation. App order is A0 global fence →
actor/owner → receipt → resources/children. OPEN changes app control under A0,
retains fence_version and never changes timeline/generation. The app can say OPEN
while authority is CLOSED; WriteTx must reject that partial state. Old admissions
are pinned to authority revision as well as generation and reject after reopening.
A writer that passed its final check may commit before the CLOSE app barrier;
OPEN cannot overtake that barrier. No instantaneous cross-store revocation claim.

## Recovery outcomes

Recovery uses fresh real authority and app reads and retains original IDs.

| Outcome | Required evidence | Action |
| --- | --- | --- |
| VERIFIED COMMITTED | Exact COMPLETE intent/latest authority event and compatible committed app event/control | Return current verified completion; do not reapply app work |
| VERIFIED REJECTED/ABORTED | Deterministic pre-SQL input rejection | Reject; a valid absent intent is never called aborted; ID collisions require intervention |
| PENDING RECOVERY | Missing valid intent, unknown acknowledgement, reachable partial matching phase, or unavailable database | Inspect/retry the same plan within bounded attempts; never infer rollback or OPEN |
| INCONSISTENT / MANUAL INTERVENTION | Contradictory identity/generation/schema/event/inventory, superseded context or missing immutable evidence | Preserve CLOSED/pending evidence and refuse repair/reopen |

Absence is not proof that an in-flight commit cannot still arrive. SQLSTATE known
abort and uncertain commit remain distinct. Pending intent/adoption receipts never
disappear. Recovery after process/database restart resumes only the exact original
plan; it does not manufacture a new authorization or silently reconcile corruption.

For uncertain owner reset, add a **read-only diagnostic inspector**, distinct from
the existing fenced business recovery GET. It binds a synthetic authenticated
principal and original timeline, reads only that owner's permanent key/epoch
receipt and never writes, retries a mutation or touches F while CLOSED. A matching
immutable receipt proves historical commitment; absence remains pending. Conflicts
require intervention. Unkeyed profile writes have no operation receipt and remain
ambiguous; current field equality cannot prove that particular request committed.

## Effects/media contract

Metadata transactions do not establish storage/DB atomicity. Existing C2 deletion
intent must be owner/revision-authorized before metadata removal; upload prepare
and remote PUT are outside app SQL, while remote DELETE follows committed reference
removal. Only ledger acknowledgement of a retained object version establishes an
effect; timeout/connection loss preserves pending intent/permit and uncertain bytes.
Duplicate prevention needs permanent public-key/internal-operation binding, exact
effect identity and retained version acknowledgement, not blind retry or deletion.

Provide read-only reconciliation planning that classifies metadata/ledger/effect
obligations and blocks this no-effects OPEN profile on any unsupported obligation.
No upload, delete, object mutation, SeaweedFS access or storage configuration is
implemented. A future full reconciler must inventory every page/version under a
completed CLOSED barrier and independently verify isolation/history before adoption.

New migrations are opt-in, LF/checksum/catalog sealed successors to M4-B. Applied
M3/M4-B SQL bytes remain unchanged. Only explicitly selected synthetic schema
profiles may consume the new catalog; old adapters continue rejecting it.

## Concrete admission and trust boundary

The authority admission projection returns the current completed OPEN's intent ID,
request hash, application event ID and control version. In the same transaction
as every supported business mutation, `m4c_touch_fence` locks A0 and requires these
values to match the immutable application adoption, its request/hash, and current
control. It then invokes the existing generation/store/revision guard. Runtime
EXECUTE on the older M4-B fence is revoked in this new synthetic profile. A valid
legacy OPEN event therefore cannot replace a current adoption receipt.

SQL operator step evidence remains a trusted operator attestation, as in M4-B;
there is no SQL query into another database. Only the concrete inactive coordinator
obtains fresh application evidence for this interface. Operators/administrators
are trusted principals, not adversary-isolated tenants. Business owner binding is
provided by the explicit synthetic caller; production authentication and all-domain
access control remain separate activation requirements. No injectable success
callback, live authority URL, environment activation flag or startup migration exists.

Read-only CLOSE recovery verifies current authority identity/revision/event and
exact application completion. A PREPARED CLOSE with no verified app commit stays
pending; it does not infer an abort or repair contradictory data. Exact CLOSE retry
uses the existing fail-closed SQL checks. Superseded completions are classified as
inconsistent current context, even when their historical intent remains immutable.
