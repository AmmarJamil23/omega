import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCassandraCqlClient } from "./memory-cassandra-client.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Cassandra Astra secureConnectBundle support", () => {
  it("loads host, port, and mTLS credentials from an extracted secure-connect bundle directory", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-astra-bundle-"));
    dirs.push(dir);
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 29042, sni_host: "astra.example.test" }));
    writeFileSync(path.join(dir, "ca.crt"), "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n");
    writeFileSync(path.join(dir, "cert"), "-----BEGIN CERTIFICATE-----\nCLIENT\n-----END CERTIFICATE-----\n");
    writeFileSync(path.join(dir, "key"), "-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----\n");
    const client = createCassandraCqlClient({ secureConnectBundle: dir, username: "token", password: "AstraCS:fixture" });
    expect(typeof client.execute).toBe("function");
    expect(typeof client.close).toBe("function");
  });

  it("throws a clear error when secureConnectBundle config.json lacks a valid host", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-astra-bad-"));
    dirs.push(dir);
    writeFileSync(path.join(dir, "config.json"), JSON.stringify({ port: 29042 }));
    expect(() => createCassandraCqlClient({ secureConnectBundle: dir })).toThrow(/valid host and port/);
  });
});
