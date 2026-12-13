import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer as createTlsServer } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { createCassandraCqlClient } from "./memory-cassandra-client.js";

function generateSelfSignedMtlsFixtures(dir: string) {
  const caKey = path.join(dir, "ca.key");
  const caCert = path.join(dir, "ca.crt");
  const srvKey = path.join(dir, "srv.key");
  const srvCsr = path.join(dir, "srv.csr");
  const srvCert = path.join(dir, "srv.crt");
  const cliKey = path.join(dir, "key");
  const cliCsr = path.join(dir, "cli.csr");
  const cliCert = path.join(dir, "cert");
  const extFile = path.join(dir, "srv.ext");
  writeFileSync(extFile, "subjectAltName=DNS:localhost,IP:127.0.0.1\n", "utf8");

  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", caCert, "-days", "1", "-subj", "/CN=AstraTestCA"], { stdio: "ignore" });
  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", srvKey, "-out", srvCsr, "-subj", "/CN=localhost"], { stdio: "ignore" });
  execFileSync("openssl", ["x509", "-req", "-in", srvCsr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-out", srvCert, "-days", "1", "-extfile", extFile], { stdio: "ignore" });
  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", cliKey, "-out", cliCsr, "-subj", "/CN=astra-client"], { stdio: "ignore" });
  execFileSync("openssl", ["x509", "-req", "-in", cliCsr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-out", cliCert, "-days", "1"], { stdio: "ignore" });

  return {
    ca: readFileSync(caCert),
    srvKey: readFileSync(srvKey),
    srvCert: readFileSync(srvCert),
    cliKey: readFileSync(cliKey),
    cliCert: readFileSync(cliCert)
  };
}

describe("DataStax Astra secureConnectBundle mTLS metadata + SNI host_id routing", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("fetches /metadata over mTLS, connects to sni_proxy_address with contact point host_id SNI, and completes CQL STARTUP", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-astra-mtls-"));
    tempDirs.push(dir);
    const certs = generateSelfSignedMtlsFixtures(dir);
    const contactPointHostId = "c5b9f3a0-1111-2222-3333-444455556666";
    let observedSni: string | undefined;
    let metadataRequests = 0;

    const cqlServer = createTlsServer(
      {
        key: certs.srvKey,
        cert: certs.srvCert,
        ca: certs.ca,
        requestCert: true,
        rejectUnauthorized: true
      },
      (sock) => {
        observedSni = sock.servername ?? undefined;
        sock.on("data", (chunk: Buffer) => {
          const stream = chunk.readInt16BE(2);
          const opcode = chunk[4];
          if (opcode === 0x01) {
            const ready = Buffer.alloc(9);
            ready[0] = 0x84;
            ready.writeInt16BE(stream, 2);
            ready[4] = 0x02;
            ready.writeInt32BE(0, 5);
            sock.write(ready);
          } else if (opcode === 0x07) {
            const body = Buffer.alloc(4);
            body.writeInt32BE(1, 0);
            const frame = Buffer.alloc(9 + body.length);
            frame[0] = 0x84;
            frame.writeInt16BE(stream, 2);
            frame[4] = 0x08;
            frame.writeInt32BE(body.length, 5);
            body.copy(frame, 9);
            sock.write(frame);
          }
        });
      }
    );
    await new Promise<void>((resolve) => cqlServer.listen(0, "127.0.0.1", resolve));
    const cqlPort = (cqlServer.address() as { port: number }).port;

    const metaServer = createHttpsServer(
      {
        key: certs.srvKey,
        cert: certs.srvCert,
        ca: certs.ca,
        requestCert: true,
        rejectUnauthorized: true
      },
      (req, res) => {
        if (req.url === "/metadata") {
          metadataRequests += 1;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              version: 1,
              region: "us-east1",
              contact_info: {
                type: "sni_proxy",
                sni_proxy_address: `127.0.0.1:${cqlPort}`,
                contact_points: [contactPointHostId]
              }
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      }
    );
    await new Promise<void>((resolve) => metaServer.listen(0, "127.0.0.1", resolve));
    const metaPort = (metaServer.address() as { port: number }).port;

    writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ host: "localhost", port: metaPort, keyspace: "omega_test" }),
      "utf8"
    );

    try {
      const client = createCassandraCqlClient({ secureConnectBundle: dir });
      const res = await client.execute("SELECT now() FROM system.local");
      expect(res.rows ?? []).toEqual([]);
      expect(metadataRequests).toBe(1);
      expect(observedSni).toBe(contactPointHostId);
      await client.close?.();
    } finally {
      cqlServer.close();
      metaServer.close();
    }
  });
});
