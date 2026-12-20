import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { receiptCommand } from "./receipt-command.js";

describe("receipt CLI command", () => {
  it("writes a signed in-toto session receipt with changed files and session evidence", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omega-receipt-cli-"));
    const home = path.join(root, "omega-home");
    const events = path.join(root, "events.json");
    const mcp = path.join(root, "mcp.json");
    const skill = path.join(root, "SKILL.md");
    const output = path.join(root, "receipt.json");
    try {
      execFileSync("git", ["init", "-q"], { cwd: root });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
      await writeFile(path.join(root, "changed.txt"), "before\n", "utf8");
      execFileSync("git", ["add", "changed.txt"], { cwd: root });
      execFileSync("git", ["commit", "-qm", "initial"], { cwd: root });
      await writeFile(path.join(root, "changed.txt"), "after\n", "utf8");
      await writeFile(
        events,
        JSON.stringify({
          sessionId: "session-from-events",
          commands: [{ command: "omega chat", sandboxMode: "local", profile: "default" }],
          egressDecisions: [{ host: "api.example.com", port: 443, allowed: true }],
          approvalDecisions: [{ id: "approval-1", decision: "allow", action: "read" }],
          models: ["model-from-events"],
        }),
        "utf8",
      );
      await writeFile(mcp, '{"server":"filesystem"}\n', "utf8");
      await writeFile(skill, "# Review\n", "utf8");

      const outputChunks: string[] = [];
      const code = await receiptCommand(
        [
          "--last",
          "--out",
          output,
          "--events-file",
          events,
          "--mcp-file",
          mcp,
          "--skill-file",
          skill,
        ],
        {
          cwd: root,
          env: { ...process.env, OMEGA_HOME: home },
          stdout: {
            write: (chunk: string): void => {
              outputChunks.push(chunk);
            },
          },
        },
      );

      expect(code).toBe(0);
      expect(outputChunks.join("")).toContain("Public key fingerprint:");
      const receipt = JSON.parse(await readFile(output, "utf8")) as Record<string, any>;
      expect(receipt._type).toBe("https://in-toto.io/Statement/v1");
      expect(receipt.subject).toEqual(
        expect.arrayContaining([{ name: "changed.txt", digest: { sha256: expect.any(String) } }]),
      );
      expect(receipt.predicate).toMatchObject({
        sessionId: "session-from-events",
        commands: [{ command: "omega chat", sandboxMode: "local" }],
        egressDecisions: [{ host: "api.example.com", allowed: true }],
        approvalDecisions: [{ id: "approval-1", decision: "allow" }],
        models: ["model-from-events"],
      });
      expect(receipt.predicate.mcpServers).toHaveLength(1);
      expect(receipt.predicate.skills).toHaveLength(1);
      expect(receipt.signature.algorithm).toBe("ed25519");
      expect((await stat(path.join(home, "session-receipt-signing.key"))).mode & 0o077).toBe(0);

      const verifyChunks: string[] = [];
      expect(
        await receiptCommand(["verify", output], {
          cwd: root,
          stdout: {
            write: (chunk: string): void => {
              verifyChunks.push(chunk);
            },
          },
        }),
      ).toBe(0);
      expect(verifyChunks.join("")).toContain("Receipt verified");

      receipt.predicate.models = ["tampered"];
      await writeFile(output, `${JSON.stringify(receipt)}\n`, "utf8");
      expect(
        await receiptCommand(["verify", output], {
          cwd: root,
          stdout: { write: (): void => undefined },
        }),
      ).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
