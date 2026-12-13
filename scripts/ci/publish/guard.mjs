#!/usr/bin/env node
// The first job of publish.yml: refuse every run that is not either the owner's release dispatch
// on a v<version> tag or a push to the canonical public repository's release branch (main).
//
//   node scripts/ci/publish/guard.mjs --version <x.y.z> --registries npm
//
// Reads GitHub's own run variables (GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY) and
// REPOSITORY_PRIVATE (github.event.repository.private, passed through env:).
// - On workflow_dispatch: passes only on tag v<version> whose commit is GITHUB_SHA.
// - On push to refs/heads/<releaseBranch>: skips cleanly (should_release=false) if HEAD already has
//   a v* tag or commit message contains [skip release]; otherwise computes the next patch semver
//   from the latest stable vX.Y.Z tag and enables npm, ghcr, pypi-client, and github-release.
// Writes outputs to GITHUB_OUTPUT. Exit 0 pass (or clean skip); 1 refused; 2 usage/unreadable policy.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planRelease } from "../../version-policy/release-plan.mjs";
import { loadPublishPolicy, parseFlags } from "./lib.mjs";

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REGISTRIES = { npm: { npm: true } };

/** Compute the next patch semver string (e.g. "1.0.2") from a list of git tags, or null if none exist. */
export function nextPatchVersion(tags) {
  let best = null;
  for (const tag of tags ?? []) {
    const match = STABLE_TAG.exec(String(tag).trim());
    if (!match) continue;
    const tuple = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (!best || tuple[0] > best[0] || (tuple[0] === best[0] && (tuple[1] > best[1] || (tuple[1] === best[1] && tuple[2] > best[2])))) {
      best = tuple;
    }
  }
  return best ? `${best[0]}.${best[1]}.${best[2] + 1}` : null;
}

/** Whether a push-to-main run should skip releasing cleanly without failing the workflow. */
export function shouldSkipPushRelease({ headTags = [], commitMessage = "" } = {}) {
  const versionTags = headTags.map((t) => String(t).trim()).filter((t) => /^v\d/.test(t));
  if (versionTags.length > 0) {
    return { skip: true, reason: `HEAD already has release tag ${versionTags[0]}` };
  }
  if (/\[skip release\]/i.test(commitMessage)) {
    return { skip: true, reason: "commit message contains [skip release]" };
  }
  return { skip: false, reason: null };
}

/**
 * Every reason this run may not publish; empty means it may. Pure: `env` is the process environment,
 * `tagCommit(tag)` resolves a tag to its commit (null when absent), `notesLinks` the relative link
 * targets the release notes keep (the plan's `notesRelativeLinks`): a relative link in published notes
 * resolves nowhere, so a release whose notes hold one does not publish.
 */
export function refusals({ version, registries, env, policy, tagCommit, notesLinks = [] }) {
  const reasons = [];
  if (!SEMVER.test(version ?? "")) reasons.push(`version ${JSON.stringify(version)} is not x.y.z`);
  if (!Object.hasOwn(REGISTRIES, registries)) reasons.push(`registries must be one of ${Object.keys(REGISTRIES).join(", ")}`);
  const event = env.GITHUB_EVENT_NAME;
  const tag = `v${version}`;
  const releaseBranch = policy.publish.releaseBranch;
  if (event === "workflow_dispatch") {
    if (env.GITHUB_REF !== `refs/tags/${tag}`) reasons.push(`the run is on ${env.GITHUB_REF || "no ref"}; dispatch it on the tag ${tag}`);
    const commit = SEMVER.test(version ?? "") ? tagCommit(tag) : null;
    if (!commit) reasons.push(`the tag ${tag} does not exist here`);
    else if (commit !== env.GITHUB_SHA) reasons.push(`the tag ${tag} names ${commit}, not the commit being built (${env.GITHUB_SHA})`);
  } else if (event === "push") {
    if (!releaseBranch) {
      reasons.push("the policy names no release branch for push releases (.github/workflow-policy.json publish.releaseBranch)");
    } else if (env.GITHUB_REF !== `refs/heads/${releaseBranch}`) {
      reasons.push(`the run is on ${env.GITHUB_REF || "no ref"}; push releases run only on refs/heads/${releaseBranch}`);
    }
    const existing = SEMVER.test(version ?? "") && tagCommit ? tagCommit(tag) : null;
    if (existing) reasons.push(`the tag ${tag} already exists on ${existing}`);
  } else {
    reasons.push(`the run was started by ${event || "nothing"}, not workflow_dispatch or push to ${releaseBranch ?? "main"}`);
  }
  if (!policy.publish.repository) reasons.push("the policy names no canonical public repository yet (.github/workflow-policy.json publish.repository)");
  else if (env.GITHUB_REPOSITORY !== policy.publish.repository) reasons.push(`this is ${env.GITHUB_REPOSITORY}, not ${policy.publish.repository}`);
  if (env.REPOSITORY_PRIVATE !== "false") reasons.push("the repository is not public: npm provenance names a public source");
  const links = notesLinks.length;
  if (links > 0) reasons.push(`the release notes hold ${links} relative link${links === 1 ? "" : "s"} (${notesLinks.slice(0, 3).join(", ")}${links > 3 ? ` and ${links - 3} more` : ""}), which resolve only inside this repository; the release dry-run points them at the tag ${tag} once publish.repository is set, and its notes-links warning names any it cannot (scripts/version-policy/release-plan.mjs)`);
  return reasons;
}

