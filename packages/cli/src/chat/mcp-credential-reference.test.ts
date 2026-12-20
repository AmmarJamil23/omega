import { describe, expect, it } from "vitest";
import {
  isMcpCredentialReference,
  mcpCredentialReference,
  resolveMcpCredentialMap,
  resolveMcpCredentialValue,
} from "./mcp-credential-reference.js";

describe("MCP credential references", () => {
  it("recognizes environment and secret-store references without revealing values", () => {
    expect(mcpCredentialReference("Bearer ${TOKEN}")).toEqual({
      kind: "environment",
      name: "TOKEN",
    });
    expect(mcpCredentialReference("secret:prod-token")).toEqual({
      kind: "secret-store",
      name: "prod-token",
    });
    expect(isMcpCredentialReference("literal-token")).toBe(false);
  });

  it("resolves ${VAR} from the shell and secret:NAME from the private store", () => {
    const lookup = (name: string) => (name === "stored" ? "from-store" : undefined);
    expect(resolveMcpCredentialValue("Bearer ${TOKEN}", { TOKEN: "from-shell" }, lookup)).toBe(
      "Bearer from-shell",
    );
    expect(resolveMcpCredentialValue("secret:stored", {}, lookup)).toBe("from-store");
    expect(resolveMcpCredentialValue("${MISSING}", {}, lookup)).toBeUndefined();
  });

  it("resolves maps at connect time and drops unavailable references", () => {
    expect(
      resolveMcpCredentialMap(
        { Authorization: "Bearer ${TOKEN}", "X-Missing": "secret:nope", "X-Mode": "fast" },
        { TOKEN: "shell-token" },
        () => undefined,
      ),
    ).toEqual({ Authorization: "Bearer shell-token", "X-Mode": "fast" });
  });
});
