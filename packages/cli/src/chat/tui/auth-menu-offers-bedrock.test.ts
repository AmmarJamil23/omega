import { describe, expect, it } from "vitest";
import { providerSignInMethods, vendorToOAuthMethod, oauthMethodToVendor, OAUTH_PROVIDER_MENU_ENTRIES } from "./auth-menu-offers.js";

describe("Amazon Bedrock sign-in menu", () => {
  it("offers the AWS profile / SSO method and maps it to bedrock", () => {
    expect(vendorToOAuthMethod("bedrock")).toBe("aws-profile-bedrock");
    expect(oauthMethodToVendor("aws-profile-bedrock")).toBe("bedrock");
    expect(providerSignInMethods("bedrock")).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "aws-profile", label: "AWS profile / SSO", command: "omega login bedrock --profile <name>" })
    ]));
    expect(OAUTH_PROVIDER_MENU_ENTRIES.find((entry) => entry.vendor === "bedrock")).toMatchObject({
      method: "aws-profile-bedrock",
      label: "Amazon Bedrock"
    });
  });
});
