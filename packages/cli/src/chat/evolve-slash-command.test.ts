import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileLearningArtifactReviewStore, type ProceduralPlaybook } from "@omega/core";
import { queueDistilledPlaybookSkillReviews } from "./evolve-slash-command.js";

const tempDirs: string[] = [];

function playbook(overrides: Partial<ProceduralPlaybook> = {}): ProceduralPlaybook {
  return {
    id: "pb_123456789abc",
    slug: "deploy-safely",
    title: "Deploy safely",
    description: "Deploy a change and verify the result.",
    triggerConditions: ["When deploying a change"],
    steps: ["Run the deployment", "Check the health endpoint"],
    pitfallsToAvoid: ["Avoid skipping verification"],
    verificationChecks: ["Run the health check"],
    provenanceEpisodeIds: ["episode-1"],
    fingerprint: "fingerprint-123",
    status: "candidate",
    confidence: 0.8,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    tags: ["omega:procedural-playbook"],
    ...overrides
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("queueDistilledPlaybookSkillReviews", () => {
  it("queues the rendered SKILL.md as a pending review and updates a same-slug review", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-evolve-reviews-"));
    tempDirs.push(workspace);

    const first = await queueDistilledPlaybookSkillReviews(workspace, "omega-chat", [playbook()]);
    expect(first.reviewIds).toHaveLength(1);

    const second = await queueDistilledPlaybookSkillReviews(workspace, "omega-chat", [
      playbook({
        description: "Deploy, verify, and record the result.",
        updatedAt: "2026-12-20T00:01:00.000Z"
      })
    ]);
    expect(second.reviewIds).toEqual(first.reviewIds);

    const reviewStore = new FileLearningArtifactReviewStore(path.join(workspace, ".omega", "learning-reviews.json"));
    const reviews = await reviewStore.list();
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.status).toBe("pending");
    expect(reviews[0]!.metadata?.["omegaPlaybookSlug"]).toBe("deploy-safely");
    expect(reviews[0]!.payload["instructions"]).toContain("name: deploy-safely");
    expect(reviews[0]!.payload["instructions"]).toContain("Deploy, verify, and record the result.");
    expect(await readFile(path.join(workspace, ".omega", "learning-reviews.json"), "utf8")).toContain("living-playbook");
  });
});
