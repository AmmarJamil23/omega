---
"@omega/cli": patch
---

Fixed: in Studio, a rerun or replay of a LangGraph (bridge) entry now honours a saved "pause before" breakpoint on its first node. The new run stops before that node with a breakpoint pause and makes no bridge call, and Continue replays from there. Before, it ran straight through that node. A fork with a state edit still runs straight through, as before.
