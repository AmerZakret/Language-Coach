# M4 operational trust and INSTALL decision

Decision: **production high-water trust UNVERIFIED; INSTALL DISABLED**.
M4-G adds no trust subsystem and does not relax M2/M4-E/F requirements.

| Operational question | Current evidence and required decision |
| --- | --- |
| Which store is the authority? | The independent timeline-authority PostgreSQL owns issued timeline IDs, generation/revision, audit, coordination intents, permits and object journal. The application database cannot authorize itself after rollback. |
| What prevents independent authority rollback? | Internal append-only tables alone do not. The synthetic M4-E/F topology requires a separately retained checkpoint database plus independently pinned minimum configuration. Production needs independently retained immutable high water/history/WAL, a named owner and verified restore/quorum policy. Those guarantees are not confirmed. |
| How are restore permissions separated? | Application restore operators must lack authority/checkpoint restore or floor-lowering credentials. Authority restoration needs a distinct approval/access path that cannot roll back the retained witness/config. Separate credentials, admin ownership, backup/WAL retention and restore sets must be demonstrated operationally, not inferred from SQL grants. |
| Who may authorize INSTALL? | No current application flag, API, local operator UUID, synthetic fixture or database role can authorize production INSTALL. It requires explicitly designated data/loss owner and independent operations/security restore/isolation approval, with authenticated durable authority authorization. Real people, delegation and approval records are not yet supplied. Current code always refuses INSTALL. |
| What must survive application/authority restore? | Issued-ID/generation/revision/audit high water; maximum acknowledged app/receipt history or explicit approved loss boundary; original immutable source/conversion/backup manifests; coordinator intents/steps/outcomes; permits/isolation and object/version journals; retained minimum/configuration/identity; object versions and receipts. An application snapshot or its own metadata cannot prove these survived. |
| Required topology | Independent application and authority physical clusters/volumes/credentials/backup/restore domains; independently retained high-water/config evidence; private versioned object storage with retained versions. Two logical DBs in one cluster are insufficient for production isolation. Local Docker fixtures verify behavior only, sharing an administrator/host. |
| Required deployment isolation | Before INSTALL/OPEN, stop/revoke old Mongo/PG/authority-capable writers and coordinators, verify sessions/processes/network isolation and restart freeze, and demonstrate the deployed fleet uses the authenticated fenced adapters. Delivery epochs do not cancel remote SQL or prove fleet isolation. |
| Remaining external confirmation | Named trust/backup/restore approvers, immutable/offsite retention and floor preservation, production quorum/failover history, restore/loss approval, credential revocation, actual network/process isolation, object storage identity/version retention, and independent external review. |

Once that evidence exists, separately reviewed durable SEAL -> INSTALL(B CLOSED)
-> IMPORT binding -> RECONCILE -> OPEN intents are still required. M4-G domain
adapters and read-only media assessments supply none of those authorizations.
There is no production fallback to app metadata, old snapshots or a lower floor.

Current decision owner: **unassigned externally**. Required next action: project
owner identifies the data/loss approver and independent authority/checkpoint restore
owner, supplies topology/retention/isolation evidence, and commissions protocol and
operational review. No local test or commit substitutes for that approval.
