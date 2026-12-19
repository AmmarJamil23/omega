import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAzureCliTokenCache, readAzureCliCredential, readAzureCliToken } from "./azure-cli.js";

describe("Azure CLI credential import", () => {
  afterEach(() => {
    clearAzureCliTokenCache();
    vi.restoreAllMocks();
  });

  it("requests the Cognitive Services scope and imports the token read-only", async () => {
    const calls: readonly string[][] = [];
    const run = vi.fn(async (args: readonly string[]) => {
      (calls as string[][]).push([...args]);
      return JSON.stringify({
        accessToken: "entra-access-token",
        expiresOn: "2030-01-01T00:00:00Z",
      });
    });
    const result = await readAzureCliCredential({
      env: { AZURE_OPENAI_RESOURCE: "my-resource" },
      run,
      now: () => Date.parse("2029-01-01T00:00:00Z"),
    });

    expect(result.ok).toBe(true);
    expect(result.origin).toContain("Azure CLI");
    expect(result.credential).toMatchObject({
      vendor: "azure",
      authMode: "oauth",
      source: "reuse",
      meta: { resourceName: "my-resource" },
    });
    expect(result.credential?.secret.reveal()).toBe("entra-access-token");
    expect(calls).toEqual([
      [
        "account",
        "get-access-token",
        "--scope",
        "https://cognitiveservices.azure.com/.default",
        "--output",
        "json",
      ],
    ]);
  });

  it("caches a token only while it has more than five minutes left", async () => {
    let now = Date.parse("2029-01-01T00:00:00Z");
    let calls = 0;
    const run = vi.fn(async () => {
      calls += 1;
      return JSON.stringify({ accessToken: `token-${calls}`, expires_on: now / 1000 + 600 });
    });
    const first = await readAzureCliToken({ run, now: () => now });
    const second = await readAzureCliToken({ run, now: () => now });
    expect(first.accessToken.reveal()).toBe("token-1");
    expect(second.accessToken.reveal()).toBe("token-1");
    expect(run).toHaveBeenCalledOnce();

    now += 301_000;
    const third = await readAzureCliToken({ run, now: () => now });
    expect(third.accessToken.reveal()).toBe("token-2");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("rejects an invalid resource name instead of constructing an unsafe endpoint", async () => {
    const run = vi.fn(async () =>
      JSON.stringify({ accessToken: "token", expires_on: 2_000_000_000 }),
    );
    const result = await readAzureCliCredential({
      env: { AZURE_OPENAI_RESOURCE: "bad/resource" },
      run,
    });
    expect(result.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(result.reason).toContain("resource");
  });
});
