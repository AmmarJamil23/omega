---
"@omega/memory": minor
---

Added: `PsqlBridgeOptions.maxConnections` (default `8`, or `OMEGA_PGVECTOR_MAX_CONNECTIONS`) caps concurrent `psql` subprocesses per `PgVectorMemoryStore`, queuing excess statements in FIFO order. `OMEGA_PGVECTOR_BRIDGE=tcp` opts TCP connection URLs into a built-in bounded TCP connection pool; it does not read libpq settings (`.pgpass`, `sslrootcert`, `PGSSLMODE`), so the `psql` bridge stays the default.
