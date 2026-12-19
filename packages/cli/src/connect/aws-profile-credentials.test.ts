import { describe, expect, it } from "vitest";
import { awsProfileCredentialProvider, parseAwsExportCredentials } from "./aws-profile-credentials.js";

describe("AWS profile credentials", () => {
  it("parses the AWS CLI process fixture and preserves the session token", () => {
    expect(parseAwsExportCredentials(JSON.stringify({
      Version: 1,
      AccessKeyId: "AKIAFIXTURE",
      SecretAccessKey: "secret",
      SessionToken: "session",
      Expiration: "2030-01-01T00:00:00Z"
    }), () => Date.parse("2029-01-01T00:00:00Z"))).toEqual({
      accessKeyId: "AKIAFIXTURE",
      secretAccessKey: "secret",
      sessionToken: "session",
      expiresAt: Date.parse("2030-01-01T00:00:00Z")
    });
  });

  it("runs export once, then refreshes after Expiration", async () => {
    let now = Date.parse("2029-01-01T00:00:00Z");
    let calls = 0;
    const provider = awsProfileCredentialProvider("sso", {
      env: { PATH: "/bin" },
      now: () => now,
      run: async (profile) => {
        calls += 1;
        return JSON.stringify({
          Version: 1,
          AccessKeyId: `AKIA${profile}${calls}`,
          SecretAccessKey: "secret",
          Expiration: new Date(now + 60_000).toISOString()
        });
      }
    });
    expect((await provider()).accessKeyId).toBe("AKIAsso1");
    expect((await provider()).accessKeyId).toBe("AKIAsso1");
    expect(calls).toBe(1);
    now += 60_000;
    expect((await provider()).accessKeyId).toBe("AKIAsso2");
    expect(calls).toBe(2);
  });
});
