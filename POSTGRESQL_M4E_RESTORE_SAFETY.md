# M4-E inactive witnessed SEAL and physical restore safety

Baseline `853ad7a30aec468af128631af1ef4aba1d1b7464`. Defined before implementation.
No production authorization or cross-database atomic transaction is implied.

## Trust boundary and implementation decision

App data/control, independent authority, and a new synthetic checkpoint store are
three separate PostgreSQL restore domains. A checkpoint is an actual append-only
observation of authenticated authority state, not caller-provided success evidence.
Reader configuration pins a minimum checkpoint ID outside the app restore set.
Missing configuration/row, wrong scope/history/schema, lower generation/revision,
or conflicting lineage fails closed. Current state must match the latest checkpoint
before a supported writer is admitted; an uncheckpointed authority commit stays
unavailable until verified recovery, not silently accepted after timeout.

The checkpoint service and pinned configuration are trusted external assumptions.
This tests independence from app/authority restores, not irreversible storage,
WORM retention, production quorum or a universal anti-rollback witness. Coherent
rollback of every independent anchor/configuration remains an activation blocker.
No app metadata can bootstrap or lower the checkpoint floor. Synthetic generation
allocation uses the existing administrator fixture, then independently checkpoints
the issued B before M4-E SEAL; that is not a new production allocation protocol.

Implement SEAL: deny application writes on exact restored source A under already
issued/witnessed MAINTENANCE B, preserving A and all business/receipt evidence.
INSTALL and generation/store adoption are explicitly unavailable. M2 requires
independent old-actor termination/revocation/network isolation plus sequential
INSTALL/IMPORT/RECONCILE evidence. A synthetic checkpoint, empty object table or
supplied JSON reference cannot prove these operational facts. This specifically
blocks INSTALL/import rather than providing a weaker reopening bypass.

## State machine and lock order

SEAL requires exact source timeline/generation/control/event/state, target issued
B/generation/revision, app/store identity, schema manifests and checkpoint binding.
Authority uses the existing single-pending-intent/immutable step framework:
PREPARED -> APP_COMMITTED -> VERIFIED -> COMPLETE. Actor is session_user, original
coordinator authorization immutable; M4-D delivery epochs fence competing recovery.

1. Under H0/state/intent locks authorize SEAL, keep MAINTENANCE/B, revision+1 and
   immutable audit/intent/step. Commit/release all authority locks and connection.
2. Record and verify that exact authorization in the independent checkpoint store.
   If outcome is uncertain, inspect the same deterministic checkpoint ID.
3. Under app A0 verify source A tuple and binding, then atomically close it and
   append its immutable event/SEAL receipt. Do not change lineage, generation or
   domain rows. Already-CLOSED A is an exact barrier observation, not a second close.
4. Release app transaction; observe committed evidence afresh before authority
   APP_COMMITTED/VERIFIED. Complete only at exact target revision/identity, with
   no active/unreconciled external effects. Remain MAINTENANCE/B, revision+1.
5. Independently checkpoint completion and re-observe both stores before success.

No H0 spans app or witness SQL. Checkpoint locks never span authority/app queries.
App order remains A0 then owner/receipt/resources for supported business adapters.
Uncertain authority/app/checkpoint COMMIT remains pending until actual durable
evidence resolves it. Exact replay preserves IDs and evidence; no expiry, ownership
transfer, generation rollback, opposite pending intent or metadata repair is invented.
SEAL always retains source A; OPEN cannot consume a SEALED A under B.

## Physical restore harness

Only a new uniquely labeled M4-E project is a backup source. Guard Docker labels,
exact owned volumes, synthetic markers/database names and server system identifiers.
Use pg_basebackup with WAL streaming and SHA-256 manifest, then pg_verifybackup.
Each restored copy uses a newly created, empty, uniquely named volume; copy into
empty storage, never replace/delete/clear a volume. Record backup/checkpoint hashes
and system identifiers. No authority/witness data volume is mounted in an app-copy
container. No socket, published database port or production configuration is used.

Capture app A while OPEN with synthetic data; complete source CLOSE, advance
synthetic authority to B/MAINTENANCE and checkpoint B independently. Boot an older
physical app copy on a separate container; preserve A and demonstrate rejection of
old writes and exact SEAL recovery. Independently retain original authority and
witness evidence. A separate old authority copy may be used to prove checkpoint
rollback rejection; never restore the original authority to agree with the app.

Interrupted/partial copy and manifest corruption are tested in separate new empty
targets or read-only inspection; retain failed copies. Backups and original volumes
remain preserved. Physical copy/verification is not successful generation import,
production restoration, fleet isolation, media reconciliation or business activation.

## Validation and remaining boundaries

Real DB checkpoint monotonicity/scope/role tests; missing/stale/unavailable anchor;
SEAL exact/duplicate/competing plans, old generation, bad metadata, immutable evidence,
rollback and uncertain COMMIT; separate-process recovery/delivery fencing; physical
app and optional authority-copy restart/restore proofs. Re-run M3/M4-A/B/C/D,
backend/e2e/build/typecheck/security/release/hygiene. Dedicated SELF-REVIEW retains
failed reproductions and corrections. Results and invariant/type/result/limitation/
activation-blocker matrix live in `.release-validation/migration-m4-e/REPORT.md`.

Full-domain/provider/HTTP adapters, media/version reconciliation, synchronous HA,
physical recovery operational authorization, retained high-water trust ownership,
INSTALL/IMPORT/RECONCILE and external independent review remain activation blockers.
