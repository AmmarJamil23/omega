import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { memorySessionHandoffStore } from "./chat/session-handoff.js";
import { InMemoryScheduledTaskStore } from "./chat/scheduler.js";
import { createScheduleDaemon } from "./schedule-daemon.js";

const T0 = 1_750_000_000_000;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("schedule daemon hosted handoffs", () => {
  it("claims and settles a hosted handoff through the daemon queue seam", async () => {
    const workspaceRoot = mkdtempSync(path.join(tmpdir(), "omega-schedule-hosted-handoff-"));
    roots.push(workspaceRoot);
    const env = {
      ...process.env,
      OMEGA_HOME: mkdtempSync(path.join(tmpdir(), "omega-schedule-home-")),
    };
    roots.push(env.OMEGA_HOME);
    const handoffStore = memorySessionHandoffStore({ env });
    const record = handoffStore.append({
      sessionId: "session-1",
      projectId: "project-1",
      instruction: "fix the parser",
      target: "hosted",
      turns: 1,
      transcriptDigest: "user: fix the parser",
    }).record;
    const fired: string[] = [];
    const daemon = createScheduleDaemon({
      workspaceRoot,
      now: () => T0,
      store: new InMemoryScheduledTaskStore(),
      surfaceAlive: () => false,
      runScheduledPrompt: async () => ({ status: "completed" }),
      handoffStore,
      fireHandoff: async (handoff) => {
        fired.push(handoff.id);
        return {
          status: "completed",
          runId: "hosted-run-1",
          artifact: { runId: "hosted-run-1", patchPath: ".omega/handoff-artifacts/one.patch" },
        };
      },
    });

    const receipt = await daemon.tick();

    expect(fired).toEqual([record.id]);
    expect(receipt.handoff).toMatchObject({ chainOk: true, drained: 1, completed: 1, failed: 0 });
    expect(handoffStore.load().records[0]).toMatchObject({
      status: "completed",
      runId: "hosted-run-1",
    });
  });
});
