---
"@omega/memory": minor
"@omega/core": patch
---

Fixed: rolling back a dream no longer restores or un-lists a record erased after the dream, including expired records purged during Phase 4 and subsequently erased again by the user across file, SQLite, and in-memory stores. `DreamUndoSnapshot` records which erased-list entries were written by the dream's own purge (`erasedByDreamRecordIds` and `erasedByDreamCounts`), stores leave a content-free erasure count when an already-listed id is erased again, and rollback lifts only entries whose count still matches while failing closed on legacy receipts. `InMemoryMemoryStore` now has `erasedIds()`, matching `FileMemoryStore` and `SqliteMemoryStore`.

Fixed: erasing a record after a dream scrubs that record and its content from saved dream receipts (`priorBundle`, `priorRecords`, `priorFileBytesBase64`, and receipt summaries/conflict previews), while leaving non-erased records intact for rollback.

Fixed: the dream receipt file, which holds the store's pre-dream records for rollback, is now sealed (AES-256-GCM) under a key derived from the memory store's data key whenever the store is encrypted at rest. `FileDreamReceiptStore` takes a new `keyStore` option for this, and the dreaming engine sets it for the receipt file it creates. A clear-text receipt file from an earlier release is still read, and the next save seals it. A store with `encryption: false` keeps a clear-text receipt file.

Upgrade: no change is needed. `new FileDreamReceiptStore(filePath)` without options still writes a clear-text file; pass `{ keyStore: store }` to seal a receipt file you create yourself. An earlier release reads no receipts from a sealed file, so after a downgrade the dream history starts empty and those dreams cannot be rolled back.
