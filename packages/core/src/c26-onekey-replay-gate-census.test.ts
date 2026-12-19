import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Freeze census, not a heuristic allowlist. Bind the complete source bytes of EVERY non-test
// .ts/.tsx/.mts file under packages/*/src. Never skip __ prefixes, generated directories, .spec
// files or fixtures/helpers: a compilable provider can live there. Only *.test.{ts,tsx,mts}
// files are test exclusions. All packages are included so a new composite package fails closed.
// Digest equality binds aliases, helpers and enclosing retry loops as well as AST site counts.
// An added or changed row needs an explicit review tying its continuation to the shared gate.
const expected = [{"path":"packages/core/src/model-transient-retry.ts","sha256":"f0f2c185247804d482c1b24fe34c616efd7521c9e334425bc3f6de4d42543890","catches":2,"sends":0},{"path":"packages/core/src/runtime.ts","sha256":"5cb69c8605c0ceefcfcb1f54d698382d1108829416efd3da98df0aa28b946b11","catches":93,"sends":6}] as const;
const required = [{"path":"packages/core/src/framework.ts","owner":"modelRouter","gate":"throwIfBudgetGateError","minimum":4,"via":"throwIfBudgetGateError"},{"path":"packages/core/src/framework.ts","owner":"throwIfBudgetGateError","gate":"isOneKeyReplayForbidden","minimum":1},{"path":"packages/core/src/models.ts","owner":"createModelProviderOperationDeadlineScope","gate":"gatewayReplay.failure","minimum":1},{"path":"packages/core/src/harness-os/device/failover.ts","owner":"projectProviderFailover","gate":"isOneKeyReplayForbidden","minimum":2},{"path":"packages/core/src/model-retry.ts","owner":"createRetryingModelProvider","gate":"isOneKeyReplayForbidden","minimum":1},{"path":"packages/core/src/model-retry.ts","owner":"createRetryingModelProvider","gate":"replaySafe","minimum":2},{"path":"packages/core/src/runtime.ts","owner":"","gate":"isOneKeyReplayForbidden","minimum":1},{"path":"packages/core/src/one-key-gateway.ts","owner":"settleGatewayAnswer","gate":"isOneKeyReplayForbidden","minimum":2},{"path":"packages/core/src/one-key-gateway.ts","owner":"isOneKeyFailoverForbidden","gate":"isOneKeyReplayForbidden","minimum":1},{"path":"packages/core/src/tool-choice-none-recovery.ts","owner":"withToolChoiceNoneRecovery","gate":"isOneKeyReplayForbidden","minimum":3},{"path":"packages/core/src/model-retry.ts","owner":"createRetryingModelProvider","gate":"createOneKeyGatewayReplayScope","minimum":2},{"path":"packages/core/src/model-retry.ts","owner":"createRetryingModelProvider","gate":"gatewayReplay.failure","minimum":2},{"path":"packages/bench/src/memory-eval-codex-model.ts","owner":"liveJudgeModel","gate":"createRetryingModelProvider","minimum":1},{"path":"packages/core/src/harness-os/device/failover.ts","owner":"projectProviderFailover","gate":"gatewayReplay.run","minimum":3},{"path":"packages/core/src/runtime.ts","owner":"","gate":"createOneKeyGatewayReplayScope","minimum":1},{"path":"packages/core/src/runtime.ts","owner":"","gate":"gatewayReplay.failure","minimum":1},{"path":"packages/core/src/runtime.ts","owner":"","gate":"generateRefittable","minimum":2},{"path":"packages/core/src/runnables.ts","owner":"Retrying","gate":"resendForbidden","minimum":1},{"path":"packages/core/src/runnables.ts","owner":"resendForbidden","gate":"isOneKeyResendForbidden","minimum":1},{"path":"packages/core/src/runnables.ts","owner":"resendForbidden","gate":"modelRequestDispatchState","minimum":1},{"path":"packages/core/src/runnables.ts","owner":"Fallbacks","gate":"isOneKeyFailoverForbidden","minimum":1}] as const;
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");
type Row = { path: string; sha256: string; catches: number; sends: number };
function sourceFiles(root: string): string[] {
  const found: string[] = [];
  function visit(dir: string, relative: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = relative + "/" + entry.name;
      // Never silently omit a symlinked file/directory or unreadable source tree.
      if (entry.isSymbolicLink()) throw new Error("RULE_GAP symlink source " + path);
      if (entry.isDirectory()) visit(join(dir, entry.name), path);
      else if (entry.isFile() && /\.(?:ts|tsx|mts)$/.test(entry.name) && !/\.test\.(?:ts|tsx|mts)$/.test(entry.name)) found.push(path);
    }
  }
  const packages = join(root, "packages");
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error("RULE_GAP symlink package " + entry.name);
    if (!entry.isDirectory()) continue;
    const src = join(packages, entry.name, "src");
    let stat: ReturnType<typeof lstatSync>;
    try { stat = lstatSync(src); }
    catch (error) {
      if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("RULE_GAP source root " + entry.name);
    visit(src, "packages/" + entry.name + "/src");
  }
  return found.sort();
}
function parse(p: string, root = repositoryRoot): ts.SourceFile {
  return ts.createSourceFile(p, readFileSync(join(root, p), "utf8"), ts.ScriptTarget.Latest, true,
    p.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}
function inventory(root: string): Row[] {
  return sourceFiles(root).map((path) => {
    const sf = parse(path, root); let catches = 0, sends = 0;
    function visit(n: ts.Node): void {
      const call = ts.isCallExpression(n) ? n.expression.getText(sf) : "";
      if (ts.isCatchClause(n) || (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "catch")) catches++;
      if (ts.isCallExpression(n) && /(?:^|\.)(?:generate|stream|retry|resend|recovery|askInWords|generateModelResponse|refitAfterRejection|innerStream|fast|slow|invoke)$/.test(call)) sends++;
      ts.forEachChild(n, visit);
    }
    visit(sf); return { path, sha256: digest(sf.text), catches, sends };
  });
}
function assertRegistered(actual: readonly Row[], registered: readonly Row[]): void {
  const sorted = [...registered].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (JSON.stringify(actual) !== JSON.stringify(sorted)) {
    throw new Error("RULE_GAP: new/changed continuation surface requires an AST inventory and shared-gate review");
  }
}
function calls(node: ts.Node, sf: ts.SourceFile): { name: string; start: number }[] {
  const found: { name: string; start: number }[] = [];
  function visit(n: ts.Node): void {
    if (ts.isCallExpression(n)) found.push({ name: n.expression.getText(sf), start: n.getStart(sf) });
    ts.forEachChild(n, visit);
  }
  visit(node); return found;
}
function owner(sf: ts.SourceFile, name: string): ts.Node {
  if (name === "") return sf;
  const matches: ts.Node[] = [];
  function visit(n: ts.Node): void {
    if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name?.text === name) matches.push(n);
    ts.forEachChild(n, visit);
  }
  visit(sf);
  expect(matches.length, "RULE_GAP missing continuation owner " + sf.fileName + ":" + name).toBeGreaterThan(0);
  expect(matches.length, "RULE_GAP ambiguous continuation owner " + sf.fileName + ":" + name).toBe(1);
  return matches[0]!;
}
describe("one-key shared replay-gate AST census", () => {
  it("enumerates all package production TypeScript catches and sends; unknown sites fail closed", () => {
    assertRegistered(inventory(repositoryRoot), expected);
  }, 180_000);
  for (const row of required) it(row.path + ":" + row.owner + " consults shared gate", () => {
    const sf = parse(row.path);
    const seen = calls(owner(sf, row.owner), sf).filter((call) => call.name === row.gate);
    expect(seen.length, "RULE_GAP " + row.path + ":" + row.owner + " missing " + row.gate).toBeGreaterThanOrEqual(row.minimum);
  });
  it("retry hooks and refit are downstream of the shared gate, not just in the same file", () => {
    const retry = parse("packages/core/src/model-retry.ts");
    function inspectRetry(n: ts.Node): void {
      if (ts.isCatchClause(n)) {
        const c = calls(n, retry); const next = c.find((x) => x.name === "retry");
        if (next !== undefined) {
          expect(c.some((x) => x.name === "replaySafe" && x.start < next.start), "RULE_GAP retry before replaySafe").toBe(true);
          expect(c.some((x) => x.name === "gatewayReplay.failure" && x.start < next.start), "RULE_GAP retry without attempt error binding").toBe(true);
        }
      }
      ts.forEachChild(n, inspectRetry);
    }
    inspectRetry(retry);
    const runtime = parse("packages/core/src/runtime.ts");
    function inspectRefit(n: ts.Node): void {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "catch") {
        const c = calls(n, runtime); const refit = c.find((x) => x.name === "contextOverflowGuard.refitAfterRejection");
        if (refit !== undefined) expect(c.some((x) => x.name === "isOneKeyReplayForbidden" && x.start < refit.start), "RULE_GAP refit before shared gate").toBe(true);
      }
      ts.forEachChild(n, inspectRefit);
    }
    inspectRefit(runtime);
    // A gate call alone is insufficient: the refittable invocation must own transport authority
    // until settlement/stream cleanup has completed, and bind replacement errors before refit.
    let scopedInvocation: ts.ArrowFunction | undefined;
    function findScope(n: ts.Node): void {
      if (ts.isVariableDeclaration(n) && n.name.getText(runtime) === "generateRefittable" && n.initializer !== undefined && ts.isArrowFunction(n.initializer)) scopedInvocation = n.initializer;
      ts.forEachChild(n, findScope);
    }
    findScope(runtime);
    expect(scopedInvocation, "RULE_GAP refit lacks invocation-owned scope").toBeDefined();
    const scoped = calls(scopedInvocation!, runtime);
    expect(scoped.filter((c) => c.name === "createOneKeyGatewayReplayScope")).toHaveLength(1);
    expect(scoped.filter((c) => c.name === "gatewayReplay.failure")).toHaveLength(1);
    let protectedSend = false;
    function inspectScope(n: ts.Node): void {
      if (ts.isCallExpression(n) && n.expression.getText(runtime) === "gatewayReplay.run") {
        protectedSend ||= calls(n, runtime).some((c) => c.name === "this.generateModelResponse");
      }
      ts.forEachChild(n, inspectScope);
    }
    inspectScope(scopedInvocation!);
    expect(protectedSend, "RULE_GAP runtime send outside invocation scope").toBe(true);
    const continuations = calls(runtime, runtime).filter((c) => c.name === "generateRefittable");
    // Three sends own the invocation scope: the first send, the wrapModelCall send (sendWrapped) and the refit recovery.
    expect(continuations).toHaveLength(3);
    // A wrapModelCall hook may call its handler again. That repeat must pass the in-flight refusal and the strict
    // one-key gate (no purpose argument, so no refit exemption) or dispatched/final evidence before it sends.
    let sendWrapped: ts.ArrowFunction | undefined;
    function findSendWrapped(n: ts.Node): void {
      if (ts.isVariableDeclaration(n) && n.name.getText(runtime) === "sendWrapped" && n.initializer !== undefined && ts.isArrowFunction(n.initializer)) sendWrapped = n.initializer;
      ts.forEachChild(n, findSendWrapped);
    }
    findSendWrapped(runtime);
    expect(sendWrapped, "RULE_GAP wrapModelCall send outside sendWrapped").toBeDefined();
    const wrappedSends = calls(sendWrapped!, runtime).filter((c) => c.name === "generateRefittable");
    expect(wrappedSends, "RULE_GAP sendWrapped sends more than once").toHaveLength(1);
    const wrappedSendAt = wrappedSends[0]!.start;
    let repeatBranch: ts.IfStatement | undefined;
    function findRepeat(n: ts.Node): void {
      if (repeatBranch === undefined && ts.isIfStatement(n) && n.expression.getText(runtime) === "repeat" && n.getEnd() <= wrappedSendAt) repeatBranch = n;
      ts.forEachChild(n, findRepeat);
    }
    findRepeat(sendWrapped!);
    expect(repeatBranch, "RULE_GAP wrapModelCall repeat has no gate before its send").toBeDefined();
    let strictGate = false, dispatchedGate = false, finalGate = false, inFlightGate = false;
    function throws(n: ts.Node): boolean {
      let found = false;
      function visit(m: ts.Node): void { if (ts.isThrowStatement(m)) found = true; ts.forEachChild(m, visit); }
      visit(n); return found;
    }
    function inspectGate(n: ts.Node): void {
      if (ts.isCallExpression(n) && n.expression.getText(runtime) === "isOneKeyReplayForbidden" && n.arguments.length === 1) strictGate = true;
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && n.right.kind === ts.SyntaxKind.TrueKeyword) {
        const left = n.left.getText(runtime).replace(/\s+/g, "");
        if (/\??\.dispatched$/.test(left)) dispatchedGate = true;
        if (/\??\.final$/.test(left)) finalGate = true;
      }
      if (ts.isIfStatement(n) && ts.isBinaryExpression(n.expression) && n.expression.operatorToken.kind === ts.SyntaxKind.GreaterThanToken
        && n.expression.right.getText(runtime) === "0" && /InFlight$/.test(n.expression.left.getText(runtime)) && throws(n.thenStatement)) inFlightGate = true;
      ts.forEachChild(n, inspectGate);
    }
    inspectGate(repeatBranch!);
    expect(inFlightGate, "RULE_GAP wrapModelCall repeat while a send is in flight").toBe(true);
    expect(strictGate, "RULE_GAP wrapModelCall repeat lacks the strict one-key gate").toBe(true);
    expect(dispatchedGate && finalGate, "RULE_GAP wrapModelCall repeat lacks the dispatched/final gate").toBe(true);
    expect(throws(repeatBranch!), "RULE_GAP wrapModelCall repeat gate does not refuse").toBe(true);
    function inspectDispatch(n: ts.Node): void {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "catch") {
        const c = calls(n, runtime);
        const prep = c.find((x) => x.name === "prepareRefitCall");
        const next = c.find((x) => x.name === "generateRefittable" && prep !== undefined && x.start > prep.start);
        if (c.some((x) => x.name === "contextOverflowGuard.refitAfterRejection")) {
          expect(next, "RULE_GAP recovery bypasses invocation scope").toBeDefined();
          expect(c.some((x) => x.name === "isOneKeyReplayForbidden" && prep !== undefined && x.start > prep.start && x.start < next!.start), "RULE_GAP recovery dispatch lacks post-preparation gate").toBe(true);
        }
      }
      ts.forEachChild(n, inspectDispatch);
    }
    inspectDispatch(runtime);
  });

  it("only runtime context refit opts into the narrowly typed HTTP400 capability", () => {
    // The whole-tree hash census binds every other source; these are the registered gate consumers.
    const paths = [...new Set([...required.map((row) => row.path), "packages/core/src/one-key-gateway-evidence.ts"])];
    const consumers: string[] = [];
    for (const path of paths) {
      const sf = parse(path);
      function inspect(n: ts.Node): void {
        if (ts.isCallExpression(n) && n.expression.getText(sf) === "isOneKeyReplayForbidden" && n.arguments.length > 1) {
          expect(path, "RULE_GAP automatic consumer requested context-refit permission").toBe("packages/core/src/runtime.ts");
          expect(n.arguments).toHaveLength(2);
          expect(n.arguments[1]!.getText(sf)).toBe('"context-refit"');
          consumers.push(path);
        }
        if (ts.isPropertyAccessExpression(n) && n.name.text === "contextRefit") {
          expect(path, "RULE_GAP capability read outside the shared evidence gate").toBe("packages/core/src/one-key-gateway-evidence.ts");
        }
        ts.forEachChild(n, inspect);
      }
      inspect(sf);
    }
    expect(consumers).toEqual(["packages/core/src/runtime.ts", "packages/core/src/runtime.ts"]);
  });

  const ungated = `import type { ModelProvider } from "./types.js";
export function ungated(primary: ModelProvider, backup: ModelProvider): ModelProvider {
  return { id: "ungated", supports: primary.supports, async generate(request) {
    try { return await primary.generate(request); } catch { return backup.generate(request); }
  } };
}`;
  for (const added of [
    "packages/core/src/__ungated-recovery.ts",
    "packages/core/src/__generated__/ungated.tsx",
    "packages/core/src/nested/ungated.mts",
    "packages/core/src/ungated.spec.ts",
    "packages/core/src/__fixtures__/ungated.ts",
    "packages/agent-harness/src/ungated.ts",
    "packages/cli/src/ungated.tsx",
    "packages/agent-server/src/ungated.mts",
    "packages/new-composite/src/ungated.ts"
  ]) it("rejects a synthetic unregistered catch-to-backup at " + added, () => {
    const root = mkdtempSync(join(tmpdir(), "onekey-census-"));
    try {
      mkdirSync(join(root, "packages/core/src"), { recursive: true });
      writeFileSync(join(root, "packages/core/src/types.ts"), "export interface ModelProvider { id: string; supports: readonly string[]; generate(request: unknown): Promise<unknown>; }\n");
      const registered = inventory(root);
      expect(() => assertRegistered(inventory(root), registered)).not.toThrow();
      const target = join(root, added); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, ungated);
      const changed = inventory(root);
      expect(changed.find((row) => row.path === added)).toMatchObject({ catches: 1, sends: 2 });
      expect(() => assertRegistered(changed, registered)).toThrow(/RULE_GAP/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("rejects an ungated retry inserted into an already registered file", () => {
    const root = mkdtempSync(join(tmpdir(), "onekey-census-"));
    try {
      const target = join(root, "packages/core/src/recovery.ts");
      mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, "export const registered = true;\n");
      const registered = inventory(root);
      writeFileSync(target, ungated);
      expect(() => assertRegistered(inventory(root), registered)).toThrow(/RULE_GAP/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("provider request-again paths pass the strict one-key resend check before a second send", () => {
    function throwsOrReturns(n: ts.Node, kind: "throw" | "return"): boolean {
      let found = false;
      function visit(m: ts.Node): void { if (kind === "throw" ? ts.isThrowStatement(m) : ts.isReturnStatement(m)) found = true; ts.forEachChild(m, visit); }
      visit(n); return found;
    }
    function callOf(n: ts.Node, sf: ts.SourceFile, name: string): ts.CallExpression | undefined {
      let found: ts.CallExpression | undefined;
      function visit(m: ts.Node): void { if (found === undefined && ts.isCallExpression(m) && m.expression.getText(sf) === name) found = m; ts.forEachChild(m, visit); }
      visit(n); return found;
    }
    function namedFunction(sf: ts.SourceFile, name: string): ts.FunctionDeclaration {
      let found: ts.FunctionDeclaration | undefined;
      function visit(n: ts.Node): void { if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n; ts.forEachChild(n, visit); }
      visit(sf);
      expect(found, `RULE_GAP ${name} not found`).toBeDefined();
      return found!;
    }
    function method(sf: ts.SourceFile, className: string, name: string): ts.MethodDeclaration {
      let found: ts.MethodDeclaration | undefined;
      function visit(n: ts.Node): void {
        if (ts.isClassDeclaration(n) && n.name?.text === className) {
          for (const member of n.members) if (ts.isMethodDeclaration(member) && member.name.getText(sf) === name) found = member;
        }
        ts.forEachChild(n, visit);
      }
      visit(sf);
      expect(found, `RULE_GAP ${className}.${name} not found`).toBeDefined();
      return found!;
    }
    // The shared helper: the strict check (no purpose, so no refit exemption) or dispatched/final evidence.
    const evidence = parse("packages/core/src/one-key-gateway-evidence.ts");
    const helper = namedFunction(evidence, "isOneKeyResendForbidden");
    const strict = callOf(helper, evidence, "isOneKeyReplayForbidden");
    expect(strict !== undefined && strict.arguments.length === 1, "RULE_GAP isOneKeyResendForbidden lacks the strict one-key check").toBe(true);
    const helperText = helper.getText(evidence).replace(/\s+/g, "");
    expect(/\?\.dispatched===true/.test(helperText) && /\?\.final===true/.test(helperText), "RULE_GAP isOneKeyResendForbidden lacks the dispatched/final evidence").toBe(true);
    // Responses post(): every `continue` (a request sent again) comes after `if (isOneKeyResendForbidden(...)) throw`.
    const models = parse("packages/core/src/models.ts");
    const post = method(models, "StructuredResponsesProvider", "post");
    let gateAt = -1;
    const resendAt: number[] = [];
    let errorGateAt = -1;
    function inspectPost(n: ts.Node): void {
      if (ts.isIfStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.getText(models) === "isOneKeyResendForbidden" && throwsOrReturns(n.thenStatement, "throw")) {
        if (n.expression.arguments.length === 2 && gateAt < 0) gateAt = n.getStart(models);
        if (n.expression.arguments.length === 1) errorGateAt = n.getStart(models);
      }
      if (ts.isContinueStatement(n)) resendAt.push(n.getStart(models));
      ts.forEachChild(n, inspectPost);
    }
    inspectPost(post);
    expect(gateAt, "RULE_GAP Responses post() resends without the one-key resend check").toBeGreaterThanOrEqual(0);
    expect(resendAt.length, "RULE_GAP Responses post() resend count changed").toBe(4);
    for (const at of resendAt) expect(at > gateAt, "RULE_GAP Responses post() resend before the one-key resend check").toBe(true);
    // The reasoning-summary and service-tier resends also follow the one-argument check on the error alone.
    expect(errorGateAt > gateAt, "RULE_GAP Responses post() lacks the error-only one-key resend check").toBe(true);
    for (const at of resendAt.slice(2)) expect(at > errorGateAt, "RULE_GAP Responses post() late resend before the error-only one-key resend check").toBe(true);
    // Anthropic send(): the 401 retry condition carries `!isOneKeyResendForbidden(...)`.
    const send = method(models, "AnthropicMessagesProvider", "send");
    let unauthorizedGate = false;
    function inspectSend(n: ts.Node): void {
      if (ts.isIfStatement(n) && /response\.status===401/.test(n.expression.getText(models).replace(/\s+/g, ""))) {
        unauthorizedGate = carriesGate(n.expression);
      }
      ts.forEachChild(n, inspectSend);
    }
    inspectSend(send);
    expect(unauthorizedGate, "RULE_GAP Anthropic 401 retry lacks the one-key resend check").toBe(true);
    // Every branch of send() that sends the request again (a `continue` of the loop or a direct sendOnce call)
    // carries the one-key resend check in its condition, and send() sends through exactly two sendOnce calls.
    const sendOnceCalls = calls(send, models).filter((c) => c.name === "this.sendOnce");
    expect(sendOnceCalls, "RULE_GAP Anthropic send() sendOnce count changed").toHaveLength(2);
    // A resend (a loop `continue`, or any sendOnce call after the loop's first one) must sit in the then-branch of an
    // if-statement inside send() whose condition has `!isOneKeyResendForbidden(...)` as a top-level `&&` conjunct
    // (an `||` cannot satisfy it), with no function or closure boundary between that if and the resend.
    function conjuncts(e: ts.Expression): ts.Expression[] {
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return [...conjuncts(e.left), ...conjuncts(e.right)];
      return [e];
    }
    function carriesGate(condition: ts.Expression): boolean {
      return conjuncts(condition).some((c) => {
        while (ts.isParenthesizedExpression(c)) c = c.expression;
        return ts.isPrefixUnaryExpression(c) && c.operator === ts.SyntaxKind.ExclamationToken
          && ts.isCallExpression(c.operand) && c.operand.expression.getText(models) === "isOneKeyResendForbidden";
      });
    }
    function gatedAncestor(node: ts.Node): boolean {
      for (let child: ts.Node = node, parent = node.parent; parent !== undefined && child !== send; child = parent, parent = parent.parent) {
        if (ts.isFunctionLike(parent) && parent !== send) return false;
        if (ts.isIfStatement(parent) && parent.thenStatement === child && carriesGate(parent.expression)) return true;
      }
      return false;
    }
    const resendNodes: ts.Node[] = [];
    const sendOnceNodes: ts.Node[] = [];
    function findResends(n: ts.Node): void {
      if (ts.isContinueStatement(n)) resendNodes.push(n);
      if (ts.isCallExpression(n) && n.expression.getText(models) === "this.sendOnce") sendOnceNodes.push(n);
      ts.forEachChild(n, findResends);
    }
    findResends(send);
    resendNodes.push(...sendOnceNodes.slice(1));
    for (const node of resendNodes) expect(gatedAncestor(node), `RULE_GAP Anthropic send() resend branch lacks the one-key resend check: ${node.getText(models).slice(0, 60)}`).toBe(true);
    // The native-format and strict-tools fallbacks: `if (isOneKeyResendForbidden(response)) return response;` before the second fetch.
    const fallbacks = parse("packages/core/src/structured-output-native-fallback.ts");
    for (const name of ["nativeFormatFallbackFetch", "strictToolsFallbackFetch"]) {
      const fn = namedFunction(fallbacks, name);
      let gate = -1;
      function inspectFallback(n: ts.Node): void {
        if (ts.isIfStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.getText(fallbacks) === "isOneKeyResendForbidden" && throwsOrReturns(n.thenStatement, "return")) gate = n.getStart(fallbacks);
        ts.forEachChild(n, inspectFallback);
      }
      inspectFallback(fn);
      const retried: number[] = [];
      function findRetry(n: ts.Node): void {
        if (ts.isVariableDeclaration(n) && n.name.getText(fallbacks) === "retried") retried.push(n.getStart(fallbacks));
        ts.forEachChild(n, findRetry);
      }
      findRetry(fn);
      expect(gate, `RULE_GAP ${name} sends again without the one-key resend check`).toBeGreaterThanOrEqual(0);
      expect(retried.length, `RULE_GAP ${name} resend count changed`).toBe(1);
      expect(retried[0]! > gate, `RULE_GAP ${name} sends again before the one-key resend check`).toBe(true);
    }
  });
  it("a thinking-only re-ask only flags the next turn, which goes out through the gated first send", () => {
    const runtime = parse("packages/core/src/runtime.ts");
    let accept: ts.ArrowFunction | undefined;
    function findAccept(n: ts.Node): void {
      if (ts.isVariableDeclaration(n) && n.name.getText(runtime) === "acceptFinalResponse" && n.initializer !== undefined && ts.isArrowFunction(n.initializer)) accept = n.initializer;
      ts.forEachChild(n, findAccept);
    }
    findAccept(runtime);
    expect(accept, "RULE_GAP acceptFinalResponse not found").toBeDefined();
    // The re-ask decision itself sends nothing: it sets a flag and ends the turn, so the next loop turn sends
    // through the gated first send (the three generateRefittable sites pinned above).
    const sendLike = /(?:^|\.)(?:generate|stream|retry|resend|recovery|askInWords|generateModelResponse|refitAfterRejection|innerStream|fast|slow|generateRefittable|fetch|fetchImpl)$/;
    const sends = calls(accept!, runtime).filter((c) => sendLike.test(c.name));
    expect(sends.map((c) => c.name), "RULE_GAP acceptFinalResponse sends a model request itself").toEqual([]);
    const flagged: ts.Node[] = [];
    function findFlag(n: ts.Node): void {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && n.left.getText(runtime) === "thinkingOnlyReaskPending" && n.right.kind === ts.SyntaxKind.TrueKeyword) flagged.push(n);
      ts.forEachChild(n, findFlag);
    }
    findFlag(runtime);
    expect(flagged, "RULE_GAP thinking-only re-ask flag count changed").toHaveLength(1);
    let inAccept = false;
    for (let p: ts.Node | undefined = flagged[0]; p !== undefined; p = p.parent) if (p === accept) inAccept = true;
    expect(inAccept, "RULE_GAP thinking-only re-ask flagged outside acceptFinalResponse").toBe(true);
    const statement = flagged[0]!.parent;
    const block = statement?.parent;
    expect(statement !== undefined && ts.isExpressionStatement(statement) && block !== undefined && ts.isBlock(block), "RULE_GAP thinking-only re-ask flag is not a statement").toBe(true);
    const next = (block as ts.Block).statements[(block as ts.Block).statements.indexOf(statement as ts.Statement) + 1];
    expect(next !== undefined && ts.isReturnStatement(next) && next.expression?.kind === ts.SyntaxKind.FalseKeyword, "RULE_GAP thinking-only re-ask flag is not followed by return false").toBe(true);
    expect(calls(runtime, runtime).filter((c) => c.name === "generateRefittable"), "RULE_GAP a send site was added for the re-ask").toHaveLength(3);
  });
  it("only a completed Chat Completions response is marked thinking-only", () => {
    // The marker turns a reply into a re-ask. A provider that marked a failed or partial stream would turn the
    // re-ask into a second send after a dispatched, unfinished request, so its readers are pinned.
    const users = sourceFiles(repositoryRoot).filter((p) => readFileSync(join(repositoryRoot, p), "utf8").includes("THINKING_ONLY_METADATA"));
    expect(users, "RULE_GAP thinking-only marker used in a new file").toEqual(["packages/core/src/models.ts", "packages/core/src/streaming.ts", "packages/core/src/thinking-only-reask.ts"]);
    function references(sf: ts.SourceFile): ts.Identifier[] {
      const found: ts.Identifier[] = [];
      function visit(n: ts.Node): void {
        if (ts.isIdentifier(n) && n.text === "THINKING_ONLY_METADATA" && !ts.isImportSpecifier(n.parent)) found.push(n);
        ts.forEachChild(n, visit);
      }
      visit(sf); return found;
    }
    const models = parse("packages/core/src/models.ts");
    const modelRefs = references(models);
    expect(modelRefs, "RULE_GAP thinking-only marker count changed in models.ts").toHaveLength(2);
    for (const ref of modelRefs) {
      let owner: string | undefined;
      for (let p: ts.Node | undefined = ref; p !== undefined; p = p.parent) if (ts.isClassDeclaration(p)) { owner = p.name?.text; break; }
      expect(owner, "RULE_GAP thinking-only marker set outside ChatCompletionsCompatibleProvider").toBe("ChatCompletionsCompatibleProvider");
    }
    const streaming = parse("packages/core/src/streaming.ts");
    const streamRefs = references(streaming);
    expect(streamRefs, "RULE_GAP thinking-only marker count changed in streaming.ts").toHaveLength(1);
    // The nearest guard: a conditional expression, or an if statement whose then-branch holds the marker.
    let condition = "";
    for (let prev: ts.Node | undefined = streamRefs[0], p: ts.Node | undefined = streamRefs[0]?.parent; p !== undefined; prev = p, p = p.parent) {
      if (ts.isConditionalExpression(p)) { condition = p.condition.getText(streaming); break; }
      if (ts.isIfStatement(p) && p.thenStatement === prev) { condition = p.expression.getText(streaming); break; }
    }
    expect(/^completedResponse!==undefined&&isThinkingOnlyResponse\(completedResponse\)/.test(condition.replace(/\s+/g, "")), "RULE_GAP streamed thinking-only marker is not tied to a completed response").toBe(true);
    // Set in a helper of collectModelStream: the helper takes only the completed response, and every call passes it.
    let holder: ts.FunctionDeclaration | undefined;
    for (let p: ts.Node | undefined = streamRefs[0]; p !== undefined; p = p.parent) if (ts.isFunctionDeclaration(p)) { holder = p; break; }
    const holderName = holder?.name?.text ?? "";
    if (holderName !== "collectModelStream") {
      expect(holder?.parameters.map((x) => x.name.getText(streaming)), "RULE_GAP streamed thinking-only marker helper does not take only the completed response").toEqual(["completedResponse"]);
      const helperCalls: ts.CallExpression[] = [];
      function findHelperCalls(n: ts.Node): void { if (ts.isCallExpression(n) && n.expression.getText(streaming) === holderName) helperCalls.push(n); ts.forEachChild(n, findHelperCalls); }
      findHelperCalls(streaming);
      expect(helperCalls.length, "RULE_GAP streamed thinking-only marker helper is not called").toBeGreaterThan(0);
      for (const call of helperCalls) {
        let caller: string | undefined;
        for (let p: ts.Node | undefined = call; p !== undefined; p = p.parent) if (ts.isFunctionDeclaration(p)) { caller = p.name?.text; break; }
        expect(caller === "collectModelStream" && call.arguments.length === 1 && call.arguments[0]!.getText(streaming) === "completedResponse",
          "RULE_GAP streamed thinking-only marker helper is called with something other than collectModelStream's completed response").toBe(true);
      }
    }
  });
  it("Responses background mode reads and cancels the stored response; it never posts the request again", () => {
    const models = parse("packages/core/src/models.ts");
    let provider: ts.ClassDeclaration | undefined;
    function findClass(n: ts.Node): void { if (ts.isClassDeclaration(n) && n.name?.text === "StructuredResponsesProvider") provider = n; ts.forEachChild(n, findClass); }
    findClass(models);
    expect(provider, "RULE_GAP StructuredResponsesProvider not found").toBeDefined();
    const fetchesByMethod = new Map<string, ts.CallExpression[]>();
    for (const member of provider!.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      const found: ts.CallExpression[] = [];
      function visit(n: ts.Node): void {
        if (ts.isCallExpression(n) && /^(?:call\.fetch|this\.fetchImpl|fetch)$/.test(n.expression.getText(models))) found.push(n);
        ts.forEachChild(n, visit);
      }
      visit(member);
      if (found.length > 0) fetchesByMethod.set(member.name.getText(models), found);
    }
    expect([...fetchesByMethod.keys()].sort(), "RULE_GAP a new StructuredResponsesProvider method fetches").toEqual(["pollBackground", "post"]);
    expect(fetchesByMethod.get("post"), "RULE_GAP Responses post() fetch count changed").toHaveLength(1);
    const poll = fetchesByMethod.get("pollBackground")!;
    expect(poll, "RULE_GAP Responses background fetch count changed").toHaveLength(2);
    const shapes = poll.map((c) => c.getText(models).replace(/\s+/g, "")).sort();
    expect(/^this\.fetchImpl\(`\$\{url\}\/cancel`,\{method:"POST",headers\}\)$/.test(shapes.find((s) => s.includes("/cancel")) ?? ""), "RULE_GAP Responses background cancel is not a bodiless POST to /cancel").toBe(true);
    expect(/^this\.fetchImpl\(url,\{method:"GET",/.test(shapes.find((s) => !s.includes("/cancel")) ?? ""), "RULE_GAP Responses background poll is not a GET").toBe(true);
  });
  it("an MCP approval round follows only a completed response the gateway lets be sent again", () => {
    const models = parse("packages/core/src/models.ts");
    let settle: ts.MethodDeclaration | undefined;
    function findSettle(n: ts.Node): void {
      if (ts.isClassDeclaration(n) && n.name?.text === "StructuredResponsesProvider") {
        for (const member of n.members) if (ts.isMethodDeclaration(member) && member.name.getText(models) === "settleMcpApprovals") settle = member;
      }
      ts.forEachChild(n, findSettle);
    }
    findSettle(models);
    expect(settle, "RULE_GAP StructuredResponsesProvider.settleMcpApprovals not found").toBeDefined();
    // The one request a round sends: `send(...)`, the provider's own post() path with its resend gate.
    const sends = calls(settle!, models).filter((c) => c.name === "send");
    expect(sends, "RULE_GAP MCP approval round send count changed").toHaveLength(1);
    const sendAt = sends[0]!.start;
    let completedGate = -1;
    let resendGate = -1;
    function inspect(n: ts.Node): void {
      if (ts.isIfStatement(n)) {
        const condition = n.expression.getText(models).replace(/\s+/g, "");
        let throws = false;
        function findThrow(m: ts.Node): void { if (ts.isThrowStatement(m)) throws = true; ts.forEachChild(m, findThrow); }
        findThrow(n.thenStatement);
        if (throws && /ownField\(raw,"status"\)!=="completed"/.test(condition)) completedGate = n.getStart(models);
        if (throws && /^guard\.resendForbidden\(\)$/.test(condition)) resendGate = n.getStart(models);
      }
      ts.forEachChild(n, inspect);
    }
    inspect(settle!);
    expect(completedGate, "RULE_GAP MCP approval round does not require a completed response").toBeGreaterThanOrEqual(0);
    expect(resendGate, "RULE_GAP MCP approval round lacks the one-key resend check").toBeGreaterThanOrEqual(0);
    expect(completedGate < sendAt && resendGate < sendAt, "RULE_GAP MCP approval round sends before its checks").toBe(true);
  });
  it("an Anthropic compaction stop continues only when the one-key gateway lets a request be sent again", () => {
    const models = parse("packages/core/src/models.ts");
    let method: ts.MethodDeclaration | undefined;
    function find(n: ts.Node): void {
      if (ts.isClassDeclaration(n) && n.name?.text === "AnthropicMessagesProvider") {
        for (const member of n.members) if (ts.isMethodDeclaration(member) && member.name.getText(models) === "continuesCompaction") method = member;
      }
      ts.forEachChild(n, find);
    }
    find(models);
    expect(method, "RULE_GAP AnthropicMessagesProvider.continuesCompaction not found").toBeDefined();
    const returns: ts.ReturnStatement[] = [];
    function findReturn(n: ts.Node): void { if (ts.isReturnStatement(n)) returns.push(n); ts.forEachChild(n, findReturn); }
    findReturn(method!);
    expect(returns.length > 0 && returns.every((r) => /&&!isOneKeyResendForbidden\(/.test((r.expression?.getText(models) ?? "").replace(/\s+/g, ""))), "RULE_GAP compaction continuation lacks the one-key resend check").toBe(true);
  });
  it("every Responses post() call is the primary stream request or the send of an MCP approval round", () => {
    type Site = { method: string; kind: string; stream: string; line: number };
    // Each `this.post(` in the file: (i) stream()'s own request, made in stream() itself with stream `true`; or (ii) the
    // body of a `const send = async (...) => ...` declared in generate() or stream(), handed to settleMcpApprovals as its
    // `send` with `resendForbidden: () => roundForbidden`, setting roundForbidden from the one-key resend check, posting
    // non-streamed, and called directly only by generate() for its first request. Anything else is "unknown".
    function responsesPostSites(sf: ts.SourceFile): Site[] {
      let provider: ts.ClassDeclaration | undefined;
      function findClass(n: ts.Node): void { if (ts.isClassDeclaration(n) && n.name?.text === "StructuredResponsesProvider") provider = n; ts.forEachChild(n, findClass); }
      findClass(sf);
      expect(provider, "RULE_GAP StructuredResponsesProvider not found").toBeDefined();
      const posts: ts.CallExpression[] = [];
      function findPosts(n: ts.Node): void {
        if (ts.isCallExpression(n) && /^this(?:\.post|\[["'`]post["'`]\])$/.test(n.expression.getText(sf).replace(/\s+/g, ""))) posts.push(n);
        ts.forEachChild(n, findPosts);
      }
      findPosts(sf);
      return posts.map((post): Site => {
        const line = sf.getLineAndCharacterOfPosition(post.getStart(sf)).line + 1;
        const stream = post.arguments[1]?.getText(sf) ?? "";
        let fn: ts.SignatureDeclaration | undefined;
        let method: ts.MethodDeclaration | undefined;
        for (let p: ts.Node = post.parent; p !== sf; p = p.parent) {
          if (fn === undefined && ts.isFunctionLike(p)) fn = p;
          if (ts.isMethodDeclaration(p) && p.parent === provider) { method = p; break; }
        }
        const name = method?.name.getText(sf) ?? "";
        if (method === undefined || fn === undefined || (name !== "generate" && name !== "stream")) return { method: name, kind: "unknown", stream, line };
        if (fn === method) return { method: name, kind: name === "stream" && stream === "true" ? "stream-primary" : "unknown", stream, line };
        const decl = ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent) && fn.parent.initializer === fn ? fn.parent : undefined;
        const sendName = decl !== undefined && ts.isIdentifier(decl.name) ? decl.name.text : undefined;
        let declScope: ts.Node | undefined;
        if (decl !== undefined) for (let p: ts.Node = decl.parent; p !== sf; p = p.parent) if (ts.isFunctionLike(p)) { declScope = p; break; }
        const settles: ts.CallExpression[] = [];
        function findSettle(n: ts.Node): void { if (ts.isCallExpression(n) && n.expression.getText(sf) === "this.settleMcpApprovals") settles.push(n); ts.forEachChild(n, findSettle); }
        findSettle(method);
        const handed = sendName !== undefined && settles.filter((c) => c.arguments[1]?.getText(sf) === sendName).length === 1
          && settles.every((c) => /(?:^|[{,])resendForbidden:\(\)=>roundForbidden(?:[,}]|$)/.test((c.arguments[3]?.getText(sf) ?? "").replace(/\s+/g, "")));
        const body = fn.getText(sf).replace(/\s+/g, "");
        const gated = /(?:^|[^A-Za-z0-9_$])roundForbidden=[^=]/.test(body) && /isOneKeyResendForbidden\(/.test(body);
        const direct = calls(method, sf).filter((c) => c.name === sendName).length;
        const directOk = name === "generate" ? direct === 1 : direct === 0;
        const ok = declScope === method && handed && gated && directOk && stream === "false";
        return { method: name, kind: ok ? "round-send" : "unknown", stream, line };
      });
    }
    const models = parse("packages/core/src/models.ts");
    const sites = responsesPostSites(models);
    const unknown = sites.filter((s) => s.kind === "unknown").map((s) => "models.ts:" + s.line + " in " + (s.method || "another class"));
    expect(unknown, "RULE_GAP Responses post() call site is neither stream()'s request nor an MCP approval round's send").toEqual([]);
    expect(sites.map((s) => s.method + ":" + s.kind + ":" + s.stream).sort(), "RULE_GAP Responses post() call sites changed")
      .toEqual(["generate:round-send:false", "stream:round-send:false", "stream:stream-primary:true"]);
    // The rule itself: an extra post() method and a round send without the resend gate are both reported.
    const synthetic = ts.createSourceFile("synthetic-models.ts", [
      "class StructuredResponsesProvider {",
      "  async generate(r) { let roundForbidden = false; const send = async (x) => { const posted = await this.post(r, false, c, h, m, x); roundForbidden = isOneKeyResendForbidden(posted.response); return posted; }; const first = await send(); return this.settleMcpApprovals(first, send, a, { resendForbidden: () => roundForbidden, assertTimeLeft: () => {} }); }",
      "  async *stream(r) { const { response } = await this.post(r, true, c, h, m); const send = async (x) => this.post(r, false, c, h, m, x); return this.settleMcpApprovals(f, send, a, { resendForbidden: () => false, assertTimeLeft: () => {} }); }",
      "  async refresh(r) { return this.post(r, false, c, h, m); }",
      "}"
    ].join("\n"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    expect(responsesPostSites(synthetic).filter((s) => s.kind === "unknown").map((s) => s.method + ":" + s.line)).toEqual(["stream:3", "refresh:4"]);
  });
});
