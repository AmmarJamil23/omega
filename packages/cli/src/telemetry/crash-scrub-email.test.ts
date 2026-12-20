import { describe, expect, it } from "vitest";
import { scrubCrashText } from "./crash-scrub.js";

describe("crash scrubbing of email addresses", () => {
  it("still redacts ordinary email addresses", () => {
    expect(scrubCrashText("contact alice.smith+test@example.com for help")).toBe(
      "contact <email> for help",
    );
  });

  it("does not backtrack over a 64 KB run of letters", () => {
    const input = "a".repeat(64 * 1024);
    const startedAt = performance.now();
    const output = scrubCrashText(input);
    const elapsedMs = performance.now() - startedAt;

    expect(output).toBe(input);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
