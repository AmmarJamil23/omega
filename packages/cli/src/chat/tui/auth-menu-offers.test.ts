import { describe, expect, it } from "vitest";
import {
  OAUTH_PROVIDER_MENU_ENTRIES,
  oauthMethodToVendor,
  providerSignInMethods,
  vendorToOAuthMethod,
} from "./auth-menu-offers.js";

describe("Google Antigravity sign-in menu", () => {
  it("offers the official agy subscription route", () => {
    const entry = OAUTH_PROVIDER_MENU_ENTRIES.find(
      (candidate) => candidate.vendor === "antigravity",
    );
    expect(entry).toMatchObject({
      method: "oauth-antigravity",
      label: "Google Antigravity (subscription)",
    });
    expect(oauthMethodToVendor("oauth-antigravity")).toBe("antigravity");
    expect(providerSignInMethods("antigravity")[0]).toMatchObject({
      command: "omega auth login --antigravity --oauth",
    });
  });
});

describe("Azure CLI sign-in menu", () => {
  it("offers Azure OpenAI / AI Services through the official Azure CLI path", () => {
    expect(vendorToOAuthMethod("azure")).toBe("oauth-azure");
    expect(oauthMethodToVendor("oauth-azure")).toBe("azure");
    expect(OAUTH_PROVIDER_MENU_ENTRIES).toContainEqual(
      expect.objectContaining({
        vendor: "azure",
        method: "oauth-azure",
        label: "Azure OpenAI / AI Services (Azure CLI)",
      }),
    );
    expect(providerSignInMethods("azure")).toContainEqual(
      expect.objectContaining({
        kind: "oauth",
        command: "omega auth login --azure --reuse",
      }),
    );
  });
});
