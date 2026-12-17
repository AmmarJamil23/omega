import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileLearningArtifactReviewStore,
  FileLearningRunbookStore,
  FileLearningSkillStore,
  LOAD_SKILL_TOOL_NAME,
  ToolRegistry,
  applyLearnedSkillsToAgentSpec,
  createLoadSkillTool,
  loadLearnedSkillSet,
  type AgentSpec,
} from "./index.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "omega-learned-skills-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("learned-skills-loader library API", () => {
  it("loads applied learned skills, applied runbooks, and SKILL.md folders while skipping unapplied records", async () => {
    const root = makeTempDir();
    const omegaDir = path.join(root, ".omega");
    mkdirSync(omegaDir, { recursive: true });

    const reviewStore = new FileLearningArtifactReviewStore(
      path.join(omegaDir, "learning-reviews.json"),
    );
    const skillStore = new FileLearningSkillStore(path.join(omegaDir, "learning-skills.json"));
    const runbookStore = new FileLearningRunbookStore(
      path.join(omegaDir, "learning-runbooks.json"),
    );

    const appliedSkillDraft = await reviewStore.enqueue({
      sourceMaterializationId: "mat-1",
      planId: "plan-1",
      agentId: "agent-1",
      learningItemId: "item-1",
      itemId: "plan-item-1",
      planItemKind: "skill_candidate",
      artifactKind: "skill_candidate",
      risk: "low",
      gates: ["review"],
      requiredBeforePromotion: false,
      payload: { skillName: "release-checklist" },
      evidenceRefs: ["ev-1"],
      tags: ["release"],
    });
    const appliedSkillReview = await reviewStore.review(appliedSkillDraft.id, {
      status: "applied",
      reviewerId: "rev-1",
    });
    const pendingSkillReview = await reviewStore.enqueue({
      sourceMaterializationId: "mat-2",
      planId: "plan-1",
      agentId: "agent-1",
      learningItemId: "item-2",
      itemId: "plan-item-2",
      planItemKind: "skill_candidate",
      artifactKind: "skill_candidate",
      risk: "low",
      gates: ["review"],
      requiredBeforePromotion: false,
      payload: { skillName: "draft-skill" },
      evidenceRefs: ["ev-2"],
      tags: ["draft"],
    });
    const appliedRunbookDraft = await reviewStore.enqueue({
      sourceMaterializationId: "mat-3",
      planId: "plan-1",
      agentId: "agent-1",
      learningItemId: "item-3",
      itemId: "plan-item-3",
      planItemKind: "runbook_entry",
      artifactKind: "runbook_entry",
      risk: "low",
      gates: ["review"],
      requiredBeforePromotion: false,
      payload: { heading: "incident-triage" },
      evidenceRefs: ["ev-3"],
      tags: ["ops"],
    });
    const appliedRunbookReview = await reviewStore.review(appliedRunbookDraft.id, {
      status: "applied",
      reviewerId: "rev-1",
    });

    await skillStore.save({
      sourceReviewId: appliedSkillReview.id,
      agentId: "agent-1",
      learningItemId: "item-1",
      skillName: "release-checklist",
      manifest: {
        name: "release-checklist",
        version: "1.0.0",
        description: "Verify build and tests before tagging a release.",
        instructions: "Run pnpm build and pnpm test before creating any tag.",
      },
      evidenceRefs: ["ev-1"],
      tags: ["release"],
    });
    await skillStore.save({
      sourceReviewId: pendingSkillReview.id,
      agentId: "agent-1",
      learningItemId: "item-2",
      skillName: "draft-skill",
      manifest: {
        name: "draft-skill",
        version: "1.0.0",
        description: "Not yet reviewed or applied.",
        instructions: "Wait for review.",
      },
      evidenceRefs: ["ev-2"],
      tags: ["draft"],
    });
    await runbookStore.save({
      sourceReviewId: appliedRunbookReview.id,
      agentId: "agent-1",
      learningItemId: "item-3",
      heading: "incident-triage",
      body: "Inspect trace logs and verify rollback target.",
      reviewCadence: ["weekly"],
      evidenceRefs: ["ev-3"],
      tags: ["ops"],
    });

    const skillDir = path.join(root, ".omega", "skills", "commit-style");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      [
        "---",
        "name: commit-style",
        "description: Write concise imperative commit titles.",
        "allowed-tools: shell",
        "---",
        "Keep commit subjects under 72 characters.",
      ].join("\n"),
      "utf8",
    );

    const set = await loadLearnedSkillSet({ workspaceRoot: root });
    expect(set.entries.map((e) => e.name)).toEqual([
      "release-checklist",
      "incident-triage",
      "commit-style",
    ]);
    expect(set.skipped.some((s) => s.name === "draft-skill")).toBe(true);
    expect(set.indexText).toContain("release-checklist");
    expect(set.indexText).toContain("incident-triage");
    expect(set.indexText).toContain("commit-style");
    expect(set.tools).toHaveLength(1);
    expect(set.tools[0]!.name).toBe(LOAD_SKILL_TOOL_NAME);
    expect(set.tools[0]!.annotations).toMatchObject({
      readOnly: true,
      destructive: false,
      openWorld: false,
      risk: "low",
      provenance: { kind: "local", source: "@omega/core/learned-skills-loader" },
    });

    const ctx = {
      runId: "run-1",
      traceId: "trace-1",
      agentId: "agent-1",
      toolCallId: "call-1",
    };
    const loadedSkill = (await set.tools[0]!.execute({ name: "release-checklist" }, ctx)) as Record<
      string,
      unknown
    >;
    expect(loadedSkill.ok).toBe(true);
    expect(loadedSkill.provenance).toBe("learned");
    expect(String(loadedSkill.content)).toContain("Run pnpm build");

    const loadedFile = (await set.tools[0]!.execute({ name: "commit-style" }, ctx)) as Record<
      string,
      unknown
    >;
    expect(loadedFile.ok).toBe(true);
    expect(String(loadedFile.content)).toContain("This skill is guidance only.");
    expect(loadedFile.ignoredPermissionKeys).toEqual(["allowed-tools"]);

    const unknown = (await set.tools[0]!.execute({ name: "draft-skill" }, ctx)) as Record<
      string,
      unknown
    >;
    expect(unknown.ok).toBe(false);
  });

  it("applies learned skills to an AgentSpec and registers load_skill in ToolRegistry", async () => {
    const root = makeTempDir();
    const skillDir = path.join(root, ".claude", "skills", "style-guide");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: style-guide\ndescription: Code formatting rules\n---\nPrefer pure helpers.",
      "utf8",
    );

    const tools = new ToolRegistry();
    const baseAgent: AgentSpec = {
      id: "assistant",
      name: "Assistant",
      instructions: "Help the user.",
      model: "mock",
      tools: [],
    };

    const { agent, skillSet } = await applyLearnedSkillsToAgentSpec(baseAgent, tools, {
      workspaceRoot: root,
    });
    expect(skillSet.entries).toHaveLength(1);
    expect(tools.get(LOAD_SKILL_TOOL_NAME)).toBeDefined();
    expect(agent.tools).toContain(LOAD_SKILL_TOOL_NAME);
    expect(agent.instructions).toContain("Help the user.");
    expect(agent.instructions).toContain("style-guide");
  });

  it("returns empty set when off, durable, or refused by admitTool, and truncates long bodies", async () => {
    const root = makeTempDir();
    const skillDir = path.join(root, ".omega", "skills", "big-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(path.join(skillDir, "SKILL.md"), "x".repeat(500), "utf8");

    expect((await loadLearnedSkillSet({ workspaceRoot: root, off: true })).entries).toHaveLength(0);
    expect(
      (await loadLearnedSkillSet({ workspaceRoot: root, durable: true })).entries,
    ).toHaveLength(0);
    expect(
      (await loadLearnedSkillSet({ workspaceRoot: root, admitTool: () => false })).entries,
    ).toHaveLength(0);

    const tool = createLoadSkillTool(
      [
        {
          name: "big",
          kind: "skill file",
          description: "Big",
          body: "a".repeat(200),
          source: "test",
        },
      ],
      { maxBodyChars: 50 },
    );
    const res = (await tool.execute(
      { name: "big" },
      { runId: "r", traceId: "t", agentId: "a", toolCallId: "c" },
    )) as Record<string, unknown>;
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    expect(String(res.content)).toContain("[Truncated at 50 characters.]");
  });
});
