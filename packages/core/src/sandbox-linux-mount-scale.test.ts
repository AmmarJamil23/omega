import { spawnSync } from "node:child_process";
import { chmod, link, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LINUX_MOUNT_SOCKET_CENSUS_ROOTS,
  planLinuxMountConfinement,
  setLinuxProcNetUnixPathForTests
} from "./sandbox-linux-mount-confinement.js";

const LINUX = process.platform === "linux";
const createdDirs: string[] = [];
const servers: Server[] = [];

async function scratch(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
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

function staleSocket(socketPath: string): void {
  spawnSync(process.execPath, [
    "-e",
    `require("net").createServer().listen(${JSON.stringify(socketPath)}, () => process.kill(process.pid, "SIGKILL"))`
  ]);
}

afterEach(async () => {
  setLinuxProcNetUnixPathForTests(undefined);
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
  it("hides active host sockets under /tmp and caches repeated plans", async () => {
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

  it("hides a /tmp socket, its hard link, and a relative-path-bound socket even after warming the census cache", async () => {
    const workspace = await scratch("omega-scale-ws-");
    const preExistingDir = await scratch("omega-scale-existing-");
    const sockDir = await scratch("omega-scale-hardlink-src-");
    const sockPath = path.join(sockDir, "daemon.sock");
    await listenSocket(sockPath);

    // Warm the /tmp census cache BEFORE creating the hard link and relative-bound socket in preExistingDir
    const warm = planLinuxMountConfinement({
      root: workspace,
      socketCensusRoots: LINUX_MOUNT_SOCKET_CENSUS_ROOTS
    });
    expect(warm.socketCensusComplete).toBe(true);
    expect(warm.sockets ?? []).toContain(sockPath);

    // 1. Hard link to socket inside an already-existing directory under /tmp (never listed in /proc/net/unix)
    const hardLinkPath = path.join(preExistingDir, "alias.sock");
    await link(sockPath, hardLinkPath);

    // 2. Socket bound via relative path under /tmp (/proc/net/unix does not record an absolute path)
    const relSockName = "rel-bound.sock";
    const relSockPath = path.join(preExistingDir, relSockName);
    const prevCwd = process.cwd();
    try {
      process.chdir(preExistingDir);
      await listenSocket("./" + relSockName);
    } finally {
      process.chdir(prevCwd);
    }

    const plan = planLinuxMountConfinement({
      root: workspace,
      socketCensusRoots: LINUX_MOUNT_SOCKET_CENSUS_ROOTS
    });
    expect(plan.socketCensusComplete).toBe(true);
    expect(plan.sockets ?? []).toContain(sockPath);
    expect(plan.hidden).toContain(sockPath);
    expect(plan.sockets ?? []).toContain(hardLinkPath);
    expect(plan.hidden).toContain(hardLinkPath);
    expect(plan.sockets ?? []).toContain(relSockPath);
    expect(plan.hidden).toContain(relSockPath);
  });

  it("discovers /tmp sockets absent from /proc/net/unix even when /proc/net/unix is empty, header-only, or from another netns", async () => {
    const workspace = await scratch("omega-scale-ws-");
    const sockDir = await scratch("omega-scale-crossns-");
    const unseenSock = path.join(sockDir, "other-netns.sock");
    staleSocket(unseenSock);
    const fakeDir = await scratch("omega-scale-proc-");

    // 1. Empty /proc/net/unix (e.g. gVisor or unsupported runtime)
    const emptyProc = path.join(fakeDir, "unix-empty");
    await writeFile(emptyProc, "");
    setLinuxProcNetUnixPathForTests(emptyProc);
    const planEmpty = planLinuxMountConfinement({
      root: workspace,
      socketCensusRoots: LINUX_MOUNT_SOCKET_CENSUS_ROOTS
    });
    expect(planEmpty.socketCensusComplete).toBe(true);
    expect(planEmpty.sockets ?? []).toContain(unseenSock);
    expect(planEmpty.hidden).toContain(unseenSock);

    // 2. Header-only /proc/net/unix (0 socket entries)
    const headerOnlyProc = path.join(fakeDir, "unix-header-only");
    await writeFile(headerOnlyProc, "Num       RefCount Protocol Flags    Type St Inode Path\n");
    setLinuxProcNetUnixPathForTests(headerOnlyProc);
    const planHeaderOnly = planLinuxMountConfinement({
      root: workspace,
      socketCensusRoots: LINUX_MOUNT_SOCKET_CENSUS_ROOTS
    });
    expect(planHeaderOnly.socketCensusComplete).toBe(true);
    expect(planHeaderOnly.sockets ?? []).toContain(unseenSock);
    expect(planHeaderOnly.hidden).toContain(unseenSock);

    // 3. Valid /proc/net/unix table that omits this socket (simulating another network namespace)
    const otherNsProc = path.join(fakeDir, "unix-other-ns");
    await writeFile(
      otherNsProc,
      "Num       RefCount Protocol Flags    Type St Inode Path\n0000000000000000: 00000002 00000000 00010000 0001 01 12345 /run/other.sock\n"
    );
    setLinuxProcNetUnixPathForTests(otherNsProc);
    const planOtherNs = planLinuxMountConfinement({
      root: workspace,
      socketCensusRoots: LINUX_MOUNT_SOCKET_CENSUS_ROOTS
    });
    expect(planOtherNs.socketCensusComplete).toBe(true);
    expect(planOtherNs.sockets ?? []).toContain(unseenSock);
    expect(planOtherNs.hidden).toContain(unseenSock);
  });

  it("respects procNetUnixPath test seam and fails closed (re-walks peer temp dirs) when /proc/net/unix is empty or records a new relative bind", async () => {
    const workspace = await scratch("omega-scale-ws-");
    const rootDir = await scratch("omega-scale-failclosed-");
    const peerDirs: string[] = [];
    for (let i = 0; i < 80; i += 1) {
      const sub = path.join(rootDir, `omega-tmp-peer-${i}`);
      await mkdir(sub);
      peerDirs.push(sub);
    }

    const fakeDir = await scratch("omega-scale-proc-fc-");
    const emptyProc = path.join(fakeDir, "unix-empty");
    await writeFile(emptyProc, "");
    setLinuxProcNetUnixPathForTests(emptyProc);

    // Warm census with empty /proc/net/unix
    const warm = planLinuxMountConfinement({ root: workspace, socketCensusRoots: [rootDir] });
    expect(warm.socketCensusComplete).toBe(true);

    // Create a socket absent from real /proc/net/unix inside an existing peer temp dir AFTER warming cache
    const lateSock = path.join(peerDirs[50]!, "late.sock");
    staleSocket(lateSock);

    // Must fail closed (not trust unverified peer dir cache without valid /proc/net/unix) and discover late.sock
    const afterEmpty = planLinuxMountConfinement({ root: workspace, socketCensusRoots: [rootDir] });
    expect(afterEmpty.socketCensusComplete).toBe(true);
    expect(afterEmpty.sockets ?? []).toContain(lateSock);
    expect(afterEmpty.hidden).toContain(lateSock);

    // Now use a valid procNetUnixPath seam, warm cache, then add a relative-path entry + socket inside another peer dir
    const validProc = path.join(fakeDir, "unix-valid");
    await writeFile(
      validProc,
      "Num       RefCount Protocol Flags    Type St Inode Path\n0000000000000000: 00000002 00000000 00010000 0001 01 12345 /run/other.sock\n"
    );
    setLinuxProcNetUnixPathForTests(validProc);
    const warmValid = planLinuxMountConfinement({ root: workspace, socketCensusRoots: [rootDir] });
    expect(warmValid.sockets ?? []).toContain(lateSock);

    const relPeerSock = path.join(peerDirs[60]!, "rel-peer.sock");
    staleSocket(relPeerSock);
    await writeFile(
      validProc,
      "Num       RefCount Protocol Flags    Type St Inode Path\n0000000000000000: 00000002 00000000 00010000 0001 01 12345 /run/other.sock\n0000000000000001: 00000002 00000000 00010000 0001 01 12346 ./rel-peer.sock\n"
    );
    const afterRel = planLinuxMountConfinement({ root: workspace, socketCensusRoots: [rootDir] });
    expect(afterRel.socketCensusComplete).toBe(true);
    expect(afterRel.sockets ?? []).toContain(relPeerSock);
    expect(afterRel.hidden).toContain(relPeerSock);
  });
});