/** The relative link targets the release dry-run's notes keep, planned at the checkout `root` with `--version <version>`. */
export function notesLinksAt(root, version) {
  try {
    return planRelease({ root, version }).notesRelativeLinks;
  } catch (error) {
    throw new Error(`the release notes cannot be planned: ${error.message}`);
  }
}

function tagCommitIn(cwd) {
  return (tag) => {
    try {
      return execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`], { cwd, encoding: "utf8" }).trim() || null;
    } catch {
      return null;
    }
  };
}

function gitLines(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

function writeOutputs(entries) {
  if (!process.env.GITHUB_OUTPUT) return;
  const body = Object.entries(entries).map(([k, v]) => `${k}=${v}\n`).join("");
  appendFileSync(process.env.GITHUB_OUTPUT, body);
}

function main() {
  let flags;
  let policy;
  try {
    flags = parseFlags(process.argv.slice(2), [], ["version", "registries"]);
    policy = loadPublishPolicy();
  } catch (error) {
    console.error(`publish guard: ${error.message}`);
    process.exit(2);
  }

  const isPush = process.env.GITHUB_EVENT_NAME === "push";
  let version = flags.version ?? "";
  let registries = flags.registries ?? "";

  if (isPush) {
    const headTags = gitLines(process.cwd(), ["tag", "--points-at", "HEAD", "--list", "v*"]);
    const commitMessage = gitLines(process.cwd(), ["log", "-1", "--format=%B", "HEAD"]).join("\n");
    const skipCheck = shouldSkipPushRelease({ headTags, commitMessage });
    if (skipCheck.skip) {
      writeOutputs({
        should_release: "false",
        version: "",
        npm: "false",
        publish_npm: "false",
        publish_pypi_client: "false",
        publish_ghcr: "false",
        publish_github_release: "false",
        publish_vscode: "false",
        auto_tag: "false",
      });
      console.log(`publish guard: skipped push release (${skipCheck.reason})`);
      return;
    }
    if (!version) {
      const allTags = gitLines(process.cwd(), ["tag", "--list", "v*"]);
      version = nextPatchVersion(allTags) ?? "";
    }
    if (!registries) registries = "npm";
  }

  let notesLinks;
  try {
    notesLinks = notesLinksAt(process.cwd(), version);
  } catch (error) {
    console.error(`publish guard: ${error.message}`);
    process.exit(2);
  }

  const reasons = refusals({ version, registries, env: process.env, policy, tagCommit: tagCommitIn(process.cwd()), notesLinks });
  if (reasons.length > 0) {
    for (const reason of reasons) console.error(`publish guard: refused: ${reason}`);
    process.exit(1);
  }

  const chosen = REGISTRIES[registries];
  writeOutputs({
    should_release: "true",
    version,
    npm: String(chosen.npm),
    publish_npm: isPush ? "true" : String(process.env.INPUT_PUBLISH_NPM === "true"),
    publish_pypi_client: isPush ? "true" : String(process.env.INPUT_PUBLISH_PYPI_CLIENT === "true"),
    publish_ghcr: isPush ? "true" : String(process.env.INPUT_PUBLISH_GHCR === "true"),
    publish_github_release: isPush ? "true" : String(process.env.INPUT_PUBLISH_GITHUB_RELEASE === "true"),
    publish_vscode: isPush ? "false" : String(process.env.INPUT_PUBLISH_VSCODE === "true"),
    auto_tag: isPush ? "true" : "false",
  });
  console.log(`publish guard: v${version} on ${process.env.GITHUB_SHA} in ${process.env.GITHUB_REPOSITORY} may go to ${registries}, once the owner approves each environment`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
