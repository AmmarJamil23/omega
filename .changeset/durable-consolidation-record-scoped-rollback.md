---
"@omega/core": patch
---

Fixed: a durable `memory_write` step that uses `consolidation` keeps a rollback bundle that holds only the record its write replaces, as a direct step does. It used to keep a snapshot of the whole memory store, return it on the step's receipt (with every tenant's records), and restore it on compensation, which removed every record written after the step. Compensation now deletes the step's record, or writes back the record it replaced under the same id; a whole-store bundle an earlier version kept is still restored as before.
