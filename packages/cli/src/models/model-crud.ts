import { catalogModelIdsForVendor } from "../connect/models-dev.js";
import { VENDOR_PROFILES } from "../connect/backend.js";
import { contextWindowForModel } from "../chat/tui/context-ledger.js";
import { chatModelPrice } from "../chat/turn-cost.js";
import { catalogBackedRegistry } from "../providers/catalog-registry.js";
import {
  findUserModelEntry,
  loadUserModels,
  normalizeUserModelProtocol,
  removeUserModel,
  upsertUserModel,
  type LoadedUserModelEntry,
  type UserModelCapabilities,
  type UserModelPricing,
  type UserModelProtocol,
  type UserModelScope,
  type UserModelUpsertInput,
} from "../models/user-model-catalog.js";

export interface ModelCrudOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly workspaceRoot?: string;
}

export interface ModelCrudResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly changed?: boolean;
}

function parseBoolToken(raw: string | undefined, flag: string): boolean {
  if (raw === undefined) throw new Error(`${flag} expects on|off|true|false`);
  const lc = raw.trim().toLowerCase();
  if (lc === "on" || lc === "true" || lc === "1" || lc === "yes") return true;
  if (lc === "off" || lc === "false" || lc === "0" || lc === "no") return false;
  throw new Error(`${flag} expects on|off|true|false, got "${raw}"`);
}

function parsePositiveInt(raw: string | undefined, flag: string): number {
  if (raw === undefined) throw new Error(`${flag} requires a positive integer`);
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
    throw new Error(`${flag} must be a positive integer, got "${raw}"`);
  }
  return n;
}

