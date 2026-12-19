---
"@omega/cli": patch
---

Fixed: in Studio, a rerun, replay or fork of a LangGraph (bridge) entry now honours a saved "pause before" breakpoint on the fork's first node. The new branch stops before that node with a breakpoint pause and makes no bridge call. Before, the branch ran straight through that node.
