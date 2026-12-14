import { describe, expect, it } from "vitest";
import { httpCrawlFetch } from "./connector-crawl.js";

describe("httpCrawlFetch public URL and redirect SSRF guard", () => {
  it("refuses loopback and private IP seeds by default", async () => {
    const crawl = httpCrawlFetch();
    await expect(crawl("http://127.0.0.1:8081/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://localhost:3000/")).rejects.toThrow(/private or local host/i);
    await expect(crawl("http://[::ffff:127.0.0.1]:8081/")).rejects.toThrow(/private or loopback/i);
    await expect(crawl("http://[::ffff:169.254.169.254]/latest/meta-data/")).rejects.toThrow(/private or loopback/i);
  });

  it("refuses a 302 redirect from a public IP to 127.0.0.1", async () => {
    let calls = 0;
    const crawl = httpCrawlFetch({
      fetchImpl: (async () => {
        calls += 1;
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:8081/internal" }
        });
      }) as typeof fetch
    });
    await expect(crawl("http://93.184.216.34/start")).rejects.toThrow(/private or loopback/i);
    expect(calls).toBe(1);
  });
});
