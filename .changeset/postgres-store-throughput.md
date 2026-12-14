---
"@omega/core": minor
---

Changed: the harness's Postgres stores hold the event loop only for a statement's round trip and send only what changed. On localhost PostgreSQL 16, 400 operations over 100 items run at about 800 a second on the work queue, 930-1,050 on tenant leases, 560-575 on the society store and 360-380 on the process kernel, with no operation above 6 ms. A work-queue operation is now one statement: the write checks that no other writer has stored a newer event and, when one has, returns those events in the same round trip (new optional `WorkQueueEventStore.appendIfCurrent`; the Postgres store has it on its default client). The process-kernel snapshot row holds the header and process ids, and the society snapshot row holds counts, with members, assignments and commitments one row per entry in `<snapshotsTable>_parts` and the ledger read back from the events table; each change writes only the rows that changed. Staging a process-kernel mutation no longer copies every record.

Added: `queryTimeoutMs` (default 10000) on the work-queue and tenant-lease Postgres stores, and `PostgresQueryTimeoutError` from `@omega/core/harness-os-runtime`, thrown when a statement does not answer in time (the bridge then opens a new connection). `TenantLeaseStore.renewAsync` (optional; the Postgres store has it), which the tenant-lease manager's heartbeat uses so renewals do not hold the process.

Upgrade: rows the earlier version wrote still load. An earlier version cannot read process-kernel or society snapshot rows this version wrote and refuses them, so roll back only with the snapshot tables restored. Catch `PostgresQueryTimeoutError` where you catch store errors: the timed-out statement may still have committed.
