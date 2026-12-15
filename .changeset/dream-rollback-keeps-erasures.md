---
"@omega/memory": patch
---

Fixed: rolling back a dream no longer brings back a record that was erased after the dream. The rollback leaves out every record the store erased since the dream (its `erasedIds()`), keeps them on the store's erased list, and skips the byte-exact rewrite of the pre-dream file in that case (`byteExact` is then `false`). The dream's own changes are still undone. `InMemoryMemoryStore` now has `erasedIds()`, as `FileMemoryStore` does.

Fixed: the dream receipt file, which holds the store's pre-dream records for rollback, is now sealed (AES-256-GCM) under a key derived from the memory store's data key whenever the store is encrypted at rest. `FileDreamReceiptStore` takes a new `keyStore` option for this, and the dreaming engine sets it for the receipt file it creates. A clear-text receipt file from an earlier release is still read, and the next save seals it. A store with `encryption: false` keeps a clear-text receipt file.
