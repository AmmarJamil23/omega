import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDurableSociety, readSocietyLedger } from "../runtime/society-persistence.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("durable society snapshot scaling", () => {
  it("keeps snapshot size constant and per-move latency flat across 3,000 finished work items while preserving crash recovery", () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-society-scale-"));
    roots.push(root);
    const ledgerPath = path.join(root, "society.jsonl");
    const snapshotPath = path.join(root, "society.json");

    const society = loadDurableSociety({ societyId: "scale-soc", ledgerPath, snapshotPath });
    society.scaleUp(100);

    const runBlock = (start: number, count: number): number => {
      const t0 = performance.now();
      for (let i = start; i < start + count; i += 1) {
        const workId = "w-" + i;
        const assignment = society.assign({ id: workId, kind: "task", description: "item " + i });
        society.acceptAssignment(assignment.workItem.id);
        society.startAssignment(assignment.workItem.id);
        society.completeAssignment(assignment.workItem.id);
      }
      return (performance.now() - t0) / (count * 4);
    };

    const msPerMove500 = runBlock(0, 500);
    const snapshotSize500 = statSync(snapshotPath).size;

    runBlock(500, 2000);

    const msPerMove3000 = runBlock(2500, 500);
    const snapshotSize3000 = statSync(snapshotPath).size;

    // Snapshot size does not grow with finished work (within small byte jitter for timestamps/ids).
    expect(snapshotSize3000).toBeLessThanOrEqual(snapshotSize500 + 1024);
    // Per-move latency at 3,000 items stays flat (within 2x of 500 items, with floor for fast disks).
    expect(msPerMove3000).toBeLessThanOrEqual(Math.max(msPerMove500 * 2, msPerMove500 + 1.0));

    // Leave one open assignment and verify crash recovery restores live state and full ledger.
    const open = society.assign({ id: "w-open", kind: "task", description: "still open" });
    society.acceptAssignment(open.workItem.id);

    const recovered = loadDurableSociety({ societyId: "scale-soc", ledgerPath, snapshotPath });
    expect(recovered.listMembers().length).toBe(100);
    const openAssignments = recovered.listAssignments({ status: "accepted" });
    expect(openAssignments.map((a) => a.workItem.id)).toEqual(["w-open"]);
    expect(recovered.getLedger().length).toBe(readSocietyLedger(ledgerPath).length);
  }, 60_000);
});
