---
"@omega/core": patch
"@omega/cli": patch
---

Fixed Windows local shell execution to preserve quoted arguments, terminate descendants through `taskkill`, and keep sandbox denylist checks on `cmd.exe` command lines. POSIX shell tool schemas remain byte-identical, while benchmark commands continue using the target container's POSIX shell. Windows smoke coverage now runs in CI.
