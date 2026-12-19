---
"@omega/cli": patch
---

Fixed: `omega init` writes the bundle's own path in the scaffold's `framework` script (`omega framework check .omega/framework/<id>/omega.framework.json --json`) instead of a `*` glob, which cmd.exe never expands, so `npm run framework` failed on Windows with a raw ENOENT. For a project scaffolded before this, `omega framework check` now expands a `*` or `?` in a path that does not exist, the same way on every OS: one match is checked, and no match or several matches fail with an error that names them instead of a raw ENOENT. New projects no longer use the glob, so a POSIX shell no longer expands the script into several bundles of which only the first was checked; an existing project with several bundles should replace the glob in its script with one bundle's path.
