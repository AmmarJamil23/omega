// Tutorial "Build a research assistant", step 3: the researchers record each finding as a claim
// with a quote from its source. A verifier reads every cited page itself, and only a claim whose
// quote is on the page is promoted. Everything after this step reads promoted claims only.
import {
  createGroundTruthReceipt,
  createMemoryEventLog,
  createMemoryScopeRef,
  createMemoryTranslator,
  createOmega,
  createProviderFromModel,
  decidePromotion,
  tool,
  type MemoryEventLog,
  type WebFetchPort
} from "@omega/core";
import { QUESTION, liveWeb, researchTools, type Web } from "./01-researcher.ts";
import { PARTS, researcher, researchWorkflow } from "./02-fan-out.ts";

export const SCOPE = createMemoryScopeRef({
  id: "research",
  scope: "workspace",
  workspaceId: "research"
});

export function claimTool(log: MemoryEventLog) {
  return tool({
    name: "record_claim",
    description:
      "Record one finding as a claim: the claim in your words, the URL it came from, and a " +
      "sentence fragment copied exactly from that page.",
    inputSchema: { claim: "string", url: "string", quote: "string" },
    execute: ({ claim, url, quote }: { claim: string; url: string; quote: string }, context) => {
      const event = log.append({
        kind: "claim", // (1)
        scope: SCOPE,
        producer: { id: context.agent.id, source: "tool" },
        content: { text: claim, data: { url, quote } }
      });
      return { recorded: event.id, tier: log.effectiveTier(event.id) ?? null };
    }
  });
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export async function verifyClaims(log: MemoryEventLog, pages: WebFetchPort) {
  const outcomes = [];
  for (const event of log.list()) {
    if (event.kind !== "claim" || log.effectiveTier(event.id) !== "unverified") continue;
    const { url, quote } = event.content?.data as { url: string; quote: string };
    const page = await pages.fetchPage(url, { maxChars: 50_000 }).catch(() => undefined); // (2)
    const found = page !== undefined && squash(page.text).includes(squash(quote));
    const subject = { kind: "memory", id: event.id };
    const receipt = createGroundTruthReceipt({
      subject,
      verifier: { id: "quote-checker", kind: "execution", trustTier: "strong", independent: true },
      checks: [{
        id: "quote-on-page",
        status: found ? "passed" : "failed",
        assertions: [`the page at ${url} contains "${quote}"`]
      }]
    });
    const producer = { id: event.producer.id };
    const decision = decidePromotion({ subject, producer, receipts: [receipt] }); // (3)
    if (decision.decision === "promote") {
      log.append({
        kind: "promote", // (4)
        scope: SCOPE,
        producer: { id: "quote-checker", source: "runtime" },
        targetEventId: event.id,
        promotionDecision: decision
      });
    }
    const claim = event.content?.text ?? "";
    outcomes.push({ claim, url, receipt: receipt.status, decision: decision.decision });
  }
  return outcomes;
}

export function verifiedClaims(log: MemoryEventLog): string[] {
  const translator = createMemoryTranslator({ id: "verified-claims", version: "1", scope: SCOPE });
  return translator.translate(log).entries.map(
    (entry) => `${entry.text ?? ""} (${String(entry.data?.url)})` // (5)
  );
}

export async function research(model: string, web: Web) {
  const log = createMemoryEventLog();
  const searchErrors: string[] = [];
  let searchCalls = 0;
  let searchHits = 0;
  const baseTools = researchTools(web);
  const trackedTools = baseTools.map((t) =>
    t.name !== "web_search"
      ? t
      : {
          ...t,
          async execute(input: unknown, context: unknown) {
            searchCalls += 1;
            try {
              const out = await (t.execute as (i: unknown, c: unknown) => Promise<unknown>)(input, context);
              const rec = out as { ok?: boolean; error?: string; resultCount?: number } | undefined;
              if (rec?.ok === false) {
                searchErrors.push(String(rec.error ?? "web_search failed"));
              } else {
                searchHits += typeof rec?.resultCount === "number" ? rec.resultCount : 0;
              }
              return out;
            } catch (error) {
              searchErrors.push(error instanceof Error ? error.message : String(error));
              throw error;
            }
          }
        }
  );
  const tools = [...trackedTools, claimTool(log)];
  const researchers = Object.entries(PARTS).map(([id, part]) =>
    researcher(id, `${part} Record each finding with record_claim before you answer.`, model, tools)
  );
  const app = createOmega({ providers: [createProviderFromModel(model)], toolConcurrency: 4 });
  await app.runWorkflow(researchWorkflow(researchers), QUESTION);
  const outcomes = await verifyClaims(log, web.pages);
  return { log, outcomes, verified: verifiedClaims(log), searchCalls, searchHits, searchErrors };
}

export async function main(model = "openai:gpt-4o-mini", web = liveWeb()) {
  const { outcomes, verified } = await research(model, web);
  for (const { receipt, decision, claim } of outcomes) {
    console.log(`${receipt} -> ${decision}: ${claim}`);
  }
  console.log(`verified claims (${verified.length}):`);
  for (const claim of verified) console.log(`  - ${claim}`);
  return { outcomes, verified };
}

if (process.argv[1] === import.meta.filename) await main(process.argv[2]);