function parseNonNegativeNum(raw: string | undefined, flag: string): number {
  if (raw === undefined) throw new Error(`${flag} requires a number`);
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${flag} must be a non-negative number, got "${raw}"`);
  }
  return n;
}

export async function inferBuiltinProviderForModel(
  modelId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string | undefined> {
  const trimmed = modelId.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) return trimmed.slice(0, slash).trim().toLowerCase();
  const needle = trimmed.toLowerCase();
  for (const vendor of Object.keys(VENDOR_PROFILES)) {
    if (catalogModelIdsForVendor(vendor, env).some((id) => id.toLowerCase() === needle))
      return vendor;
  }
  const { registry } = await catalogBackedRegistry({ env });
  for (const provider of registry.listProviders()) {
    if (registry.listModelIds(provider.id).some((id) => id.toLowerCase() === needle))
      return provider.id;
  }
  return undefined;
}

interface ParsedModelCrudArgs {
  readonly id?: string;
  readonly scope?: UserModelScope;
  readonly json: boolean;
  readonly provider?: string;
  readonly label?: string;
  readonly baseUrl?: string;
  readonly apiKeyEnv?: string;
  readonly protocol?: UserModelProtocol;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly pricing?: UserModelPricing;
  readonly capabilities?: UserModelCapabilities;
  readonly aliases?: readonly string[];
  readonly hidden?: boolean;
}

function parseModelCrudArgs(argv: readonly string[]): ParsedModelCrudArgs {
  let id: string | undefined;
  let scope: UserModelScope | undefined;
  let json = false;
  let provider: string | undefined;
  let label: string | undefined;
  let baseUrl: string | undefined;
  let apiKeyEnv: string | undefined;
  let protocol: UserModelProtocol | undefined;
  let contextWindow: number | undefined;
  let maxOutputTokens: number | undefined;
  const pricing: {
    inputPer1MUsd?: number;
    outputPer1MUsd?: number;
    cacheReadPer1MUsd?: number;
    cacheWritePer1MUsd?: number;
    cacheWrite1hPer1MUsd?: number;
  } = {};
  const capabilities: {
    tools?: boolean;
    vision?: boolean;
    reasoning?: boolean;
    streaming?: boolean;
    structuredOutput?: boolean;
    temperature?: boolean;
  } = {};
  const aliases: string[] = [];
  let hidden: boolean | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    let flag = token;
    let inlineVal: string | undefined;
    if (token.startsWith("--") && token.includes("=")) {
      const eq = token.indexOf("=");
      flag = token.slice(0, eq);
      inlineVal = token.slice(eq + 1);
    }
    const nextVal = (): string | undefined => {
      if (inlineVal !== undefined) return inlineVal;
      if (i + 1 < argv.length) {
        i += 1;
        return argv[i];
      }
      return undefined;
    };

    if (flag === "--json") json = true;
    else if (flag === "--global") scope = "global";
    else if (flag === "--project") scope = "project";
    else if (flag === "--hide" || flag === "--disable") hidden = true;
    else if (flag === "--unhide" || flag === "--enable") hidden = false;
    else if (flag === "--no-tools") capabilities.tools = false;
    else if (flag === "--no-vision") capabilities.vision = false;
    else if (flag === "--no-reasoning") capabilities.reasoning = false;
    else if (flag === "--no-streaming") capabilities.streaming = false;
    else if (flag === "--provider") {
      const v = nextVal();
      if (!v) throw new Error("--provider requires a provider name");
      provider = v.trim();
    } else if (flag === "--label") {
      const v = nextVal();
      if (v === undefined) throw new Error("--label requires text");
      label = v.trim();
    } else if (flag === "--base-url") {
      const v = nextVal();
      if (!v) throw new Error("--base-url requires a URL");
      baseUrl = v.trim();
    } else if (flag === "--api-key-env") {
      const v = nextVal();
      if (!v) throw new Error("--api-key-env requires an env var name");
      apiKeyEnv = v.trim();
    } else if (flag === "--protocol") {
      const v = nextVal();
      const normalized = normalizeUserModelProtocol(v);
      if (normalized === undefined) {
        throw new Error(
          `--protocol must be openai-compatible, responses-compatible, or anthropic (got "${v ?? ""}")`,
        );
      }
      protocol = normalized;
    } else if (flag === "--context-window" || flag === "--context")
      contextWindow = parsePositiveInt(nextVal(), flag);
    else if (flag === "--max-output" || flag === "--max-output-tokens")
      maxOutputTokens = parsePositiveInt(nextVal(), flag);
    else if (flag === "--input-price" || flag === "--input-cost")
      pricing.inputPer1MUsd = parseNonNegativeNum(nextVal(), flag);
    else if (flag === "--output-price" || flag === "--output-cost")
      pricing.outputPer1MUsd = parseNonNegativeNum(nextVal(), flag);
    else if (flag === "--cache-read-price")
      pricing.cacheReadPer1MUsd = parseNonNegativeNum(nextVal(), flag);
    else if (flag === "--cache-write-price")
      pricing.cacheWritePer1MUsd = parseNonNegativeNum(nextVal(), flag);
    else if (flag === "--tools") capabilities.tools = parseBoolToken(nextVal(), flag);
    else if (flag === "--vision") capabilities.vision = parseBoolToken(nextVal(), flag);
    else if (flag === "--reasoning") capabilities.reasoning = parseBoolToken(nextVal(), flag);
    else if (flag === "--streaming") capabilities.streaming = parseBoolToken(nextVal(), flag);
    else if (flag === "--structured-output")
      capabilities.structuredOutput = parseBoolToken(nextVal(), flag);
    else if (flag === "--temperature") capabilities.temperature = parseBoolToken(nextVal(), flag);
    else if (flag === "--alias") {
      const v = nextVal();
      if (!v) throw new Error("--alias requires an alias name");
      for (const item of v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0))
        aliases.push(item);
    } else if (flag === "--hidden" || flag === "--disabled")
      hidden = parseBoolToken(nextVal(), flag);
    else if (token.startsWith("-")) throw new Error(`Unknown flag "${token}".`);
    else if (id === undefined) id = token.trim();
    else throw new Error(`Unexpected extra argument "${token}".`);
  }

  return {
    ...(id !== undefined ? { id } : {}),
    ...(scope !== undefined ? { scope } : {}),
    json,
    ...(provider !== undefined ? { provider } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(Object.keys(pricing).length > 0 ? { pricing } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(aliases.length > 0 ? { aliases } : {}),
    ...(hidden !== undefined ? { hidden } : {}),
  };
}

function formatEntrySummary(entry: LoadedUserModelEntry): string {
  const parts = [`${entry.provider}/${entry.id} [${entry.scope}]`];
  if (entry.baseUrl !== undefined) parts.push(`url=${entry.baseUrl}`);
  if (entry.contextWindow !== undefined) parts.push(`ctx=${entry.contextWindow}`);
  if (entry.maxOutputTokens !== undefined) parts.push(`maxOut=${entry.maxOutputTokens}`);
  if (entry.pricing?.inputPer1MUsd !== undefined || entry.pricing?.outputPer1MUsd !== undefined) {
    parts.push(
      `price=$${entry.pricing.inputPer1MUsd ?? 0}/$${entry.pricing.outputPer1MUsd ?? 0} per 1M`,
    );
  }
  if (entry.aliases !== undefined && entry.aliases.length > 0)
    parts.push(`aliases=${entry.aliases.join(",")}`);
  if (entry.hidden === true) parts.push("hidden=true");
  return parts.join(" · ");
}

export async function runModelCrudCommand(
  subcommand: "list" | "show" | "add" | "edit" | "remove",
  argv: readonly string[],
  options: ModelCrudOptions = {},
): Promise<ModelCrudResult> {
  const env = options.env ?? process.env;
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  let parsed: ParsedModelCrudArgs;
  try {
    parsed = parseModelCrudArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      exitCode: 2,
      output: argv.includes("--json")
        ? `${JSON.stringify({ ok: false, error: message })}\n`
        : `${message}\n`,
    };
  }

  if (subcommand === "list") {
    const loaded = loadUserModels({ env, workspaceRoot });
    const filtered = loaded.entries.filter((e) => {
      if (
        parsed.provider !== undefined &&
        e.provider.toLowerCase() !== parsed.provider.toLowerCase()
      )
        return false;
      if (parsed.id !== undefined) {
        const needle = parsed.id.toLowerCase();
        return e.id.toLowerCase().includes(needle) || e.provider.toLowerCase().includes(needle);
      }
      return true;
    });
    if (parsed.json) {
      return {
        ok: true,
        exitCode: 0,
        output: `${JSON.stringify({ ok: true, customModels: filtered, count: filtered.length })}\n`,
      };
    }
    if (filtered.length === 0) {
      return {
        ok: true,
        exitCode: 0,
        output:
          "No custom models configured yet. Add one with `omega models add <id> --provider <vendor>` (or `/models add <id> ...`).\n",
      };
    }
    return {
      ok: true,
      exitCode: 0,
      output: [
        "Custom & overridden models:",
        ...filtered.map((e) => `  ${formatEntrySummary(e)}`),
        "",
      ].join("\n"),
    };
  }

  if (parsed.id === undefined || parsed.id.length === 0) {
    const usage = `Usage: omega models ${subcommand} <model-id>${subcommand === "show" ? " [--provider <id>]" : " [--provider <id>] [...]"}`;
    return {
      ok: false,
      exitCode: 2,
      output: parsed.json ? `${JSON.stringify({ ok: false, error: usage })}\n` : `${usage}\n`,
    };
  }

  if (subcommand === "add" || subcommand === "edit") {
    let provider = parsed.provider;
    let modelId = parsed.id;
    const existing = findUserModelEntry(parsed.id, parsed.provider, { env, workspaceRoot });
    if (provider === undefined) {
      if (parsed.id.includes("/")) {
        const slash = parsed.id.indexOf("/");
        const prefix = parsed.id.slice(0, slash).trim();
        const rest = parsed.id.slice(slash + 1).trim();
        if (prefix.length > 0 && rest.length > 0) {
          provider = prefix;
          modelId = rest;
        }
      } else if (existing !== undefined) {
        provider = existing.provider;
      } else if (subcommand === "edit") {
        provider = await inferBuiltinProviderForModel(parsed.id, env);
      }
    }
    const upsertInput: UserModelUpsertInput = {
      id: modelId,
      ...(provider !== undefined
        ? { provider }
        : existing?.provider !== undefined
          ? { provider: existing.provider }
          : {}),
      ...(parsed.label !== undefined ? { label: parsed.label } : {}),
      ...(parsed.baseUrl !== undefined ? { baseUrl: parsed.baseUrl } : {}),
      ...(parsed.apiKeyEnv !== undefined ? { apiKeyEnv: parsed.apiKeyEnv } : {}),
      ...(parsed.protocol !== undefined ? { protocol: parsed.protocol } : {}),
      ...(parsed.contextWindow !== undefined ? { contextWindow: parsed.contextWindow } : {}),
      ...(parsed.maxOutputTokens !== undefined ? { maxOutputTokens: parsed.maxOutputTokens } : {}),
      ...(parsed.pricing !== undefined ? { pricing: parsed.pricing } : {}),
      ...(parsed.capabilities !== undefined ? { capabilities: parsed.capabilities } : {}),
      ...(parsed.aliases !== undefined ? { aliases: parsed.aliases } : {}),
      ...(parsed.hidden !== undefined ? { hidden: parsed.hidden } : {}),
    };
    const saved = upsertUserModel(upsertInput, {
      env,
      workspaceRoot,
      ...(parsed.scope !== undefined
        ? { scope: parsed.scope }
        : existing !== undefined
          ? { scope: existing.scope }
          : {}),
      merge: subcommand === "edit",
    });
    if (parsed.json) {
      return {
        ok: true,
        exitCode: 0,
        changed: true,
        output: `${JSON.stringify({ ok: true, action: subcommand, created: saved.created, scope: saved.scope, file: saved.file, model: saved.entry })}\n`,
      };
    }
    return {
      ok: true,
      exitCode: 0,
      changed: true,
      output: `✓ ${saved.created ? "Added" : "Updated"} model ${formatEntrySummary(saved.entry)} (saved to ${saved.file})\n`,
    };
  }

  if (subcommand === "remove") {
    const res = removeUserModel(parsed.id, {
      env,
      workspaceRoot,
      ...(parsed.provider !== undefined ? { provider: parsed.provider } : {}),
      ...(parsed.scope !== undefined ? { scope: parsed.scope } : {}),
    });
    if (!res.removed) {
      const msg = `Model "${parsed.id}" is not in user or project models.json. To hide a built-in model, run: omega models edit ${parsed.id} --hidden on`;
      return {
        ok: false,
        exitCode: 1,
        output: parsed.json
          ? `${JSON.stringify({ ok: false, removed: false, error: msg })}\n`
          : `${msg}\n`,
      };
    }
    if (parsed.json) {
      return {
        ok: true,
        exitCode: 0,
        changed: true,
        output: `${JSON.stringify({ ok: true, removed: true, scope: res.scope, file: res.file, model: res.entry })}\n`,
      };
    }
    return {
      ok: true,
      exitCode: 0,
      changed: true,
      output: `✓ Removed model ${res.entry?.provider ?? ""}/${res.entry?.id ?? parsed.id} from ${res.file ?? res.scope}\n`,
    };
  }

  const userEntry = findUserModelEntry(parsed.id, parsed.provider, { env, workspaceRoot });
  const inferredVendor =
    parsed.provider ?? userEntry?.provider ?? (await inferBuiltinProviderForModel(parsed.id, env));
  const resolvedId =
    userEntry?.id ??
    (parsed.id.includes("/") ? parsed.id.slice(parsed.id.indexOf("/") + 1) : parsed.id);
  const { registry } = await catalogBackedRegistry({ env });
  const regProviderId =
    inferredVendor !== undefined
      ? (registry.providerId(inferredVendor) ?? inferredVendor)
      : undefined;
  const regDesc =
    regProviderId !== undefined
      ? registry.modelLayers(regProviderId, resolvedId).at(-1)
      : undefined;
  const ctxWindow = userEntry?.contextWindow ?? contextWindowForModel(resolvedId);
  const builtInPrice = chatModelPrice(resolvedId, regProviderId ?? inferredVendor);
  const price =
    userEntry?.pricing !== undefined
      ? {
          inputPer1MUsd: userEntry.pricing.inputPer1MUsd,
          outputPer1MUsd: userEntry.pricing.outputPer1MUsd,
          cacheReadPer1MUsd: userEntry.pricing.cacheReadPer1MUsd,
          cacheWritePer1MUsd: userEntry.pricing.cacheWritePer1MUsd,
        }
      : builtInPrice !== undefined
        ? {
            inputPer1MUsd: builtInPrice.inputPerMillionUsd,
            outputPer1MUsd: builtInPrice.outputPerMillionUsd,
            cacheReadPer1MUsd: builtInPrice.cacheReadPerMillionUsd,
            cacheWritePer1MUsd: builtInPrice.cacheWritePerMillionUsd,
          }
        : undefined;

  if (userEntry === undefined && regDesc === undefined && inferredVendor === undefined) {
    const msg = `Model "${parsed.id}" was not found in custom or built-in catalogs.`;
    return {
      ok: false,
      exitCode: 1,
      output: parsed.json ? `${JSON.stringify({ ok: false, error: msg })}\n` : `${msg}\n`,
    };
  }

  const info = {
    id: resolvedId,
    provider: regProviderId ?? inferredVendor ?? "custom",
    source: userEntry !== undefined ? `user (${userEntry.scope})` : "built-in",
    ...(userEntry?.label !== undefined || regDesc?.label !== undefined
      ? { label: userEntry?.label ?? regDesc?.label }
      : {}),
    ...(userEntry?.baseUrl !== undefined ? { baseUrl: userEntry.baseUrl } : {}),
    ...(userEntry?.apiKeyEnv !== undefined ? { apiKeyEnv: userEntry.apiKeyEnv } : {}),
    ...(userEntry?.protocol !== undefined ? { protocol: userEntry.protocol } : {}),
    contextWindow: regDesc?.limits.contextTokens?.value ?? ctxWindow,
    ...(userEntry?.maxOutputTokens !== undefined ||
    regDesc?.limits.outputTokens?.value !== undefined
      ? { maxOutputTokens: userEntry?.maxOutputTokens ?? regDesc?.limits.outputTokens?.value }
      : {}),
    ...(price !== undefined ? { pricing: price } : {}),
    capabilities: userEntry?.capabilities ?? {
      tools: regDesc?.capabilities.toolCalling?.value === "yes",
      vision: regDesc?.capabilities.visionInput?.value === "yes",
      reasoning: regDesc?.capabilities.reasoning?.value === "yes",
      streaming: regDesc?.capabilities.streaming?.value !== "no",
    },
    ...(userEntry?.aliases !== undefined ? { aliases: userEntry.aliases } : {}),
    hidden: userEntry?.hidden === true,
  };

  if (parsed.json)
    return { ok: true, exitCode: 0, output: `${JSON.stringify({ ok: true, model: info })}\n` };
  return {
    ok: true,
    exitCode: 0,
    output: [
      `Model: ${info.provider}/${info.id} (${info.source})`,
      ...(info.label !== undefined ? [`  label         : ${info.label}`] : []),
      `  contextWindow : ${info.contextWindow}`,
      ...(info.maxOutputTokens !== undefined ? [`  maxOutput     : ${info.maxOutputTokens}`] : []),
      ...(info.baseUrl !== undefined ? [`  baseUrl       : ${info.baseUrl}`] : []),
      ...(info.apiKeyEnv !== undefined ? [`  apiKeyEnv     : ${info.apiKeyEnv}`] : []),
      ...(info.protocol !== undefined ? [`  protocol      : ${info.protocol}`] : []),
      ...(info.pricing !== undefined
        ? [
            `  pricing       : input $${info.pricing.inputPer1MUsd ?? "?"}/1M · output $${info.pricing.outputPer1MUsd ?? "?"}/1M`,
          ]
        : []),
      `  capabilities  : ${JSON.stringify(info.capabilities)}`,
      ...(info.aliases !== undefined && info.aliases.length > 0
        ? [`  aliases       : ${info.aliases.join(", ")}`]
        : []),
      ...(info.hidden ? ["  hidden        : true"] : []),
      "",
    ].join("\n"),
  };
}
