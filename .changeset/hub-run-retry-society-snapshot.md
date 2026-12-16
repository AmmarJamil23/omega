---
"@omega/core": minor
"@omega/cli": minor
---

Added: checkout-free `omega hub run <entry> --from github:<owner>/<repo>@<ref>` execution, workspace linking for `@future-agi/omega*` package coordinates in built checkouts, bounded default retries (6 attempts with full jitter) on SDK model constructors unless `retry: false` or `OMEGA_MODEL_RETRY=off`, and bounded `snapshot.json` compaction in durable society persistence with lossless ledger hydration and upgrade-safe retention of legacy terminal work.
