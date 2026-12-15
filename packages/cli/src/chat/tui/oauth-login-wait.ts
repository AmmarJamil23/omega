import { resolveOAuthFlowVariant } from "../../connect/oauth-flow.js";
import { CONNECT_OAUTH_PROVIDERS } from "../../connect/providers.js";
import type { ConnectVendor } from "../../connect/store.js";
import type { PendingLoginInfo } from "./pending-login.js";

/**
 * How long the chat TUI's browser login waits for the provider's callback: the flow's own default, named
 * here so the timeout line can say how long it waited.
 */
export const OAUTH_BROWSER_LOGIN_TIMEOUT_MS = 300_000;

/**
 * What the waiting status line says about a vendor's login: its display name and whether it finishes with a
 * browser callback to this machine or a code approved on another device (GitHub Copilot and xAI by default,
 * and every vendor over SSH, in CI or in a container). The same decision `loginViaOAuth` makes.
 */
export function oauthLoginWaitInfo(
  vendor: ConnectVendor,
  env: NodeJS.ProcessEnv,
): PendingLoginInfo {
  const provider = CONNECT_OAUTH_PROVIDERS[vendor];
  if (provider === undefined) {
    return { vendor, label: vendor, flow: "browser" };
  }
  const variant = resolveOAuthFlowVariant(provider, { env });
  return {
    vendor,
    label: provider.label ?? vendor,
    flow: variant === "device-code" ? "device" : "browser",
  };
}

/**
 * Whether a login for `vendor` can wait at all: only a vendor with a browser or device sign-in does. Any
 * other vendor (Anthropic among them: an API key or the local Claude Code binary, never a browser login)
 * is refused before a listener opens, so no waiting status may be shown for it.
 */
export function oauthLoginCanWait(vendor: ConnectVendor): boolean {
  return CONNECT_OAUTH_PROVIDERS[vendor] !== undefined;
}
