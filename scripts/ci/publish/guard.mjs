#!/usr/bin/env node
// The first job of publish.yml: refuse every run that is not the owner's release dispatch.
//
//   node scripts/ci/publish/guard.mjs --version <x.y.z> --registries npm
//
// Reads GitHub's own run variables (GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY) and
// REPOSITORY_PRIVATE (github.event.repository.private, passed through env:). A run passes only when it
// was dispatched by hand, on the tag v<version>, whose commit is the commit being built, in the
// canonical public repository the policy names, and when the release notes of this checkout (the
// release dry-run's, scripts/version-policy/release-plan.mjs) hold no relative link. Writes `npm=`
// to GITHUB_OUTPUT. Exit 0 pass; 1 refused (each reason is printed); 2 usage, an unreadable
// policy, or notes that cannot be planned.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planRelease } from "../../version-policy/release-plan.mjs";
import { loadPublishPolicy, parseFlags } from "./lib.mjs";

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const REGISTRIES = { npm: { npm: true } };

/**
 * Every reason this run may not publish; empty means it may. Pure: `env` is the process environment,
 * `tagCommit(tag)` resolves a tag to its commit (null when absent), `notesLinks` the relative link
 * targets the release notes keep (the plan's `notesRelativeLinks`): a relative link in published notes
 * resolves nowhere, so a release whose notes hold one does not publish.
 */
/**
 * Required CI check problems for the commit being released. When `checkRuns` is supplied (an array of
 * GitHub check-run objects `{ name, status, conclusion }`), every required check listed in
 * `policy.requiredChecks` (.github/workflow-policy.json, the same file as `publish`) must have
 * completed with `conclusion === "success"`, and no check run may have failed. `null` (the checks
 * could not be read: no token) and an empty list refuse too. Never allows releasing from a red or
 * unverified commit. `undefined` skips the check (callers that do not decide on CI).
 */
export function commitCheckProblems(checkRuns, policy) {
  if (checkRuns === undefined) return [];
  if (checkRuns === null) return ["commit CI checks could not be read: GH_TOKEN (or GITHUB_TOKEN), GITHUB_REPOSITORY and GITHUB_SHA must all be set"];
  if (!Array.isArray(checkRuns)) return ["commit CI checks could not be read from GitHub"];
  if (checkRuns.length === 0) return ["no CI check runs were found on this commit, so its CI cannot be shown green"];
  const reasons = [];
  const failing = checkRuns.filter((run) =>
    run && run.status === "completed" && run.conclusion !== "success" && run.conclusion !== "skipped" && run.conclusion !== "neutral"
  );
  if (failing.length > 0) {
    const names = failing.map((run) => `${run.name} (${run.conclusion})`).slice(0, 5).join(", ");
    reasons.push(`commit CI is red: ${failing.length} failing check run${failing.length === 1 ? "" : "s"} (${names})`);
  }
  const requiredNames = Object.entries(policy?.requiredChecks ?? {})
    .filter(([key]) => !key.startsWith("$"))
    .flatMap(([, jobs]) => (Array.isArray(jobs) ? jobs : []));
  if (requiredNames.length > 0) {
    const succeeded = new Set(
      checkRuns
        .filter((run) => run && run.status === "completed" && run.conclusion === "success" && typeof run.name === "string")
        .map((run) => run.name.toLowerCase())
    );
    const missing = requiredNames.filter((job) => {
      const lower = job.toLowerCase();
      for (const name of succeeded) {
        if (
          name === lower
          || name.startsWith(`${lower} (`)
          || name.startsWith(`${lower}(`)
          || name.startsWith(`${lower} / `)
          || name.endsWith(` / ${lower}`)
        ) return false;
      }
      return true;
    });
    if (missing.length > 0) {
      reasons.push(`required CI checks have not succeeded on this commit: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}`);
    }
  }
  return reasons;
}

/**
 * Checks that README.md (when present and carrying Live GA / container tag lines) matches `version`,
 * preventing a release tag from shipping stale version lines in the public README.
 */
