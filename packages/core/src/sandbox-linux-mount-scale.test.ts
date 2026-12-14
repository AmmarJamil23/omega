import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LINUX_MOUNT_SOCKET_CENSUS_ROOTS,
  planLinuxMountConfinement
} from "./sandbox-linux-mount-confinement.js";

const LINUX = process.platform === "linux";
const createdDirs: string[] = [];
const servers: Server[] = [];

async function scratch(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

async function listenSocket(socketPath: string): Promise<void> {
  const server = createNetServer((socket) => {
    socket.on("error", () => {});
    socket.end("ok");
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    await chmod(dir, 0o700).catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe.runIf(LINUX)("linux mount socket census scale and caching", () => {
  it("hides active host sockets under /tmp without walking /tmp synchronously per command", async () => {
    const hostSockDir = await scratch("omega-scale-sock-");
    const hostSock = path.join(hostSockDir, "daemon.sock");
    await listenSocket(hostSock);
    const workspace = await scratch("omega-scale-ws-");

    const plan = planLinuxMountConfinement({
      root: workspace,
      socketCensusRoots: LINUX_MOUNT_SOCKET_CENSUS_ROOTS
    });
    expect(plan.socketCensusComplete).toBe(true);
    expect(plan.sockets ?? []).toContain(hostSock);
    expect(plan.hidden).toContain(hostSock);

    // 50 repeated plans should stay fast (no full /tmp or /run walk per command)
    const t0 = performance.now();
    for (let i = 0; i < 50; i += 1) {
      const next = planLinuxMountConfinement({
        root: workspace,
        socketCensusRoots: LINUX_MOUNT_SOCKET_CENSUS_ROOTS
      });
      expect(next.socketCensusComplete).toBe(true);
      expect(next.sockets ?? []).toContain(hostSock);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(2000);
  });

  it("keeps per-command plan time flat between 200 and 2,000 peer sandbox temp directories and still hides host sockets", async () => {
    const workspace = await scratch("omega-scale-ws-");

    const buildSyntheticRoot = async (sandboxCount: number): Promise<{ root: string; hostSock: string }> => {
      const dir = await scratch(`omega-scale-syn-${sandboxCount}-`);
      const hostSock = path.join(dir, "host-daemon.sock");
      await listenSocket(hostSock);
      // Create peer omega-tmp-* directories with nested entries
      const batchSize = 100;
      for (let i = 0; i < sandboxCount; i += batchSize) {
        const end = Math.min(i + batchSize, sandboxCount);
        await Promise.all(
          Array.from({ length: end - i }, async (_, offset) => {
            const sub = path.join(dir, `omega-tmp-peer-${i + offset}`);
            await mkdir(sub);
            await writeFile(path.join(sub, "f1.txt"), "x");
            await writeFile(path.join(sub, "f2.txt"), "y");
          })
        );
      }
      return { root: dir, hostSock };
    };

    const small = await buildSyntheticRoot(200);
    const large = await buildSyntheticRoot(2000);

    // Warm one plan per root to populate the per-root census cache
    const pSmall = planLinuxMountConfinement({ root: workspace, socketCensusRoots: [small.root] });
    const pLarge = planLinuxMountConfinement({ root: workspace, socketCensusRoots: [large.root] });
    expect(pSmall.socketCensusComplete).toBe(true);
    expect(pLarge.socketCensusComplete).toBe(true);
    expect(pSmall.sockets ?? []).toContain(small.hostSock);
    expect(pLarge.sockets ?? []).toContain(large.hostSock);

    // Measure 50 steady-state per-command plans at 200 vs 2,000 peer sandbox dirs
    const rounds = 50;
    const t0Small = performance.now();
    for (let i = 0; i < rounds; i += 1) {
      planLinuxMountConfinement({ root: workspace, socketCensusRoots: [small.root] });
    }
    const smallMs = performance.now() - t0Small;

    const t0Large = performance.now();
    for (let i = 0; i < rounds; i += 1) {
      planLinuxMountConfinement({ root: workspace, socketCensusRoots: [large.root] });
    }
    const largeMs = performance.now() - t0Large;

    // Steady-state per-command plan time does not grow with peer sandbox count (within 2x + 5ms floor)
    expect(largeMs).toBeLessThanOrEqual(Math.max(smallMs * 2, smallMs + 5));
    expect(largeMs / rounds).toBeLessThan(5);
  });

  it("still reports unreadable directories under a reachable census root in skipped", async () => {
    // Skip if running as root (uid 0 ignores chmod 0o000)
    if (process.getuid?.() === 0) return;
    const census = await scratch("omega-scale-unreadable-");
    const locked = path.join(census, "locked");
    await mkdir(locked);
    await chmod(locked, 0o000);
    try {
      const workspace = await scratch("omega-scale-ws-");
      const plan = planLinuxMountConfinement({ root: workspace, socketCensusRoots: [census] });
      expect(plan.skipped.some((entry) => entry.path === locked)).toBe(true);
    } finally {
      await chmod(locked, 0o700).catch(() => {});
    }
  });
});
