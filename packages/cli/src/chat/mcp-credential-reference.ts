/**
 * Request-time references for MCP credentials.
 *
 * Config stores the reference text, never the resolved credential. `${NAME}` reads the
 * process environment first and the private MCP secret store second; `secret:NAME`
 * reads only the private store. References may be embedded in a value such as
 * `Bearer ${TOKEN}`.
 */

export type McpCredentialReferenceKind = "environment" | "secret-store";

export interface McpCredentialReference {
  readonly kind: McpCredentialReferenceKind;
  readonly name: string;
}

const ENV_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const SECRET_REFERENCE = /^secret:([A-Za-z0-9][A-Za-z0-9_.-]*)$/;

/** Return the reference for a complete `secret:NAME` value or the first `${NAME}` value. */
export function mcpCredentialReference(value: string): McpCredentialReference | undefined {
  const secret = SECRET_REFERENCE.exec(value);
  if (secret !== null) return { kind: "secret-store", name: secret[1]! };
  ENV_REFERENCE.lastIndex = 0;
  const environment = ENV_REFERENCE.exec(value);
  ENV_REFERENCE.lastIndex = 0;
  return environment === null ? undefined : { kind: "environment", name: environment[1]! };
}

/** Whether a value contains a request-time MCP credential reference. */
export function isMcpCredentialReference(value: string): boolean {
  return mcpCredentialReference(value) !== undefined;
}

/**
 * Resolve a value at connect time. Literal values are returned unchanged for backward compatibility;
 * unresolved references return undefined so callers can omit the credential rather than send `${NAME}`.
 */
export function resolveMcpCredentialValue(
  value: string,
  env: NodeJS.ProcessEnv,
  secretLookup: (name: string) => string | undefined,
): string | undefined {
  const secret = SECRET_REFERENCE.exec(value);
  if (secret !== null) return nonEmpty(secretLookup(secret[1]!));

  ENV_REFERENCE.lastIndex = 0;
  const matches = [...value.matchAll(ENV_REFERENCE)];
  ENV_REFERENCE.lastIndex = 0;
  if (matches.length === 0) return value;

  let resolved = value;
  for (const match of matches) {
    const name = match[1]!;
    const replacement = nonEmpty(env[name]) ?? nonEmpty(secretLookup(name));
    if (replacement === undefined) return undefined;
    resolved = resolved.replace(match[0]!, replacement);
  }
  return resolved;
}

/** Resolve a map while dropping entries whose references have no available value. */
export function resolveMcpCredentialMap(
  values: Readonly<Record<string, string>>,
  env: NodeJS.ProcessEnv,
  secretLookup: (name: string) => string | undefined,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const [name, value] of Object.entries(values)) {
    const next = value === "" ? undefined : resolveMcpCredentialValue(value, env, secretLookup);
    if (next !== undefined && next !== "") resolved[name] = next;
  }
  return resolved;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== "" ? value : undefined;
}
