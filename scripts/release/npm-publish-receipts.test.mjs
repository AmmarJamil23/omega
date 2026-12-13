import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadPackagePublication } from "../docs/generate-package-reference.mjs";
import { publishedNpmName } from "./coordinates.mjs";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
// Newly added to ship.libraries for the next release; receipts are recorded after npm publication.
const PENDING_FIRST_PUBLISH = new Set(["@future-agi/omega-langchain-adapter"]);

test("release/npm-publish-receipts.json records full provenance for every published @future-agi/omega* package", () => {
  const { distribution, receipts } = loadPackagePublication(REPO);
  const expectedPackages = [distribution.ship.cli, ...distribution.ship.libraries].map((ws) =>
    publishedNpmName(distribution, ws)
  );
  assert.equal(expectedPackages.length, 26);

  const byPkg = new Map(receipts.map((r) => [r.package, r]));
  let verifiedCount = 0;
  for (const pkg of expectedPackages) {
    const receipt = byPkg.get(pkg);
    if (!receipt && PENDING_FIRST_PUBLISH.has(pkg)) continue;
    assert.ok(receipt, `Missing receipt for shipped package ${pkg}`);
    assert.match(receipt.version, /^\d+\.\d+\.\d+$/, `${pkg}: exact semver version required`);
    assert.match(receipt.gitHead, /^[0-9a-f]{40}$/, `${pkg}: 40-char gitHead required`);
    assert.match(receipt.integrity, /^sha512-/, `${pkg}: sha512 integrity required`);
    assert.match(receipt.shasum, /^[0-9a-f]{40}$/, `${pkg}: 40-char shasum required`);
    assert.equal(receipt.registry, "https://registry.npmjs.org/");
    assert.ok(receipt.attestation !== undefined && receipt.attestation !== null, `${pkg}: attestation record required`);
    verifiedCount += 1;
  }

  // Verify raw file is well-formed and versioned
  const raw = JSON.parse(readFileSync(path.join(REPO, "release/npm-publish-receipts.json"), "utf8"));
  assert.equal(raw.version, 1);
  assert.equal(raw.receipts.length, verifiedCount);
  assert.ok(verifiedCount >= 25);
});
