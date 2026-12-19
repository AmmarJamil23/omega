import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { authCommand } from "./auth-command.js";

describe("Amazon Bedrock profile login", () => {
  it("stores only the profile selector after importing an AWS CLI fixture", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "omega-bedrock-"));
    try {
      const out: string[] = [];
      const code = await authCommand(["login", "--bedrock", "--profile", "sso"], {
        env: { ...process.env, OMEGA_HOME: home, OMEGA_TELEMETRY: "off" },
        stdout: { write: (value) => { out.push(value); return true; } },
        isTty: false,
        exportAwsProfileCredentials: async () => JSON.stringify({
          Version: 1,
          AccessKeyId: "AKIAFIXTURE",
          SecretAccessKey: "secret",
          Expiration: "2030-01-01T00:00:00Z"
        })
      });
      expect(code).toBe(0);
      const saved = JSON.parse(await readFile(path.join(home, "connect.json"), "utf8")) as {
        credentials: { bedrock: { secret: string; meta: { awsProfile: string } } }
      };
      expect(saved.credentials.bedrock.meta.awsProfile).toBe("sso");
      expect(saved.credentials.bedrock.secret).toBe("aws-profile");
      expect(JSON.stringify(saved)).not.toContain("AKIAFIXTURE");
      expect(out.join(" ")).toContain("Amazon Bedrock");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
