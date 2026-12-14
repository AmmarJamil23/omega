import { afterEach, describe, expect, it, vi } from "vitest";

// Review of PR #92: when the network-namespace probe failed, network "none" and "egress" used to fall back
// to Landlock and report enforcement "enforced". Landlock's network rules cover only TCP bind and connect,
// so UDP and abstract Unix sockets stayed open while the plan claimed enforcement. A host where the
// namespace probe fails must refuse, whatever Landlock ABI it has.

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    // No `unshare` anywhere: the real namespace probes fail without running anything.
    accessSync: (file: import("node:fs").PathLike, mode?: number) => {
      if (String(file).endsWith("/unshare")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return actual.accessSync(file, mode);
    }
  };
});

vi.mock("./sandbox-linux-landlock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sandbox-linux-landlock.js")>();
  return { ...actual, probeLinuxLandlock: () => ({ ok: true as const, abi: 6, pythonPath: "/usr/bin/python3" }) };
});

const confinement = await import("./sandbox-network-confinement.js");

afterEach(() => {
  confinement.resetSandboxNetworkNamespaceProbeForTests();
  confinement.setSandboxEgressNamespaceProbeForTests(undefined);
});

describe("network confinement never falls back to Landlock", () => {
  it("refuses network 'none' when the namespace probe fails, even with Landlock ABI 6", () => {
    confinement.resetSandboxNetworkNamespaceProbeForTests();
    const plan = confinement.resolveSandboxNetworkConfinement({ network: "none", platform: "linux" });
    expect(plan.mechanism).toBe("none");
    expect(plan.enforcement).toBe("refused");
    expect(plan.reason).toBeDefined();
  });

  it("refuses network 'egress' when the namespace probe fails, even with Landlock ABI 6", () => {
    confinement.setSandboxEgressNamespaceProbeForTests(undefined);
    const plan = confinement.resolveSandboxNetworkConfinement({
      network: "egress",
      egressAllowlist: ["example.com"],
      platform: "linux"
    });
    expect(plan.mechanism).toBe("none");
    expect(plan.enforcement).toBe("refused");
    expect(plan.reason).toBeDefined();
  });
});
