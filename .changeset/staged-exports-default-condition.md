---
"@omega/core": patch
---

Fixed: every published `@future-agi/omega-*` library now exports a `default` condition next to `import`, so `npx tsx file.ts` and `node --import tsx file.ts` load Omega in a new `npm init -y` project without `"type": "module"`. The installation page shows the standalone project setup.