export function readmeVersionProblems(readmeText, version) {
  if (typeof readmeText !== "string" || !SEMVER.test(version ?? "")) return [];
  const reasons = [];
  const gaMatch = /\*\*Live GA `v([^`]+)` channels:\*\*/.exec(readmeText);
  if (gaMatch && gaMatch[1] !== version) {
    reasons.push(`README.md advertises Live GA v${gaMatch[1]}, but this release is v${version}; update README.md before tagging`);
  }
  const dockerMatch = /ghcr\.io\/future-agi\/omega-server:([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/.exec(readmeText);
  if (dockerMatch && dockerMatch[1] !== version) {
    reasons.push(`README.md pulls ghcr.io/future-agi/omega-server:${dockerMatch[1]}, but this release is ${version}; update README.md before tagging`);
  }
  return reasons;
}

export function refusals({ version, registries, env, policy, tagCommit, notesLinks = [], checkRuns, readmeText }) {
  const reasons = [];
  if (!SEMVER.test(version ?? "")) reasons.push(`version ${JSON.stringify(version)} is not x.y.z`);
  if (!Object.hasOwn(REGISTRIES, registries)) reasons.push(`registries must be one of ${Object.keys(REGISTRIES).join(", ")}`);
  if (env.GITHUB_EVENT_NAME !== "workflow_dispatch") reasons.push(`the run was started by ${env.GITHUB_EVENT_NAME || "nothing"}, not dispatched by hand`);
  const tag = `v${version}`;
  if (env.GITHUB_REF !== `refs/tags/${tag}`) reasons.push(`the run is on ${env.GITHUB_REF || "no ref"}; dispatch it on the tag ${tag}`);
  const commit = SEMVER.test(version ?? "") ? tagCommit(tag) : null;
  if (!commit) reasons.push(`the tag ${tag} does not exist here`);
  else if (commit !== env.GITHUB_SHA) reasons.push(`the tag ${tag} names ${commit}, not the commit being built (${env.GITHUB_SHA})`);
  if (!policy.publish.repository) reasons.push("the policy names no canonical public repository yet (.github/workflow-policy.json publish.repository)");
  else if (env.GITHUB_REPOSITORY !== policy.publish.repository) reasons.push(`this is ${env.GITHUB_REPOSITORY}, not ${policy.publish.repository}`);
  if (env.REPOSITORY_PRIVATE !== "false") reasons.push("the repository is not public: npm provenance names a public source");
  const links = notesLinks.length;
  if (links > 0) reasons.push(`the release notes hold ${links} relative link${links === 1 ? "" : "s"} (${notesLinks.slice(0, 3).join(", ")}${links > 3 ? ` and ${links - 3} more` : ""}), which resolve only inside this repository; the release dry-run points them at the tag ${tag} once publish.repository is set, and its notes-links warning names any it cannot (scripts/version-policy/release-plan.mjs)`);
  reasons.push(...readmeVersionProblems(readmeText, version));
  reasons.push(...commitCheckProblems(checkRuns, policy));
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

/**
 * Every check run GitHub records for `env.GITHUB_SHA` (latest per check), across all pages. `null`
 * when there is no token or no repository/commit to ask about, which the guard refuses (the CI state
 * is unknown).
 */
export async function fetchCommitCheckRuns(env, fetchImpl = fetch) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token || !env.GITHUB_REPOSITORY || !env.GITHUB_SHA) return null;
  const apiBase = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const allRuns = [];
  for (let page = 1; page <= 20; page += 1) {
    const url = `${apiBase}/repos/${env.GITHUB_REPOSITORY}/commits/${env.GITHUB_SHA}/check-runs?per_page=100&filter=latest&page=${page}`;
    const response = await fetchImpl(url, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "omega-publish-guard",
        "x-github-api-version": "2022-11-28"
      }
    });
    if (!response.ok) {
      throw new Error(`GitHub check-runs API returned HTTP ${response.status} for ${env.GITHUB_SHA.slice(0, 12)}`);
    }
    const body = await response.json();
    const batch = Array.isArray(body?.check_runs) ? body.check_runs : [];
    allRuns.push(...batch);
    if (batch.length < 100 || (typeof body?.total_count === "number" && allRuns.length >= body.total_count)) {
      break;
    }
  }
  return allRuns;
}

async function main() {
  let flags;
  let policy;
  let notesLinks;
  let checkRuns;
  try {
    flags = parseFlags(process.argv.slice(2), ["version", "registries"]);
    policy = loadPublishPolicy();
    notesLinks = notesLinksAt(process.cwd(), flags.version);
    checkRuns = await fetchCommitCheckRuns(process.env);
  } catch (error) {
    console.error(`publish guard: ${error.message}`);
    process.exit(2);
  }
  const readmePath = resolve(process.cwd(), "README.md");
  const readmeText = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : undefined;
  const reasons = refusals({ version: flags.version, registries: flags.registries, env: process.env, policy, tagCommit: tagCommitIn(process.cwd()), notesLinks, checkRuns, readmeText });
  if (reasons.length > 0) {
    for (const reason of reasons) console.error(`publish guard: refused: ${reason}`);
    process.exit(1);
  }
  const chosen = REGISTRIES[flags.registries];
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `npm=${chosen.npm}\n`);
  console.log(`publish guard: v${flags.version} on ${process.env.GITHUB_SHA} in ${process.env.GITHUB_REPOSITORY} may go to ${flags.registries}, once the owner approves each environment`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`publish guard: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  });
}
