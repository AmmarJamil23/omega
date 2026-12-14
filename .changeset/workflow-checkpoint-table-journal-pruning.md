---
"@omega/core": minor
---

Added: `PostgresWorkflowRunStore` and `SqliteWorkflowRunStore` implement `appendCheckpoint`, so a workflow thread checkpointer writes each round as one row in a checkpoint table (`<table>_checkpoints`, `omega_workflow_run_checkpoints`) instead of rewriting the whole run record. Bytes written per round stay flat as a run grows: a 60-round run with 2 KB outputs writes about 1.6 MB in total on PostgreSQL. With `createTable: false` and no checkpoint table, the Postgres store keeps saving whole records. `FileOmegaDurableTaskJournalStore` takes `maxTerminalRecords` (default 4,096), `minTerminalRecordAgeMs` (default 24 hours) and `autoCompactDeadLines` (default 1,024): past the cap, a save prunes the oldest finished records older than the minimum age, never a paused tool step, and the file is rewritten whole once enough superseded lines pile up. `applyCheckpointAppendToRecord` is exported.

<!-- api-compatible: @omega/core#FileOmegaDurableTaskJournalStore.constructor - the only change is a new optional trailing parameter (options?: FileOmegaDurableTaskJournalStoreOptions); every existing call that passes only the file path still compiles -->
