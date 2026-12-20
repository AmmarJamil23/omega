import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { OmegaProviderStore } from "./provider-store.js";

describe("OmegaProviderStore quota cooldowns", () => {
  it("persists an account cooldown without changing its secret", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "omega-quota-"));
    try {
      const store = new OmegaProviderStore({ dir });
      const created = await store.addAccount({
        providerId: "openrouter",
        label: "primary",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-stays-private", "test") },
      });
      expect(await store.markQuotaExhausted(created.id, 123_456)).toBe(true);
      const view = await store.list();
      expect(view.accounts[0]).toMatchObject({ id: created.id, quotaExhaustedUntil: 123_456 });
      expect(await (await store.resolveSecret(created.id))?.kind).toBe("api-key");
      expect(
        (await store.resolveSecret(created.id))?.kind === "api-key" &&
          (
            (await store.resolveSecret(created.id)) as { kind: "api-key"; secret: RedactedSecret }
          ).secret.reveal(),
      ).toBe("sk-stays-private");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
