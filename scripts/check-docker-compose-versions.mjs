#!/usr/bin/env node
/**
 * Release guard: verify docker-compose.yml uses one aligned OMEGA_VERSION default matching
 * package.json across every GHCR service, never pairs a GHCR release tag with a local `build:`
 * section (which would overwrite pulled release tags), and delegates local builds to
 * docker-compose.build.yml tagged `:dev`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const RELEASE_DOCKERFILES = [
  "Dockerfile",
  "docker/agent-server.Dockerfile",
  "docker/studio.Dockerfile",
  "docker/sandbox.Dockerfile",
  "docker/computer-use/Dockerfile"
];

export function checkDockerComposeVersions({ version, composeText, buildOverrideText, envExampleText, dockerfiles }) {
  const errors = [];
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    errors.push(`Invalid package.json version: ${version}`);
    return errors;
  }

  // Parse service blocks in docker-compose.yml
  const lines = composeText.split(/\r?\n/u);
  let currentService = null;
  const services = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const svcMatch = line.match(/^  ([a-z0-9-]+):\s*$/);
    if (svcMatch) {
      currentService = svcMatch[1];
      services.set(currentService, { image: null, imageLine: i + 1, hasBuild: false });
      continue;
    }
    if (/^[a-z0-9-]+:/.test(line)) {
      currentService = null;
      continue;
    }
    if (!currentService) continue;
    const rec = services.get(currentService);
    const imgMatch = line.match(/^    image:\s*(.+?)\s*$/);
    if (imgMatch) {
      rec.image = imgMatch[1].replace(/^["']|["']$/g, "");
      rec.imageLine = i + 1;
    }
    if (/^    build:/.test(line)) rec.hasBuild = true;
  }

  let ghcrCount = 0;
  const expectedTag = `\${OMEGA_VERSION:-${version}}`;
  for (const [name, rec] of services) {
    if (!rec.image || !rec.image.includes("ghcr.io/future-agi/omega-")) continue;
    ghcrCount += 1;
    if (!rec.image.includes(expectedTag)) {
      errors.push(`docker-compose.yml:${rec.imageLine} (${name}) image "${rec.image}" must default to ${expectedTag}`);
    }
    if (rec.hasBuild) {
      errors.push(`docker-compose.yml (${name}) must not declare build: alongside GHCR release image "${rec.image}"; put local builds in docker-compose.build.yml tagged :dev`);
    }
  }
  if (ghcrCount < 5) {
    errors.push(`Expected at least 5 ghcr.io/future-agi/omega-* services in docker-compose.yml, found ${ghcrCount}`);
  }

  if (buildOverrideText !== undefined) {
    for (const line of buildOverrideText.split(/\r?\n/u)) {
      const m = line.match(/^\s+image:\s*(.+?)\s*$/);
      if (m && m[1].includes("ghcr.io/future-agi/omega-")) {
        errors.push(`docker-compose.build.yml must tag local builds :dev rather than GHCR release tag "${m[1]}"`);
      }
    }
    for (const svc of ["omega-server", "omega-studio", "omega-cli", "omega-sandbox", "omega-computer-use"]) {
      if (!new RegExp(`^  ${svc}:`, "m").test(buildOverrideText)) {
        errors.push(`docker-compose.build.yml is missing local build override for ${svc}`);
      }
    }
  }

  const envSandboxLine = envExampleText.split(/\r?\n/u).find((line) => /^\s*OMEGA_SANDBOX_IMAGE=/.test(line));
  const expectedEnvSandbox = `OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:${version}`;
  if (!envSandboxLine) {
    errors.push(`.env.example is missing ${expectedEnvSandbox}`);
  } else if (envSandboxLine.trim() !== expectedEnvSandbox) {
    errors.push(`.env.example has "${envSandboxLine.trim()}", expected "${expectedEnvSandbox}"`);
  }

  for (const [relPath, content] of Object.entries(dockerfiles)) {
    const match = content.match(/^ARG\s+OMEGA_VERSION=(.+)$/m);
    if (!match) errors.push(`${relPath} is missing ARG OMEGA_VERSION=${version}`);
    else if (match[1].trim() !== version) errors.push(`${relPath} declares ARG OMEGA_VERSION=${match[1].trim()}, expected ${version}`);
  }

  return errors;
}

export function checkRepoDockerComposeVersions(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const composeText = readFileSync(join(root, "docker-compose.yml"), "utf8");
  const buildOverrideText = readFileSync(join(root, "docker-compose.build.yml"), "utf8");
  const envTemplatePath = join(root, ["", "env", "example"].join("."));
  const envExampleText = readFileSync(envTemplatePath, "utf8");
  const dockerfiles = Object.fromEntries(RELEASE_DOCKERFILES.map((rel) => [rel, readFileSync(join(root, rel), "utf8")]));
  return checkDockerComposeVersions({ version: pkg.version, composeText, buildOverrideText, envExampleText, dockerfiles });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = checkRepoDockerComposeVersions();
  if (errors.length > 0) {
    for (const err of errors) console.error(`ERROR: ${err}`);
    process.exit(1);
  }
  console.log("docker-compose image versions and build override separation verified");
}
