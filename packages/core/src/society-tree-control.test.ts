import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMockDecompositionProvider,
  createSocietyTreeControl,
  runSocietyTree,
  type Charter,
} from "./society-tree.js";

const candidates = [
  { id: "researcher", name: "Researcher", capabilities: "research inspect" },
  { id: "implementer", name: "Implementer", capabilities: "implement" },
  { id: "critic", name: "Critic", capabilities: "review" },
];

const charter: Charter = {
  goal: "Complete the society control exercise",
  successCriteria: ["Every member task completes"],
  budget: { steps: 3, depthRemaining: 0 },
  authorityScope: ["inspect", "implement", "review"],
};

const sequentialPlan = createMockDecompositionProvider([
  {
    id: "first",
    objective: "Inspect the first part",
    role: "researcher",
    dependsOn: [],
    successCriterion: "First part is inspected",
  },
  {
    id: "second",
    objective: "Implement the second part",
    role: "implementer",
    dependsOn: ["first"],
    successCriterion: "Second part is implemented",
  },
]);

const parallelPlan = createMockDecompositionProvider([
  {
    id: "first",
    objective: "Inspect the first part",
    role: "researcher",
    dependsOn: [],
    successCriterion: "First part is inspected",
  },
  {
    id: "second",
    objective: "Implement the second part",
    role: "implementer",
    dependsOn: [],
    successCriterion: "Second part is implemented",
  },
]);

const taskId = (index: number): string => `control-run:member-task:${index}`;

afterEach(() => vi.useRealTimers());

describe("society tree member control", () => {
  it("pauses the next member task until it is resumed", async () => {
    const control = createSocietyTreeControl();
    const calls: string[] = [];
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });

    const pending = runSocietyTree(
      charter,
      candidates,
      { societyId: "control-run" },
      {
        runId: "control-run",
        control,
        maxWallClockMs: 30_000,
        beforeMemberTask: (input) => {
          if (input.subtaskId === "first")
            control.pause(taskId(2), "inspect before implementation");
        },
        runtimeOptions: {
          roleSource: "fixed",
          decompositionProvider: sequentialPlan,
          workerExecutor: async (input) => {
            calls.push(input.subtaskId);
            firstStarted();
            return `${input.subtaskId} complete`;
          },
        },
      },
    );

    await started;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["first"]);
    control.resume(taskId(2));
    await pending;
    expect(calls).toEqual(["first", "second"]);
  });

  it("holds new admissions while an already-running member finishes", async () => {
    const control = createSocietyTreeControl();
    const calls: string[] = [];
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });

    const pending = runSocietyTree(
      charter,
      candidates,
      { societyId: "control-run" },
      {
        runId: "control-run",
        control,
        maxWallClockMs: 30_000,
        runtimeOptions: {
          roleSource: "fixed",
          decompositionProvider: sequentialPlan,
          workerExecutor: async (input) => {
            calls.push(input.subtaskId);
            if (input.subtaskId === "first") {
              control.hold("review the first result");
              firstStarted();
            }
            return `${input.subtaskId} complete`;
          },
        },
      },
    );

    await started;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["first"]);
    control.release();
    await pending;
    expect(calls).toEqual(["first", "second"]);
  });

  it("stops one member while its sibling completes", async () => {
    const control = createSocietyTreeControl();
    const calls: string[] = [];
    let bothStarted!: () => void;
    let startedCount = 0;
    const started = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });
    let releaseSibling!: () => void;
    const siblingRelease = new Promise<string>((resolve) => {
      releaseSibling = () => resolve("second complete");
    });

    const pending = runSocietyTree(
      charter,
      candidates,
      { societyId: "control-run" },
      {
        runId: "control-run",
        control,
        maxWallClockMs: 30_000,
        runtimeOptions: {
          roleSource: "fixed",
          decompositionProvider: parallelPlan,
          maxConcurrentSubtasks: 2,
          workerExecutor: async (input) => {
            calls.push(input.subtaskId);
            startedCount += 1;
            if (startedCount === 2) bothStarted();
            if (input.subtaskId === "first") {
              return new Promise<never>((_resolve, reject) => {
                input.signal?.addEventListener(
                  "abort",
                  () => {
                    const error = new Error("member stopped");
                    error.name = "AbortError";
                    reject(error);
                  },
                  { once: true },
                );
              });
            }
            return siblingRelease;
          },
        },
      },
    );

    await started;
    control.stop(taskId(1), "member exceeded its budget");
    releaseSibling();
    const result = await pending;
    const completed = result.events.filter((event) => event.kind === "agent.task.completed");
    expect(calls).toEqual(["first", "second"]);
    expect(
      completed.some(
        (event) => event.metadata?.["subtaskId"] === "first" && event.metadata?.["ok"] === false,
      ),
    ).toBe(true);
    expect(
      completed.some(
        (event) => event.metadata?.["subtaskId"] === "second" && event.metadata?.["ok"] === true,
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (event) => event.kind === "agent.control" && event.metadata?.["action"] === "stopping",
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (event) => event.kind === "agent.control" && event.metadata?.["action"] === "stopped",
      ),
    ).toBe(true);
    const delegated = result.events.find(
      (event) => event.kind === "agent.task.delegated" && event.metadata?.["subtaskId"] === "first",
    );
    const stopped = result.events.find(
      (event) => event.kind === "agent.control" && event.metadata?.["action"] === "stopped",
    );
    expect(stopped?.metadata).toMatchObject({
      taskId: taskId(1),
      subtaskId: "first",
      memberId: delegated?.metadata?.["memberId"],
      reason: "member exceeded its budget",
    });
  });

  it("answers not_running for a steer to a member that is not running", async () => {
    const control = createSocietyTreeControl();
    await expect(control.steer(taskId(9), "look at the tests first")).resolves.toEqual({
      status: "not_running",
      runId: taskId(9),
    });
  });

  it("emits abandoned when a member ignores its abort grace period", async () => {
    vi.useFakeTimers();
    const control = createSocietyTreeControl();
    let started!: () => void;
    const memberStarted = new Promise<void>((resolve) => {
      started = resolve;
    });

    const pending = runSocietyTree(
      charter,
      candidates,
      { societyId: "control-run" },
      {
        runId: "control-run",
        control,
        maxWallClockMs: 30_000,
        runtimeOptions: {
          roleSource: "fixed",
          decompositionProvider: createMockDecompositionProvider([
            {
              id: "first",
              objective: "Inspect the first part",
              role: "researcher",
              dependsOn: [],
              successCriterion: "First part is inspected",
            },
          ]),
          termination: { perSubtaskMs: 25 },
          workerExecutor: async () => {
            started();
            return new Promise<string>(() => {
              /* deliberately ignore abort */
            });
          },
        },
      },
    );

    await started;
    await vi.advanceTimersByTimeAsync(10_100);
    const result = await pending;
    expect(
      result.events.some(
        (event) => event.kind === "agent.control" && event.metadata?.["action"] === "abandoned",
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (event) => event.kind === "agent.control" && event.metadata?.["action"] === "stopped",
      ),
    ).toBe(false);
  });
});
