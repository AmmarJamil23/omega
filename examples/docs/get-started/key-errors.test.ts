// What a new user sees when the key is missing or wrong: one plain line and exit code 1, the full error
// only with --debug; and a clean run of the keyless example. Each case spawns the example as a user runs it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runExample } from "./run-example.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FAKE = fileURLToPath(new URL("./fake-401-preload.ts", import.meta.url));
const ECHO = fileURLToPath(new URL("./fake-401-echo-preload.ts", import.meta.url));
const PLANTED = "sk-ant-PLANTED-7f3a9c1e5b2d4f60";
const OFFLINE = fileURLToPath(new URL("./offline-preload.ts", import.meta.url));
const DOCS = "https://docs.futureagi.com/docs/omega/help/troubleshooting/models-and-keys";
const MISSING = `${DOCS}#no-api-key`;
const REFUSED = `${DOCS}#the-model-provider-refused-the-key-401-or-403`;
const HINT = "Run with --debug for the full error.";
const NET_DOCS = "https://docs.futureagi.com/help/troubleshooting/model-provider-errors.html#typeerror-fetch-failed";
const CHECK = "Check your network or proxy, then run again.";
const MEANING: Record<string, string> = {
  ENOTFOUND: "the name did not resolve (ENOTFOUND), so you look offline or DNS is blocked",
  EAI_AGAIN: "the name did not resolve (EAI_AGAIN), so you look offline or DNS is blocked",
  ECONNREFUSED: "the connection was refused (ECONNREFUSED), so nothing listens there or a firewall refuses it",
  ECONNRESET: "the connection was closed (ECONNRESET), so a proxy, firewall or VPN may be cutting it",
  EHOSTUNREACH: "there is no route to it (EHOSTUNREACH), so you look offline or the network blocks it",
  UND_ERR_SOCKET: "the connection was closed (UND_ERR_SOCKET), so a proxy, firewall or VPN may be cutting it",
  UND_ERR_CONNECT_TIMEOUT: "the connection timed out (UND_ERR_CONNECT_TIMEOUT), so the network is down or slow, or a firewall drops it"
};
/** The sentence for a host and code, as the example prints it with no proxy variable set. */
const reach = (host: string, code: string) => `Could not reach ${host}: ${MEANING[code]}. ${CHECK} See ${NET_DOCS}.`;

function run(args: readonly string[], env: Record<string, string> = {}, preload: readonly string[] = []) {
  const clean = { ...process.env };
  for (const name of Object.keys(clean)) if (/_API_KEY$|^OMEGA_(?!STORE_KEY$)|^NODE_OPTIONS$/.test(name)) delete clean[name];
  const imports = ["tsx", ...preload].flatMap((entry) => ["--import", entry]);
  const result = spawnSync(process.execPath, [...imports, ...args], { cwd: ROOT, env: { ...clean, ...env }, encoding: "utf8" });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

const HELLO = "examples/docs/get-started/hello.ts";

test("hello.ts with no key: one plain line on stderr, no stack, exit 1", () => {
  const { stderr, status, stdout } = run([HELLO, "anthropic:claude-sonnet-4-6"], {}, [FAKE]);
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.equal(stderr, `No API key for anthropic. Set ANTHROPIC_API_KEY and run again. See ${MISSING}. ${HINT}\n`);
  assert.equal(stderr.trimEnd().split("\n").length, 1);
  assert.ok(!stderr.includes("    at "), "no stack frame");
});

test("hello.ts on the default OpenAI route with no key: one plain line, exit 1", () => {
  const { stderr, status } = run([HELLO], {}, [FAKE]);
  assert.equal(status, 1);
  assert.equal(stderr, `No API key for openai. Set OPENAI_API_KEY and run again. See ${MISSING}. ${HINT}\n`);
});

test("hello.ts with a key the provider refuses: one plain line, exit 1", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk" }, [FAKE]);
  assert.equal(status, 1);
  assert.equal(stderr, `Anthropic refused the key (401: invalid x-api-key). Set ANTHROPIC_API_KEY to a valid key and run again. See ${REFUSED}. Check it: \`omega provider check anthropic/claude-sonnet-4-6 --live\`. ${HINT}\n`);
  assert.ok(!stderr.includes("sk-ant-invalid-walk"));
});

test("hello.ts --debug prints the full error with its stack", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], {}, [FAKE]);
  assert.equal(status, 1);
  assert.match(stderr, /No API key for anthropic\./);
  assert.match(stderr, /\n\s+at /);
});

