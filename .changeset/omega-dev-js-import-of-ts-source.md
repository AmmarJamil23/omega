---
"@omega/studio": patch
---

Fixed: when a TypeScript project imports `./tools.js` (tsc's NodeNext style) and only `tools.ts` exists, `omega dev` no longer tells you the file "does not exist, fix the import path". It now names the TypeScript source, explains that Node's type stripping (which `omega dev` runs TypeScript with) does not map a `.js` import to the `.ts` file, and says which import to write (`./tools.ts`, with `allowImportingTsExtensions` and `noEmit` or `rewriteRelativeImportExtensions` in tsconfig.json).
