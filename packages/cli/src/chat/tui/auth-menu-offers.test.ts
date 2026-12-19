import { describe, expect, it } from "vitest";
import { OAUTH_PROVIDER_MENU_ENTRIES, oauthMethodToVendor, providerSignInMethods } from "./auth-menu-offers.js";

describe("Google Antigravity sign-in menu", () => {
  it("offers the official agy subscription route", () => {
    const entry = OAUTH_PROVIDER_MENU_ENTRIES.find((candidate) => candidate.vendor === "antigravity");
    expect(entry).toMatchObject({ method: "oauth-antigravity", label: "Google Antigravity (subscription)" });
    expect(oauthMethodToVendor("oauth-antigravity")).toBe("antigravity");
    expect(providerSignInMethods("antigravity")[0]).toMatchObject({
      command: "omega auth login --antigravity --oauth"
    });
  });
});
