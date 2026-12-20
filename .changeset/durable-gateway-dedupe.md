---
"@omega/gateway": minor
---

Added: `createFsGatewayDedupeStore` provides an atomic, bounded inbound-message claim ledger that survives local gateway restarts. The local `omega gateway` command uses it to prevent Telegram redeliveries from rerunning an already claimed turn.