test("hello.ts --debug with no key says no request was sent, and shows no vendor status", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], {}, [FAKE]);
  assert.equal(status, 1);
  const lines = stderr.split("\n");
  assert.equal(lines[0], `ModelProviderHttpError: No API key for anthropic. Set ANTHROPIC_API_KEY and run again. See ${MISSING}.`);
  assert.equal(lines[1], "No request was sent.");
  assert.doesNotMatch(stderr, /status:? 401/);
});

test("hello.ts --debug with no key says no request was sent once, without a dispatched: false line", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], {}, [FAKE]);
  assert.equal(status, 1);
  const lines = stderr.split("\n");
  assert.equal(lines.filter((line) => line === "No request was sent.").length, 1, stderr);
  assert.ok(!lines.some((line) => line.startsWith("dispatched")), stderr);
});

test("hello.ts --debug with a refused key leads with the vendor's reply, then the frames", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk" }, [FAKE]);
  assert.equal(status, 1);
  const lines = stderr.split("\n");
  assert.match(lines[0]!, /^ModelProviderHttpError: Anthropic refused the key \(401: invalid x-api-key\)\./);
  const cause = lines.findIndex((line) => line.startsWith("Cause: ") && line.includes("invalid x-api-key"));
  const frame = lines.findIndex((line) => line.startsWith("    at "));
  assert.ok(cause > 0 && frame > cause, stderr);
  assert.ok(lines.includes("HTTP status: 401"), stderr);
});

test("hello.ts --debug with a refused key prints no refused: false line", () => {
  const { stderr, status } = run([HELLO, "anthropic:claude-sonnet-4-6", "--debug"], { ANTHROPIC_API_KEY: "sk-ant-invalid-walk" }, [FAKE]);
  assert.equal(status, 1);
  assert.ok(!stderr.split("\n").some((line) => line.startsWith("refused:")), stderr);
});

test("the refused-key section of the linked page says where to check the key in the vendor's console", () => {
  const page = readFileSync(join(ROOT, "docs/public-docs/help/troubleshooting/models-and-keys.md"), "utf8");
  const start = page.indexOf("\n## The model provider refused the key (401 or 403)\n");
  assert.ok(start >= 0, "the refused-key heading exists");
  const next = page.indexOf("\n## ", start + 1);
  const section = page.slice(start, next === -1 ? undefined : next);
  assert.match(section, /vendor's console/);
  assert.match(section, /active or revoked/);
});

test("the refused-key section links each vendor's key console and tests a key with the key read from the environment", () => {
  const page = readFileSync(join(ROOT, "docs/public-docs/help/troubleshooting/models-and-keys.md"), "utf8");
  const start = page.indexOf("\n## The model provider refused the key (401 or 403)\n");
  const next = page.indexOf("\n## ", start + 1);
  const section = page.slice(start, next === -1 ? undefined : next);
  for (const console of ["https://platform.openai.com/api-keys", "https://console.anthropic.com/settings/keys", "https://aistudio.google.com/apikey"]) {
    assert.ok(section.includes(`(${console})`), `links ${console}`);
  }
  const vendors = [["api.openai.com/v1/models", "OPENAI_API_KEY"], ["api.anthropic.com/v1/models", "ANTHROPIC_API_KEY"], ["generativelanguage.googleapis.com/v1beta/models", "GEMINI_API_KEY"]] as const;
  for (const [host, variable] of vendors) {
    const line = section.split("\n").find((entry) => entry.startsWith("curl ") && entry.includes(host));
    assert.ok(line !== undefined, `a curl that lists ${host}`);
    assert.ok(line.includes("$" + variable), `${host} reads ${variable} from the environment`);
    assert.doesNotMatch(line, /sk-[A-Za-z0-9]|AIza[0-9A-Za-z]/, "no key inline");
  }
});

test("the refused-key section stays within the docs gate's word budget per entry", () => {
  const page = "docs/public-docs/help/troubleshooting/models-and-keys.md";
  const gate = spawnSync(process.execPath, ["scripts/check-public-docs.mjs", "--json", "--only", "page-meta", "--paths", page], { cwd: ROOT, encoding: "utf8" });
  const report = JSON.parse(gate.stdout) as { violations: { code: string; message: string }[] };
  const over = report.violations.filter((violation) => violation.message.includes("The model provider refused the key"));
  assert.deepEqual(over.map((violation) => `${violation.code}: ${violation.message}`), []);
});

