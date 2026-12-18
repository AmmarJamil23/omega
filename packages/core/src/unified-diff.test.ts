import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { structuredUnifiedDiff, unifiedDiff } from "./unified-diff.js";
import type { CoreDiffReview, CoreReviewPart, CoreReviewRow, CoreReviewSource, CoreReviewSpan, UnifiedDiffOptions } from "./unified-diff.js";

describe("unifiedDiff (UI-G5 — edit tools emit a real diff)", () => {
  it("returns empty string when content is unchanged", () => {
    expect(unifiedDiff("a.ts", "x\ny\n", "x\ny\n")).toBe("");
  });

  it("emits a git-style edit diff with correct hunk numbers + ± lines", () => {
    const d = unifiedDiff("app.ts", "a\nb\nc\n", "a\nB\nc\n");
    expect(d).toContain("diff --git a/app.ts b/app.ts");
    expect(d).toContain("--- a/app.ts");
    expect(d).toContain("+++ b/app.ts");
    expect(d).toContain("@@ -1,3 +1,3 @@"); // 3 lines, middle changed, 3-line context spans the file
    expect(d).toContain("-b");
    expect(d).toContain("+B");
    expect(d).toContain(" a"); // context kept
  });

  it("marks a NEW file (old empty) as added, vs /dev/null", () => {
    const d = unifiedDiff("new.ts", "", "one\ntwo\n");
    expect(d).toContain("new file mode 100644");
    expect(d).toContain("--- /dev/null");
    expect(d).toContain("+++ b/new.ts");
    expect(d).toContain("@@ -0,0 +1,2 @@");
    expect(d).toContain("+one");
    expect(d).toContain("+two");
  });

  it("marks a DELETED file (new empty) vs /dev/null", () => {
    const d = unifiedDiff("gone.ts", "x\ny\n", "");
    expect(d).toContain("deleted file mode 100644");
    expect(d).toContain("+++ /dev/null");
    expect(d).toContain("@@ -1,2 +0,0 @@");
    expect(d).toContain("-x");
    expect(d).toContain("-y");
  });

  it("output shape satisfies the CLI's looksLikeDiff contract (a @@ hunk AND a ---/+++/diff --git header)", () => {
    const d = unifiedDiff("app.ts", "a\nb\n", "a\nc\n");
    expect(d.split("\n").some((l) => /^@@ -\d/.test(l))).toBe(true);
    expect(d.split("\n").some((l) => l.startsWith("--- ") || l.startsWith("+++ ") || l.startsWith("diff --git"))).toBe(true);
  });

  it("bails to empty string on a too-large file pair (no crash, caller falls back)", () => {
    const big = Array.from({ length: 1500 }, (_, i) => `l${i}`).join("\n");
    const big2 = big + "\nextra";
    // 1501 × 1502 > 1,000,000 cells → bail
    expect(unifiedDiff("big.ts", big, big2)).toBe("");
  });

  it("SC-005: emits '\\ No newline at end of file' so git apply -R / git apply round-trips no-newline files cleanly", () => {
    const cases: readonly [string, string, string][] = [
      ["missing-both", "line1\nalpha", "line1\nbeta"],
      ["added-nl", "line1\nalpha", "line1\nalpha\n"],
      ["removed-nl", "line1\nalpha\n", "line1\nalpha"],
      ["new-no-nl", "", "hello"],
      ["delete-no-nl", "hello", ""]
    ];
    const dir = mkdtempSync(path.join(tmpdir(), "omega-udiff-sc005-"));
    try {
      for (const [name, before, after] of cases) {
        const diff = unifiedDiff(`${name}.txt`, before, after);
        expect(diff, name).toContain("\\ No newline at end of file");
        const target = path.join(dir, `${name}.txt`);
        if (after.length > 0) writeFileSync(target, after, "utf8");
        execFileSync("git", ["apply", "-R", "--whitespace=nowarn", "-"], { cwd: dir, input: `${diff}\n`, encoding: "utf8" });
        if (before.length > 0) {
          expect(readFileSync(target, "utf8"), `${name} after reverse`).toBe(before);
        }
        execFileSync("git", ["apply", "--whitespace=nowarn", "-"], { cwd: dir, input: `${diff}\n`, encoding: "utf8" });
        if (after.length > 0) {
          expect(readFileSync(target, "utf8"), `${name} after forward`).toBe(after);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Test-only reference: the full-table implementation as it was before the common head/tail trim, copied with
// only the `old`/`OLD_` names, fewer comments and the BOM literal spelled "\uFEFF" changed. The trimmed
// implementation must match it byte for byte. The copy is frozen at the pre-trim formatter: an intended change to
// the output format of unified-diff.ts must be made here too, or these tests fail.
// ---------------------------------------------------------------------------------------------------------------

const OLD_MAX_LCS_CELLS = 1_000_000;
const OLD_MAX_REVIEW_UNITS = 1_000_000;
const OLD_MAX_REVIEW_LINES = 100_000;

type OldOp = { readonly kind: "eq" | "del" | "add"; readonly line: string };

function oldSplitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function oldDiffOps(a: readonly string[], b: readonly string[]): OldOp[] {
  const n = a.length;
  const m = b.length;
  // dp[i][j] = LCS length of a[i:] and b[j:].
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const ops: OldOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ kind: "eq", line: a[i]! }); i += 1; j += 1; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { ops.push({ kind: "del", line: a[i]! }); i += 1; }
    else { ops.push({ kind: "add", line: b[j]! }); j += 1; }
  }
  while (i < n) { ops.push({ kind: "del", line: a[i]! }); i += 1; }
  while (j < m) { ops.push({ kind: "add", line: b[j]! }); j += 1; }
  return ops;
}

function oldCompleteScalars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

function oldUnifiedDiff(filePath: string, oldText: string, newText: string, options: UnifiedDiffOptions = {}): string {
  if (oldText === newText) return "";
  const path = options.path ?? filePath;
  const ctx = options.context ?? 3;
  const a = oldSplitLines(oldText);
  const b = oldSplitLines(newText);
  let ops = a.length * b.length <= OLD_MAX_LCS_CELLS ? oldDiffOps(a, b) : undefined;
  if (ops === undefined) {
    const ranges = options.editRanges;
    if (!ranges?.length || ranges.length * (oldText.length + newText.length) * 4 > OLD_MAX_REVIEW_UNITS
      || a.length + b.length > OLD_MAX_REVIEW_LINES || /\r/u.test(oldText + newText) || !oldText.endsWith("\n") || !newText.endsWith("\n")
      || !Number.isSafeInteger(ctx) || ctx < 0 || !oldCompleteScalars(oldText) || !oldCompleteScalars(newText)) return "";
    const line = (text: string, offset: number): number => text.slice(0, offset).split("\n").length - 1;
    const windows: [number, number, number, number][] = [];
    for (const r of ranges) {
      if (r.length !== 4 || !r.every((v, k) => Number.isSafeInteger(v) && v >= 0 && v <= (k < 2 ? oldText : newText).length) || r[0] > r[1] || r[2] > r[3]) return "";
      const window: [number, number, number, number] = [line(oldText, r[0]), Math.min(a.length, line(oldText, r[1]) + 1), line(newText, r[2]), Math.min(b.length, line(newText, r[3]) + 1)];
      const last = windows[windows.length - 1];
      if (last && (window[0] < last[0] || window[2] < last[2])) return "";
      if (last && (window[0] <= last[1] || window[2] <= last[3])) { last[1] = Math.max(last[1], window[1]); last[3] = Math.max(last[3], window[3]); }
      else windows.push(window);
    }
    ops = [];
    let i = 0, j = 0, cells = 0;
    for (const [s, e, t, u] of [...windows, [a.length, a.length, b.length, b.length] as const]) {
      if (s < i || t < j || s - i !== t - j) return "";
      while (i < s) { if (a[i] !== b[j++]) return ""; ops.push({ kind: "eq", line: a[i++]! }); }
      cells += (e - s + 1) * (u - t + 1);
      if (cells > OLD_MAX_LCS_CELLS) return "";
      for (const op of oldDiffOps(a.slice(s, e), b.slice(t, u))) ops.push(op);
      i = e; j = u;
    }
  }
  const oldMissingNl = oldText.length > 0 && !oldText.endsWith("\n");
  const newMissingNl = newText.length > 0 && !newText.endsWith("\n");
  if (oldMissingNl || newMissingNl) {
    const normalized: OldOp[] = [];
    let oi = 0;
    let ni = 0;
    for (const op of ops) {
      if (op.kind === "eq") {
        const oldEndsWithoutNl = oi === a.length - 1 && oldMissingNl;
        const newEndsWithoutNl = ni === b.length - 1 && newMissingNl;
        if (oldEndsWithoutNl !== newEndsWithoutNl) {
          normalized.push({ kind: "del", line: op.line }, { kind: "add", line: op.line });
        } else {
          normalized.push(op);
        }
        oi += 1;
        ni += 1;
      } else {
        normalized.push(op);
        if (op.kind === "del") oi += 1;
        else ni += 1;
      }
    }
    ops = normalized;
  }
  const oldBefore = new Array<number>(ops.length + 1).fill(0);
  const newBefore = new Array<number>(ops.length + 1).fill(0);
  for (let k = 0; k < ops.length; k += 1) {
    oldBefore[k + 1] = oldBefore[k]! + (ops[k]!.kind !== "add" ? 1 : 0);
    newBefore[k + 1] = newBefore[k]! + (ops[k]!.kind !== "del" ? 1 : 0);
  }

  const hunks: { start: number; end: number }[] = [];
  for (let k = 0; k < ops.length; k += 1) {
    if (ops[k]!.kind === "eq") continue;
    const s = Math.max(0, k - ctx);
    const e = Math.min(ops.length - 1, k + ctx);
    const last = hunks[hunks.length - 1];
    if (last !== undefined && s <= last.end + 1) last.end = Math.max(last.end, e);
    else hunks.push({ start: s, end: e });
  }
  if (hunks.length === 0) return "";

  const isNew = a.length === 0;
  const isDeleted = b.length === 0;
  const lines: string[] = [`diff --git a/${path} b/${path}`];
  if (isNew) lines.push("new file mode 100644");
  else if (isDeleted) lines.push("deleted file mode 100644");
  lines.push(isNew ? "--- /dev/null" : `--- a/${path}`);
  lines.push(isDeleted ? "+++ /dev/null" : `+++ b/${path}`);

  for (const h of hunks) {
    const oldCount = oldBefore[h.end + 1]! - oldBefore[h.start]!;
    const newCount = newBefore[h.end + 1]! - newBefore[h.start]!;
    const oldStart = oldCount === 0 ? oldBefore[h.start]! : oldBefore[h.start]! + 1;
    const newStart = newCount === 0 ? newBefore[h.start]! : newBefore[h.start]! + 1;
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (let k = h.start; k <= h.end; k += 1) {
      const op = ops[k]!;
      lines.push(`${op.kind === "add" ? "+" : op.kind === "del" ? "-" : " "}${op.line}`);
      const isLastOld = op.kind !== "add" && oldBefore[k + 1] === a.length && oldMissingNl;
      const isLastNew = op.kind !== "del" && newBefore[k + 1] === b.length && newMissingNl;
      if ((op.kind === "del" && isLastOld) || (op.kind === "add" && isLastNew) || (op.kind === "eq" && isLastOld && isLastNew)) {
        lines.push("\\ No newline at end of file");
      }
    }
  }
  return lines.join("\n");
}

function oldReviewLineSpans(text: string, fieldId: string, lines: readonly string[]): CoreReviewSpan[] {
  let cursor = 0;
  return lines.map((line) => {
    const start = cursor;
    cursor += line.length;
    if (text[cursor] === "\n") cursor += 1;
    return { fieldId, start, end: cursor };
  });
}

function oldStructuredUnifiedDiff(filePath: string, oldText: string, newText: string, options: UnifiedDiffOptions = {}): CoreDiffReview {
  const sources: CoreReviewSource[] = [
    { fieldId: "f0", original: filePath, role: "path" },
    { fieldId: "f1", original: oldText, role: "before" },
    { fieldId: "f2", original: newText, role: "after" }
  ];
  const unavailable = (reason: Extract<CoreDiffReview, { status: "unavailable" }>["reason"]): CoreDiffReview => ({ status: "unavailable", reason, sources });
  try {
    const path = options.path ?? filePath;
    const pathId = options.path === undefined ? "f0" : "f3";
    if (pathId === "f3") sources.push({ fieldId: pathId, original: path, role: "path" });
    const ctx = options.context ?? 3;
    if (!Number.isSafeInteger(ctx) || ctx < 0 || sources.some((s) => !oldCompleteScalars(s.original))) return unavailable("invalid-input");
    if (sources.reduce((sum, s) => sum + s.original.length, 0) > OLD_MAX_REVIEW_UNITS) return unavailable("budget");
    if (oldText === newText) return { status: "unchanged", document: { sources, rows: [], required: [] } };
    const a = oldSplitLines(oldText), b = oldSplitLines(newText);
    if ((a.length + 1) * (b.length + 1) > OLD_MAX_LCS_CELLS || a.length + b.length > OLD_MAX_REVIEW_LINES) return unavailable("budget");
    if ((oldText.length > 0 && newText.length > 0 && oldText.endsWith("\n") !== newText.endsWith("\n"))
      || oldText.startsWith("\uFEFF") !== newText.startsWith("\uFEFF")
      || (a.length === 0 && b.every((line) => line.length === 0))
      || (b.length === 0 && a.every((line) => line.length === 0))) return unavailable("unrepresented-change");

    const before = oldReviewLineSpans(oldText, "f1", a), after = oldReviewLineSpans(newText, "f2", b);
    const ops = oldDiffOps(a, b);
    const oldBefore = [0], newBefore = [0];
    const spans: CoreReviewSpan[] = [];
    for (const op of ops) {
      const i = oldBefore[oldBefore.length - 1]!, j = newBefore[newBefore.length - 1]!;
      const span = op.kind === "add" ? after[j] : before[i];
      if (span === undefined) return unavailable("source-map");
      const original = op.kind === "add" ? newText : oldText;
      const payload = original.slice(span.start, span.end);
      if (payload.replace(/\n$/u, "") !== op.line) return unavailable("source-map");
      if (op.kind === "eq") {
        const other = after[j];
        if (other === undefined) return unavailable("source-map");
        if (payload !== newText.slice(other.start, other.end)) return unavailable("unrepresented-change");
      }
      spans.push(span);
      oldBefore.push(i + (op.kind !== "add" ? 1 : 0));
      newBefore.push(j + (op.kind !== "del" ? 1 : 0));
    }
    if (oldBefore[ops.length] !== a.length || newBefore[ops.length] !== b.length
      || (before[before.length - 1]?.end ?? 0) !== oldText.length
      || (after[after.length - 1]?.end ?? 0) !== newText.length) return unavailable("source-map");

    const hunks: { start: number; end: number }[] = [];
    for (let k = 0; k < ops.length; k += 1) {
      if (ops[k]!.kind === "eq") continue;
      const start = Math.max(0, k - ctx), end = Math.min(ops.length - 1, k + ctx);
      const last = hunks[hunks.length - 1];
      if (last !== undefined && start <= last.end + 1) last.end = Math.max(last.end, end);
      else hunks.push({ start, end });
    }
    if (hunks.length === 0) return unavailable("unrepresented-change");
    const rows: CoreReviewRow[] = [];
    const required: CoreReviewSpan[] = [];
    const literal = (text: string): CoreReviewPart => ({ kind: "literal", text });
    const source = (span: CoreReviewSpan): CoreReviewPart => ({ kind: "source", span, quote: "none" });
    const row = (kind: CoreReviewRow["kind"], parts: CoreReviewPart[], needed: boolean): void => {
      rows.push({ rowId: `r${rows.length}`, kind, parts, required: needed });
    };
    const pathSpan = { fieldId: pathId, start: 0, end: path.length };
    required.push(pathSpan);
    row("header", [literal("diff --git a/"), source(pathSpan), literal(" b/"), source(pathSpan)], true);
    if (a.length === 0) row("header", [literal("new file mode 100644")], true);
    else if (b.length === 0) row("header", [literal("deleted file mode 100644")], true);
    row("header", a.length === 0 ? [literal("--- /dev/null")] : [literal("--- a/"), source(pathSpan)], true);
    row("header", b.length === 0 ? [literal("+++ /dev/null")] : [literal("+++ b/"), source(pathSpan)], true);
    const oldMissingNl = oldText.length > 0 && !oldText.endsWith("\n");
    const newMissingNl = newText.length > 0 && !newText.endsWith("\n");
    const represented = new Set<number>();
    for (const h of hunks) {
      const oldCount = oldBefore[h.end + 1]! - oldBefore[h.start]!;
      const newCount = newBefore[h.end + 1]! - newBefore[h.start]!;
      const oldStart = oldBefore[h.start]! + (oldCount === 0 ? 0 : 1);
      const newStart = newBefore[h.start]! + (newCount === 0 ? 0 : 1);
      row("hunk", [literal(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)], true);
      for (let k = h.start; k <= h.end; k += 1) {
        const op = ops[k]!, span = spans[k]!;
        const needed = op.kind !== "eq";
        row(op.kind === "eq" ? "context" : op.kind, [literal(op.kind === "add" ? "+" : op.kind === "del" ? "-" : " "), source(span)], needed);
        if (needed) { required.push(span); represented.add(k); }
        const isLastOld = op.kind !== "add" && oldBefore[k + 1] === a.length && oldMissingNl;
        const isLastNew = op.kind !== "del" && newBefore[k + 1] === b.length && newMissingNl;
        if ((op.kind === "del" && isLastOld) || (op.kind === "add" && isLastNew) || (op.kind === "eq" && isLastOld && isLastNew)) {
          row("diagnostic", [literal("\\ No newline at end of file")], false);
        }
      }
    }
    if (ops.some((op, k) => op.kind !== "eq" && !represented.has(k))) return unavailable("unrepresented-change");
    return { status: "complete", document: { sources, rows, required } };
  } catch {
    return unavailable("source-map");
  }
}

// --- Case generation -------------------------------------------------------------------------------------------

/** Deterministic PRNG (mulberry32) so every CI run checks the same cases. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every line array of length 0..maxLength over `alphabet`. */
function allLineArrays(alphabet: readonly string[], maxLength: number): string[][] {
  const out: string[][] = [[]];
  let frontier: string[][] = [[]];
  for (let length = 1; length <= maxLength; length += 1) {
    const next: string[][] = [];
    for (const prefix of frontier) for (const line of alphabet) next.push([...prefix, line]);
    out.push(...next);
    frontier = next;
  }
  return out;
}

type Encode = (lines: readonly string[]) => string;
const lf: Encode = (lines) => lines.map((line) => `${line}\n`).join("");
const lfNoEol: Encode = (lines) => lines.join("\n");
const crlf: Encode = (lines) => lines.map((line) => `${line}\r\n`).join("");
const crlfNoEol: Encode = (lines) => lines.join("\r\n");
/** [old encoding, new encoding]: trailing newline on both, neither, either one, and CRLF. */
const ENCODINGS: readonly (readonly [Encode, Encode])[] = [
  [lf, lf], [lfNoEol, lfNoEol], [lf, lfNoEol], [lfNoEol, lf], [crlf, crlf], [crlfNoEol, crlfNoEol], [crlf, lf]
];

type LinePair = readonly [readonly string[], readonly string[]];

function pairsOf(arrays: readonly string[][]): LinePair[] {
  const pairs: LinePair[] = [];
  for (const before of arrays) for (const after of arrays) pairs.push([before, after]);
  return pairs;
}

/** Identical, append, prepend, middle replace, delete, insert, two separate edits and unrelated files. */
function mutatedPairs(seed: number, count: number, maxLines: number, alphabet: readonly string[]): LinePair[] {
  const rand = seeded(seed);
  const upTo = (max: number): number => Math.floor(rand() * (max + 1));
  const randomLines = (length: number): string[] => Array.from({ length }, () => alphabet[upTo(alphabet.length - 1)]!);
  const pairs: LinePair[] = [];
  for (let k = 0; k < count; k += 1) {
    const before = randomLines(upTo(maxLines));
    const at = upTo(before.length);
    const to = at + upTo(Math.min(5, before.length - at));
    const kind = k % 8;
    let after: string[];
    if (kind === 0) after = [...before];
    else if (kind === 1) after = [...before, ...randomLines(1 + upTo(4))];
    else if (kind === 2) after = [...randomLines(1 + upTo(4)), ...before];
    else if (kind === 3) after = [...before.slice(0, at), ...randomLines(1 + upTo(3)), ...before.slice(to)];
    else if (kind === 4) after = [...before.slice(0, at), ...before.slice(to)];
    else if (kind === 5) after = [...before.slice(0, at), ...randomLines(1 + upTo(3)), ...before.slice(at)];
    else if (kind === 6) {
      const second = upTo(before.length);
      after = before.map((line, index) => (index === at || index === second ? `${line}!` : line));
    } else after = randomLines(upTo(maxLines));
    pairs.push([before, after]);
  }
  return pairs;
}

/** Diffs every pair under every encoding and context with both implementations; returns the first differences. */
function differences(pairs: readonly LinePair[], contexts: readonly number[] = [0, 1, 3]): string[] {
  const found: string[] = [];
  for (const [beforeLines, afterLines] of pairs) {
    for (const [encodeOld, encodeNew] of ENCODINGS) {
      const before = encodeOld(beforeLines);
      const after = encodeNew(afterLines);
      for (const context of contexts) {
        const options: UnifiedDiffOptions = { context };
        if (unifiedDiff("f.ts", before, after, options) !== oldUnifiedDiff("f.ts", before, after, options)) {
          found.push(`unifiedDiff ${JSON.stringify({ before, after, context })}`);
        }
        if (!isDeepStrictEqual(structuredUnifiedDiff("f.ts", before, after, options), oldStructuredUnifiedDiff("f.ts", before, after, options))) {
          found.push(`structuredUnifiedDiff ${JSON.stringify({ before, after, context })}`);
        }
        if (found.length >= 10) return found;
      }
    }
  }
  return found;
}

describe("unifiedDiff head/tail trim matches the full-table reference byte for byte", () => {
  it("keeps the full-table choice when the tail could match an earlier equal line", () => {
    // Trimming the common tail and appending it as context would give "-a +b +x  x"; the full table gives "-a +b  x +x".
    const expected = "diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,2 +1,3 @@\n-a\n+b\n x\n+x";
    expect(oldUnifiedDiff("f.ts", "a\nx\n", "b\nx\nx\n")).toBe(expected);
    expect(unifiedDiff("f.ts", "a\nx\n", "b\nx\nx\n")).toBe(expected);
    expect(unifiedDiff("f.ts", "a\nx\nx\n", "b\nx\n")).toBe(oldUnifiedDiff("f.ts", "a\nx\nx\n", "b\nx\n"));
    expect(unifiedDiff("f.ts", "}\n}\n", "x\n}\n}\n}\n")).toBe(oldUnifiedDiff("f.ts", "}\n}\n", "x\n}\n}\n}\n"));
  });

  it("matches on every pair of line arrays up to length 5 over two lines", () => {
    expect(differences(pairsOf(allLineArrays(["a", "b"], 5)))).toEqual([]);
  }, 120_000);

  it("matches on every pair of line arrays up to length 3 over three lines, one of them blank", () => {
    expect(differences(pairsOf(allLineArrays(["a", "b", ""], 3)))).toEqual([]);
  }, 120_000);

  it("matches on identical files, empty files, appends, prepends and middle edits with repeated lines", () => {
    const repeated = ["}", "", "  return x;", "{", "x"];
    expect(differences(mutatedPairs(2788, 400, 30, repeated))).toEqual([]);
    expect(differences([[[], []], [[], [""]], [[""], []], [[""], [""]], [["a"], ["a"]]])).toEqual([]);
  }, 120_000);

  it("matches on 200-line files, with mostly distinct lines and with few repeated lines", () => {
    const distinct = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    expect(differences(mutatedPairs(1059, 64, 200, distinct), [3])).toEqual([]);
    expect(differences(mutatedPairs(643, 64, 200, [...distinct.slice(0, 4), "}", ""]), [3])).toEqual([]);
  }, 120_000);

  it("matches on the editRanges fallback past the table cap", () => {
    const lines = Array.from({ length: 1100 }, (_, index) => (index % 7 === 0 ? "}" : `line ${index}`));
    const before = lf(lines);
    // [first replaced line, replaced line count, replacement]. The last case's window is lines 497-504, which start
    // and end with "}", and its replacement repeats "}" at both ends and inside.
    const cases: readonly (readonly [number, number, readonly string[]])[] = [
      [500, 1, ["changed"]], [497, 1, ["}", "}", "line 500"]], [0, 1, ["first"]], [1099, 1, ["}", "last"]],
      [497, 8, ["}", "}", "line 498", "changed", "}", "}"]]
    ];
    for (const [index, count, replacement] of cases) {
      const after = lf([...lines.slice(0, index), ...replacement, ...lines.slice(index + count)]);
      const start = lf(lines.slice(0, index)).length;
      const editRanges = [[start, start + lines.slice(index, index + count).join("\n").length, start, start + replacement.join("\n").length]] as const;
      for (const context of [0, 3]) {
        const options: UnifiedDiffOptions = { context, editRanges };
        const prior = oldUnifiedDiff("big.ts", before, after, options);
        expect(prior).not.toBe("");
        expect(unifiedDiff("big.ts", before, after, options)).toBe(prior);
      }
    }
  }, 120_000);
});
