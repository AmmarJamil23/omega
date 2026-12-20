/** The swarm-wide no-progress alarm holds the existing admission seam fail-closed. */
import { describe, expect, it } from "vitest";
import {
  createMockDecompositionProvider,
  createSocietyTreeControl,
  runSocietyTree,
  type Charter,
} from "./society-tree.js";

const charter: Charter = {
  goal: "Inspect the evidence",
  successCriteria: ["inspected"],
  budget: { steps: 1, depthRemaining: 0 },
  authorityScope: ["inspect"],
};

const candidates = [{ id: "worker", name: "Worker", capabilities: "inspect" }];

it("does not admit new work while the swarm control seam is held", async () => {
  const control = createSocietyTreeControl();
  control.hold("no member made progress for 10 minutes");
  let beforeMemberTaskCalls = 0;

  const result = await runSocietyTree(
    charter,
    candidates,
    {},
    {
      control,
      beforeMemberTask: () => {
        beforeMemberTaskCalls += 1;
      },
      runtimeOptions: {
        decompositionProvider: createMockDecompositionProvider([
          {
            id: "inspect",
            objective: "Inspect evidence",
            role: "researcher",
            dependsOn: [],
            successCriterion: "inspected",
          },
        ]),
      },
    },
  );

  expect(control.getWorkBlockReason()).toBe("swarm held: no member made progress for 10 minutes");
  expect(beforeMemberTaskCalls).toBe(0);
  expect(result.rootResult.terminationReason).toContain(
    "swarm held: no member made progress for 10 minutes",
  );
});

describe("SocietyTreeControl watchdog contract", () => {
  it("releases admission after the hold is released", () => {
    const control = createSocietyTreeControl();
    control.hold("watchdog");
    expect(control.getWorkBlockReason()).toContain("swarm held");
    control.release("operator resumed the swarm");
    expect(control.getWorkBlockReason()).toBeUndefined();
  });
});
