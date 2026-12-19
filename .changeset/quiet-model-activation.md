---
"@omega/cli": patch
---

Fixed: make the implicit offline echo clearly identify itself and show the `/login` path in the TUI, while non-interactive `omega chat` launches fail before sending a prompt instead of returning echo text that scripts could mistake for a model answer.
