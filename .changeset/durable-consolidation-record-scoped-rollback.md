---
"@omega/core": patch
---

Fixed: a durable `memory_write` step that uses `consolidation` keeps a rollback bundle that holds only the record its write replaces, as a direct step does. It used to keep a snapshot of the whole memory store, return it on the step's receipt (with every tenant's records), and restore it on compensation, which removed every record written after the step. Compensation now deletes the step's record, or writes back the record it replaced under the same id through the store's `update` (a store without `update`, such as `SqliteMemoryStore`, refuses that case and writes nothing); a whole-store bundle an earlier version kept is still restored as before. The step's journaled result keeps only its own record in the apply result's diff and restored snapshot.
