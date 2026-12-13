import assert from "node:assert/strict";
import test from "node:test";
import { checkDockerComposeVersions, checkRepoDockerComposeVersions } from "./check-docker-compose-versions.mjs";

test("repository docker-compose.yml, docker-compose.build.yml, .env.example, and release Dockerfiles stay aligned with package.json", () => {
  const errors = checkRepoDockerComposeVersions();
  assert.deepEqual(errors, [], errors.join("\n"));
});

test("rejects stale image tags and build: sections on GHCR release-tagged services", () => {
  const composeText = [
    "services:",
    "  omega-server:",
    "    build: .",
    "    image: ghcr.io/future-agi/omega-server:${OMEGA_VERSION:-1.0.1}",
    "  omega-studio:",
    "    image: ghcr.io/future-agi/omega-studio:${OMEGA_VERSION:-1.0.1}",
    "  omega-cli:",
    "    image: ghcr.io/future-agi/omega-cli:${OMEGA_VERSION:-1.0.0}",
    "  omega-sandbox:",
    "    image: ${OMEGA_SANDBOX_IMAGE:-ghcr.io/future-agi/omega-sandbox:1.0.0}",
    "  omega-computer-use:",
    "    image: ghcr.io/future-agi/omega-computer:${OMEGA_VERSION:-1.0.1}"
  ].join("\n");
  const errors = checkDockerComposeVersions({
    version: "1.0.1",
    composeText,
    envExampleText: "OMEGA_SANDBOX_IMAGE=ghcr.io/future-agi/omega-sandbox:1.0.0\n",
    dockerfiles: { Dockerfile: "ARG OMEGA_VERSION=1.0.0\n" }
  });
  assert.equal(errors.length, 5, errors.join("\n"));
  assert.match(errors[0], /must not declare build:/);
  assert.match(errors[1], /omega-cli/);
  assert.match(errors[2], /omega-sandbox/);
  assert.match(errors[3], /\.env\.example/);
  assert.match(errors[4], /Dockerfile/);
});
