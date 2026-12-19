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
 * browser callback, a code approved on another device, or a code pasted into the TUI. The same decision
 * `loginViaOAuth` makes.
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
    flow: variant === "device-code" ? "device" : variant === "code-paste" ? "code-paste" : "browser",
  };
}

/**
 * Whether a login for `vendor` can wait at all in the chat TUI: only a browser or device sign-in does, so
 * no waiting status may be shown for any other. An API-key-only provider is refused before a listener
 * opens. Code-paste providers are handled by the TUI's masked code prompt.
 */
export function oauthLoginCanWait(vendor: ConnectVendor, env: NodeJS.ProcessEnv): boolean {
  const provider = CONNECT_OAUTH_PROVIDERS[vendor];
  if (provider === undefined) return false;
  return true;
}
