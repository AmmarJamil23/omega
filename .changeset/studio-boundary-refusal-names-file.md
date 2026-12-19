---
"@omega/studio": patch
---

`omega dev` now names the module it refuses to load. The refusal used to say only that "the module file is outside the admitted project root and the installed Omega runtime directory", without saying which file. It now names the refused file and the directories Studio admits (before the project loads, that is only the installed Omega runtime directory). What Studio admits is unchanged.
