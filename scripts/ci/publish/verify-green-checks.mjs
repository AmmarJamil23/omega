#!/usr/bin/env node
// Refuse a release from a commit whose required CI is not green (OME-2622: v1.0.1 was published
// from 690e66b2 while Omega OSS CI, Version policy and Repository hygiene were failing on it).
//
//   GH_TOKEN=<the job token> node scripts/ci/publish/verify-green-checks.mjs --sha <commit> [--wait-minutes N]
//
// Reads GET /repos/{repo}/actions/runs?head_sha=<commit> with the job's token (actions: read) and
// takes, for every workflow in REQUIRED_WORKFLOWS, its newest run on that commit (this repository's
// own runs only; a pull request's run does not count). Each must have
// completed with conclusion `success` (a re-run that went green counts; a cancelled, skipped or
// failed one does not). A required workflow with no run on the commit refuses too. While a required
// run is missing, queued or in progress, `--wait-minutes` keeps polling (a tag pushed with its commit
// starts the release and CI together); with no wait, or once the wait is over, it refuses.
// Any HTTP failure, missing token or unexpected shape refuses. Exit 0 green; 1 refused; 2 usage.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFlags } from "./lib.mjs";

/** The workflows (by `name:`) that must be green on a release commit. Each runs on every push to main. */
export const REQUIRED_WORKFLOWS = Object.freeze(["Omega OSS CI", "Version policy", "Repository hygiene"]);
const PULL_REQUEST_EVENTS = new Set(["pull_request", "pull_request_target"]);

/**
 * Judge the commit's workflow runs. Pure. Returns `{ state, problems }`: `green` when every required
 * workflow's newest run succeeded, `red` when one concluded otherwise, else `pending` (a run missing or
 * not finished yet).
 */
export function judgeRuns(runs, required = REQUIRED_WORKFLOWS, repository = undefined) {
  if (!Array.isArray(runs)) return { state: "red", problems: ["GitHub returned no workflow run list for the commit"] };
  const problems = [];
  let red = false;
  // Only this repository's own runs count: a pull request (from a fork, say) can run a workflow of the
  // same name on the same commit with its own definition, so its result proves nothing about main.
  const own = runs.filter((run) => !PULL_REQUEST_EVENTS.has(run?.event) && (repository === undefined || run?.head_repository?.full_name === repository));
  for (const name of required) {
    const newest = own
      .filter((run) => run?.name === name)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || (b.id ?? 0) - (a.id ?? 0))[0];
    if (!newest) {
      // Not red yet: a run is queued a few seconds after the push that the release started with.
      problems.push(`${name} has no run on this commit`);
    } else if (newest.status !== "completed") {
      problems.push(`${name} run ${newest.id} is ${newest.status ?? "not completed"}`);
    } else if (newest.conclusion !== "success") {
      red = true;
      problems.push(`${name} run ${newest.id} concluded ${newest.conclusion ?? "without a conclusion"} (${newest.html_url ?? "no url"})`);
    }
  }
  return { state: problems.length === 0 ? "green" : red ? "red" : "pending", problems };
}

/** Every workflow run on `sha` (all pages); throws on any HTTP failure. `fetchImpl` is injectable for tests. */
export async function listRuns({ sha, env, fetchImpl = fetch }) {
  const api = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
  const runs = [];
  for (let page = 1; page <= 10; page += 1) {
    const path = `/repos/${env.GITHUB_REPOSITORY}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100&page=${page}`;
    const response = await fetchImpl(`${api}${path}`, { headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } });
    if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
    const body = await response.json();
    if (!Array.isArray(body?.workflow_runs)) throw new Error(`GET ${path} returned no workflow_runs`);
    runs.push(...body.workflow_runs);
    if (body.workflow_runs.length < 100) break;
  }
  return runs;
}

/** Poll until the required workflows are green, red, or the wait is over. */
export async function verifyGreenChecks({ sha, env, waitMinutes = 0, fetchImpl = fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), pollMs = 60_000, now = () => Date.now(), log = () => {} }) {
  const missing = [["GH_TOKEN", env.GH_TOKEN], ["GITHUB_REPOSITORY", env.GITHUB_REPOSITORY]].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) return { ok: false, problems: [`${missing.join(", ")} is not set, so the commit's CI cannot be read from GitHub`] };
  if (!/^[0-9a-f]{40}$/i.test(String(sha ?? ""))) return { ok: false, problems: [`--sha ${sha} is not a full 40-character commit id`] };
  const deadline = now() + Math.max(0, waitMinutes) * 60_000;
  for (;;) {
    let verdict;
    try {
      verdict = judgeRuns(await listRuns({ sha, env, fetchImpl }), REQUIRED_WORKFLOWS, env.GITHUB_REPOSITORY);
    } catch (error) {
      return { ok: false, problems: [`could not read the commit's CI from GitHub: ${error.message}`] };
    }
    if (verdict.state === "green") return { ok: true, problems: [] };
    if (verdict.state === "red" || now() + pollMs > deadline) {
      const tail = verdict.state === "pending" ? ["required CI had not finished; re-run this job once it is green"] : [];
      return { ok: false, problems: [...verdict.problems, ...tail] };
    }
    log(`waiting for required CI on ${sha}: ${verdict.problems.join("; ")}`);
    await sleep(pollMs);
  }
}

async function main() {
  let flags;
  try {
    flags = parseFlags(process.argv.slice(2), ["sha"], ["wait-minutes"]);
  } catch (error) {
    console.error(`verify-green-checks: ${error.message}`);
    process.exit(2);
  }
  const waitMinutes = flags["wait-minutes"] === undefined ? 0 : Number(flags["wait-minutes"]);
  if (!Number.isFinite(waitMinutes) || waitMinutes < 0) {
    console.error(`verify-green-checks: --wait-minutes ${flags["wait-minutes"]} is not a number of minutes`);
    process.exit(2);
  }
  const result = await verifyGreenChecks({ sha: flags.sha, env: process.env, waitMinutes, log: (line) => console.log(`verify-green-checks: ${line}`) });
  if (!result.ok) {
    for (const problem of result.problems) console.error(`verify-green-checks: refused: ${problem}`);
    process.exit(1);
  }
  console.log(`verify-green-checks: ${REQUIRED_WORKFLOWS.join(", ")} are green on ${flags.sha}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
