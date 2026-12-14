# Omega Python client (`omega-client`)

A zero-dependency Python 3.10+ client for an Omega deployment (`omega serve` / `omega dev`), synchronous by default with an asyncio API in `omega_client.aio`. Uses only the Python standard library at runtime.

## 5-Line Quickstart

Install `omega-client` from PyPI (or from source in `sdks/python/omega_client`). On minimal Debian/Ubuntu images where `venv` or `pip` is not preinstalled, install `python3-venv` (or the package matching your interpreter, such as `python3.12-venv`) before creating a virtual environment:

```bash
# Minimal Debian/Ubuntu prerequisite (if `python3 -m venv` is unavailable):
# sudo apt-get update && sudo apt-get install -y python3-venv
python3 -m venv .venv && . .venv/bin/activate

python3 -m pip install omega-client
# Or install directly from a source checkout:
# python3 -m pip install ./sdks/python/omega_client
```

```python
from omega_client import connect

client = connect("http://127.0.0.1:4100", "YOUR_BEARER_TOKEN", timeout=45)
# Run the bundled Docker `support-desk` sample's `support` entry, which expects {"message": "..."}.
# For an `omega init` project, use entry_id = "agent" and user_input = "Hello" instead.
entry_id, user_input = "support", {"message": "Where is my order A-1001?"}
thread = client.threads.create({"entryId": entry_id})
run = client.runs.wait({"input": user_input}, thread_id=thread["id"])
print(run["status"], run["output"])
```

For your own `omega serve` project, also use the URL `omega serve` prints and the token in its `--token-file`. Pick the entry by its id: `client.entries()["entries"]` lists them, and their order is not the order to run them in (an `omega init` project lists its `workflow` entry first). A finished run has `status` `succeeded` and the reply in `output`. A run that stops for a person, such as an approval in the `workflow` entry of an `omega init` project, has `status` `waiting`. Decide each pending interrupt with `interrupts.resolve`, then wait for the run again:

```python
while run["status"] == "waiting":
    for pause in client.interrupts.list(run_id=run["id"], status="pending")["interrupts"]:
        print("waiting on", pause["kind"], pause["label"], pause["decisions"])
        client.interrupts.resolve(pause["id"], {"decision": "approve"})  # or "reject"; a question takes {"decision": "answer", "answer": ...}
    run = client.runs.join(run["id"])
print(run["status"], run["output"])
```

> `omega-client` is published on PyPI (`pip install omega-client`) and also installs cleanly from a source checkout via `python3 -m pip install ./sdks/python/omega_client` (or `python3 -m pip install .` inside this directory).

## LangGraph-style client constructors

```python
from omega_client import get_client, get_sync_client

client = get_sync_client(url="http://127.0.0.1:4100", api_key="YOUR_BEARER_TOKEN")
async_client = get_client(url="http://127.0.0.1:4100", api_key="YOUR_BEARER_TOKEN", headers={"x-tenant": "acme"}, timeout=45)
# In an async function: entries = await async_client.entries()
```

Both factories require keyword-only `url` and `api_key` strings and send no request on construction. `get_sync_client` mirrors `connect(...)` and `get_client` mirrors `omega_client.aio.async_connect(...)`.

## Operations

Every resource on `Client` (and its `omega_client.aio` asyncio mirror) appears once below:

- **Top-level client**: `info`, `entries`, `schemas`, `graph`, `request`, `close`.
- **`assistants`**: `activate`, `count`, `create`, `create_version`, `delete`, `diff`, `get`, `get_graph`, `get_schemas`, `get_subgraphs`, `get_versions`, `list`, `search`, `set_default`, `set_latest`, `update`.
- **`crons`**: `count`, `create`, `create_for_thread`, `delete`, `get`, `list`, `pause`, `resume`, `run`, `search`, `update`.
- **`datasets`**: `add_row`, `add_rows`, `delete`, `delete_row`, `get`, `list`, `update_row` ([bulk upload guide](https://docs.futureagi.com/docs/omega/how-to/deploy/add-dataset-rows-in-bulk)).
- **`evaluators`**: `create`, `delete`, `get`, `get_version`, `list`.
- **`experiments`**: `compare`, `get`, `list`, `start`, `wait`.
- **`fleet`**: `approvals`, `approve`, `close`, `create`, `delete`, `deploy`, `fork`, `get`, `get_run`, `invoke`, `list`, `logs`, `pause`, `reject`, `resume`, `rewind`, `runs`, `stream`.
- **`http`**: `delete`, `get`, `patch`, `post`, `put`.
- **`interrupts`**: `get`, `list`, `resolve`, `resolve_many` (use `interrupts.resolve` or `interrupts.resolve_many` to answer a `waiting` approval run).
- **`memory`**: `dream`, `dream_history`, `dreamHistory`, `rollback_dream`, `rollbackDream`, `schedule_dream`, `scheduleDream`.
- **`prompts`**: `create`, `get`, `list`, `pull`, `push`, `tag`, `tags`, `untag`, `versions`.
- **`receipts`**: `list`, `verify`.
- **`runs`**: `cancel`, `cancel_many`, `checkpoint`, `checkpoints`, `continue_run`, `create`, `create_batch`, `create_memory`, `delete`, `delete_memory`, `drift`, `evaluate`, `evaluations`, `fork`, `get`, `get_breakpoints`, `get_memory`, `iterate`, `join`, `join_stream`, `list`, `preview_fork`, `rerun`, `resume`, `set_breakpoints`, `state`, `stream`, `test_row`, `wait`.
- **`store`**: `delete_item`, `get_item`, `list_namespaces`, `put_item`, `search_items`.
- **`threads`**: `copy`, `count`, `create`, `delete`, `get`, `get_history`, `get_state`, `history`, `list`, `prune`, `search`, `state`, `stream`, `update`, `update_state` (plus `threads.chat`: `get`, `send`, `edit`, `retry`).
- **`traces`**: `get`.

## Security, streaming, errors, and docs

- **Security invariants**: `connect` sends no request until called, transmits the token only as an `Authorization: Bearer` header, rejects URLs with credentials/query/fragment, disables redirects and cookies, and masks the token in all exceptions.
- **Streaming**: `client.runs.stream(...)`, `client.runs.join_stream(...)`, and `client.threads.stream(...)` return a context-managed `EventStream` yielding parsed SSE events (`event`, `data`, `id`, `retry`).
- **Errors**: All server and transport failures raise `RemoteAgentError` (with HTTP status subclasses such as `AuthenticationError`, `NotFoundError`, `ConflictError`, `RateLimitError`, `InternalServerError`).
- **Docs & full contracts**:
  - [Connect from Python guide](https://docs.futureagi.com/docs/omega/deploy/connect-from-python)
  - [Omega documentation](https://docs.futureagi.com/docs/omega/overview)
  - [Full Python client contracts & examples](./CONTRACTS.md)
