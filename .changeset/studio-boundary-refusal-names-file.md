---
"@omega/studio": patch
---

`omega dev` now names the module it refuses to load from outside the project. The refusal used to say only that "the module file is outside the admitted project root and the installed Omega runtime directory", without saying which file. It now names the refused file and both admitted directories. When the file is a dependency installed in a `node_modules` folder above the project root, the message says so: Studio loads a project's dependencies only from inside the project root. What Studio admits is unchanged.
