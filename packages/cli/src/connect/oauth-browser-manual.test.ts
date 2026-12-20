import { describe, expect, it } from "vitest";
import { CONNECT_OAUTH_PROVIDERS } from "./providers.js";
import { runOAuthLogin } from "./oauth-flow.js";

const FAKE_KEY = "sk-or-v1-pasted-browser-code";

describe("browser OAuth manual fallback", () => {
  it("accepts a pasted final redirect URL and emits a copyable authorize link", async () => {
    let authorizeUrl = "";
    const messages: string[] = [];
    const result = await runOAuthLogin({
      provider: CONNECT_OAUTH_PROVIDERS.openrouter!,
      openBrowser: (url) => {
        authorizeUrl = url;
      },
      log: (line) => {
        messages.push(line);
      },
      prompt: async () => {
        const callback = new URL(new URL(authorizeUrl).searchParams.get("callback_url")!);
        callback.searchParams.set("code", "pasted-browser-code");
        return callback.toString();
      },
      fetch: (async () => Response.json({ key: FAKE_KEY })) as unknown as typeof fetch,
    });

    expect(messages[0]).toContain("\u001b]8;;");
    expect(messages[0]).toContain(authorizeUrl);
    expect(result.accessToken.reveal()).toBe(FAKE_KEY);

    await expect(
      runOAuthLogin({
        provider: CONNECT_OAUTH_PROVIDERS.openrouter!,
        openBrowser: () => undefined,
        prompt: async () => "code-without-state",
        fetch: (async () => Response.json({ key: FAKE_KEY })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/state mismatch/i);
  });
});
