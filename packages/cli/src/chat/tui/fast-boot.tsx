import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement, useEffect, useRef, useState } from "react";
import { Box, render, Text, useInput, useStdout } from "ink";
import { stopStartupProgress } from "../../startup-progress.js";
import {
  chatLaunchError,
  shouldRouteToChatTui,
  unknownChatTuiFlags,
} from "../../chat-command/tui-routing.js";
import { chatPromptArgument, expandBackendModelArgument } from "../../chat-command/launch-args.js";
import { DEFAULT_MODELS } from "../../connect/vendor-metadata.js";
import type { ConnectVendor } from "../../connect/store.js";
import { useComposerDraft } from "./composer-draft.js";
import { Branding } from "./components/Branding.js";
import { Composer, type ComposerSubmitOptions } from "./components/Composer.js";
import { StatusBar } from "./components/StatusBar.js";
import { TipsBar } from "./components/TipsBar.js";
import { DEFAULT_MOTION_LEVEL, type MotionLevel } from "./motion.js";
import {
  DEFAULT_TUI_THEME_NAME,
  detectColorCapability,
  resolveSpinnerFrames,
  resolveTuiTheme,
  type TuiTheme,
} from "./theme.js";
import { resolveDesignerTheme } from "./themes.js";
import type { PreparedChatTuiLaunch } from "./entry.js";

interface QueuedBootSubmit {
  readonly text: string;
  readonly options?: ComposerSubmitOptions;
}

interface FastBootSeed {
  readonly theme: TuiTheme;
  readonly model: string;
  readonly backend?: string;
  readonly tipsEnabled: boolean;
  readonly motionLevel: MotionLevel;
  readonly spinnerFrames: readonly string[];
  readonly workspaceRoot: string;
  readonly fullscreen: boolean;
  readonly demo: boolean;
  readonly statusLabel: string;
  readonly hasCachedBackground: boolean;
}

function ownFlagValue(args: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!;
    if (tok === flag && i + 1 < args.length && !args[i + 1]!.startsWith("-")) {
      return args[i + 1];
    }
    if (tok.startsWith(`${flag}=`)) {
      const val = tok.slice(flag.length + 1);
      return val.length > 0 ? val : undefined;
    }
  }
  return undefined;
}

function readJsonSafe(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function hasManagedSettingsPresent(env: NodeJS.ProcessEnv): boolean {
  if (
    Object.hasOwn(env, "OMEGA_MANAGED_SETTINGS_PATH") &&
    (env["OMEGA_MANAGED_SETTINGS_PATH"]?.trim().length ?? 0) > 0
  ) {
    return true;
  }
  if (
    Object.hasOwn(env, "OMEGA_MANAGED_POLICY_CACHE_PATH") &&
    (env["OMEGA_MANAGED_POLICY_CACHE_PATH"]?.trim().length ?? 0) > 0
  ) {
    return true;
  }
  const sysPath =
    process.platform === "darwin"
      ? "/Library/Application Support/Omega/managed-settings.json"
      : process.platform === "win32"
        ? path.join(env["ProgramData"] ?? "C:\\ProgramData", "Omega", "managed-settings.json")
        : "/etc/omega/managed-settings.json";
  return existsSync(sysPath);
}

function resolveOmegaDir(env: NodeJS.ProcessEnv): string {
  const override = env["OMEGA_HOME"]?.trim();
  if (override && override.length > 0) return path.resolve(override);
  const home = env["HOME"]?.trim();
  return path.join(home && home.length > 0 ? home : os.homedir(), ".omega");
}

function readFastBootSeed(args: readonly string[], env: NodeJS.ProcessEnv): FastBootSeed {
  const demo = args.includes("--demo");
  const fullscreen = args.includes("--fullscreen");
  const plain = args.includes("--plain");
  const workspaceRoot = path.resolve(ownFlagValue(args, "--workspace") ?? process.cwd());
  const omegaDir = resolveOmegaDir(env);

  const prefs = readJsonSafe(path.join(omegaDir, "tui-preferences.json"));
  const globalCfg = demo ? undefined : readJsonSafe(path.join(omegaDir, "config.json"));
  const connectCfg = demo ? undefined : readJsonSafe(path.join(omegaDir, "connect.json"));

  const noColor = detectColorCapability(env) === "mono" || plain;
  const savedThemeName =
    typeof prefs?.["theme"] === "string"
      ? prefs["theme"]
      : typeof globalCfg?.["theme"] === "string"
        ? globalCfg["theme"]
        : undefined;
  const theme = noColor
    ? resolveTuiTheme("plain")
    : (resolveDesignerTheme(savedThemeName) ??
      resolveTuiTheme(savedThemeName ?? DEFAULT_TUI_THEME_NAME));

  const motionRaw = prefs?.["motion"];
  const motionLevel: MotionLevel =
    motionRaw === "off" || motionRaw === "reduced" || motionRaw === "full"
      ? motionRaw
      : DEFAULT_MOTION_LEVEL;
  const spinnerFrames = resolveSpinnerFrames(
    typeof prefs?.["indicator"] === "string" ? prefs["indicator"] : "dots",
  );

  const cfgFeatures =
    typeof globalCfg?.["features"] === "object" && globalCfg["features"] !== null
      ? (globalCfg["features"] as Record<string, unknown>)
      : undefined;
  const tipsEnabled =
    typeof prefs?.["tips"] === "boolean"
      ? prefs["tips"]
      : typeof cfgFeatures?.["tips"] === "boolean"
        ? cfgFeatures["tips"]
        : true;

  let backend = demo
    ? undefined
    : (ownFlagValue(args, "--backend") ??
      (typeof globalCfg?.["backend"] === "string" ? globalCfg["backend"] : undefined));
  let model =
    ownFlagValue(args, "--model") ??
    (!demo && typeof globalCfg?.["model"] === "string" ? globalCfg["model"] : undefined) ??
    "echo";

  if (!demo && backend === undefined && model === "echo" && connectCfg !== undefined) {
    const creds =
      typeof connectCfg["credentials"] === "object" && connectCfg["credentials"] !== null
        ? (connectCfg["credentials"] as Record<string, unknown>)
        : undefined;
    if (creds !== undefined) {
      const firstVendor = Object.keys(creds).find(
        (v): v is ConnectVendor =>
          v in DEFAULT_MODELS && creds[v] !== undefined && creds[v] !== null,
      );
      if (firstVendor !== undefined) {
        backend = firstVendor;
        model = DEFAULT_MODELS[firstVendor];
      }
    }
  }

  const backgrounds =
    typeof prefs?.["backgrounds"] === "object" && prefs["backgrounds"] !== null
      ? (prefs["backgrounds"] as Record<string, unknown>)
      : undefined;
  const hasCachedBackground =
    demo ||
    plain ||
    noColor ||
    (savedThemeName !== undefined && savedThemeName !== "auto") ||
    (backgrounds !== undefined && Object.keys(backgrounds).length > 0);

  return {
    theme,
    model,
    ...(backend !== undefined ? { backend } : {}),
    tipsEnabled,
    motionLevel,
    spinnerFrames,
    workspaceRoot,
    fullscreen,
    demo,
    statusLabel: demo ? "demo · ready" : "ready",
    hasCachedBackground,
  };
}

function hasFastBootUnsupportedFlags(args: readonly string[]): boolean {
  for (const tok of args) {
    const flag = tok.includes("=") ? tok.slice(0, tok.indexOf("=")) : tok;
    if (
      flag === "--continue" ||
      flag === "--session" ||
      flag === "--workspace-remote" ||
      flag === "--remote" ||
      flag === "--managed-agent-tui" ||
      flag === "--permission-profile" ||
      flag === "--trust-directory" ||
      flag === "--verify-tree" ||
      flag === "--verify-gate" ||
      flag === "--workspace-server" ||
      flag === "--workspace-server-url" ||
      flag === "--spend-default-ceiling" ||
      flag === "--spend-max-tokens" ||
      flag === "--spend-max-usd" ||
      flag === "--spend-warn"
    ) {
      return true;
    }
  }
  return false;
}

function BootableChatRoot({
  args,
  seed,
  altScreen,
  onReadyBind,
  onAbortEarly,
}: {
  readonly args: readonly string[];
  readonly seed: FastBootSeed;
  readonly altScreen: boolean;
  readonly onReadyBind: (prepared: PreparedChatTuiLaunch) => void;
  readonly onAbortEarly: () => void;
}) {
  const [prepared, setPrepared] = useState<PreparedChatTuiLaunch | undefined>(undefined);
  const [queued, setQueued] = useState<readonly QueuedBootSubmit[]>([]);
  const [ctrlCHint, setCtrlCHint] = useState(false);
  const lastCtrlCRef = useRef(0);
  const queuedRef = useRef<readonly QueuedBootSubmit[]>([]);
  const composerDraft = useComposerDraft({ subscribeToPaint: false });
  const { stdout } = useStdout();
  const cols = stdout?.columns ?? 80;
  const rows = stdout?.rows ?? 24;
  const cancelledRef = useRef(false);

  useEffect(() => {
    let active = true;
    // Yield via setImmediate so Ink flushes Frame 0 to stdout BEFORE synchronous ESM module loading runs.
    const handle = setImmediate(() => {
      void (async () => {
        try {
          const { prepareChatTuiLaunch } = await import("./entry.js");
          const result = await prepareChatTuiLaunch(
            args,
            {},
            {
              alreadyInAltScreen: altScreen,
              skipOsc11Probe: true,
            },
          );
          if (!active || cancelledRef.current) {
            result.disposeRejectionHandler();
            result.lifecycle.exitProcess(0);
            return;
          }
          onReadyBind(result);
          setPrepared(result);
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          onAbortEarly();
        }
      })();
    });
    return () => {
      active = false;
      clearImmediate(handle);
    };
  }, [args, altScreen, onReadyBind, onAbortEarly]);

  useInput(
    (_input, key) => {
      if (key.ctrl && _input === "d" && !composerDraft.hasNonWhitespace()) {
        cancelledRef.current = true;
        onAbortEarly();
        return;
      }
      if (key.ctrl && _input === "c") {
        if (composerDraft.hasNonWhitespace()) {
          composerDraft.clear();
          setCtrlCHint(false);
          lastCtrlCRef.current = 0;
          return;
        }
        const now = Date.now();
        if (now - lastCtrlCRef.current < 1500) {
          cancelledRef.current = true;
          onAbortEarly();
          return;
        }
        lastCtrlCRef.current = now;
        setCtrlCHint(true);
      }
    },
    { isActive: prepared === undefined },
  );

  if (prepared !== undefined) {
    const ChatAppComp = prepared.ChatAppComponent;
    const CrashBoundary = prepared.CrashBoundaryComponent;
    const draftAtSwap = composerDraft.read();
    const submitsAtSwap = queuedRef.current;
    return (
      <CrashBoundary onCrash={prepared.exitOnCrash}>
        <ChatAppComp
          {...prepared.appProps}
          {...(draftAtSwap.length > 0 ? { initialDraft: draftAtSwap } : {})}
          {...(submitsAtSwap.length > 0 ? { initialSubmits: submitsAtSwap } : {})}
        />
      </CrashBoundary>
    );
  }

  return (
    <Box flexDirection="column" {...(seed.fullscreen ? { height: Math.max(8, rows) } : {})}>
      <Box marginBottom={1} flexDirection="column">
        <Branding
          theme={seed.theme}
          model={seed.model}
          sandbox
          cwd={seed.workspaceRoot}
          columns={cols}
          tips
          quickStart
        />
      </Box>
      <Box flexDirection="column" flexShrink={0}>
        {queued.length > 0 ? (
          <Box flexDirection="column" paddingLeft={1}>
            {queued.slice(0, 4).map((q, i) => (
              <Text key={i} color={seed.theme.muted}>{`⏳ ${i + 1}. ${q.text}`}</Text>
            ))}
          </Box>
        ) : null}
        <Composer
          theme={seed.theme}
          draftStore={composerDraft}
          uncontrolledDraft
          value=""
          onChange={(next) => {
            composerDraft.edit(next);
          }}
          onSubmit={(text, options) => {
            const trimmed = text.trim();
            if (trimmed.length === 0) return;
            const nextList = [
              ...queuedRef.current,
              { text: trimmed, ...(options !== undefined ? { options } : {}) },
            ];
            queuedRef.current = nextList;
            setQueued(nextList);
            composerDraft.clear();
          }}
          busy={false}
          columns={cols}
          placeholder="type a task, or /help"
        />
        {ctrlCHint ? <Text color={seed.theme.warn}>{"press Ctrl-C again to exit"}</Text> : null}
        <StatusBar
          theme={seed.theme}
          status={{
            model: seed.model,
            ...(seed.backend !== undefined
              ? { backend: seed.backend }
              : { keylessFallback: !seed.demo }),
            sandbox: true,
            turn: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            costPriced: false,
            bgTasks: 0,
            busy: false,
            statusLabel: seed.statusLabel,
          }}
          columns={cols}
          frames={seed.spinnerFrames}
          motion={seed.motionLevel}
        />
        <TipsBar
          theme={seed.theme}
          visible={seed.tipsEnabled && rows > 12}
          turnCount={0}
          motion={seed.motionLevel}
          columns={cols}
        />
      </Box>
    </Box>
  );
}

/**
 * Fast-boot interactive TTY `omega chat`: paints Frame 0 (~350ms, zero `@omega/core`) with a live
 * `<Composer>` accepting keystrokes while `@omega/core` & the backend controller hydrate in the background.
 * Returns `true` when handled (setting `process.exitCode`), or `false` to fall back to `cli-main.js`.
 */
export async function tryRunFastChatTui(rawArgs: readonly string[]): Promise<boolean> {
  if (rawArgs.includes("--help") || rawArgs.includes("-h")) return false;
  if (!shouldRouteToChatTui(rawArgs, {})) return false;
  if (hasFastBootUnsupportedFlags(rawArgs)) return false;

  const unknownFlags = unknownChatTuiFlags(rawArgs, process.env);
  if (unknownFlags.includes("--provider")) return false;

  // Step aside when managed settings apply so the full managed launch preflight can refuse
  // blocked `--model` or `--full-access` before Ink mounts (zero-core fast check).
  if (hasManagedSettingsPresent(process.env)) {
    return false;
  }

  const refusal = chatLaunchError(rawArgs, process.env);
  if (refusal !== undefined) {
    if (refusal.exitCode === 2 && refusal.stdout !== true) process.stderr.write(refusal.message);
    else process.stdout.write(refusal.message);
    process.exitCode = refusal.exitCode;
    return true;
  }

  const expandedArgs = expandBackendModelArgument(rawArgs);
  if (chatPromptArgument(expandedArgs) !== undefined) {
    return false;
  }

  const seed = readFastBootSeed(expandedArgs, process.env);
  const out = process.stdout;
  const altScreen = seed.fullscreen && out.isTTY === true;
  if (altScreen) {
    out.write("\x1b[?1049h\x1b[H");
  }

  stopStartupProgress();
  let preparedRef: PreparedChatTuiLaunch | undefined;
  let unmountInstance: (() => void) | undefined;
  let abortedEarly = false;

  const abortEarly = (): void => {
    abortedEarly = true;
    unmountInstance?.();
    if (altScreen) {
      try {
        out.write("\x1b[?1049l");
      } catch {
        /* ignore */
      }
    }
  };

  const onSig = (): void => {
    if (preparedRef !== undefined) {
      preparedRef.lifecycle.exitProcess(0);
      return;
    }
    abortEarly();
  };
  process.once("SIGINT", onSig);
  process.once("SIGTERM", onSig);

  const { waitUntilExit, unmount } = render(
    createElement(BootableChatRoot, {
      args: expandedArgs,
      seed,
      altScreen,
      onReadyBind: (prep) => {
        preparedRef = prep;
        prep.bindUnmount(unmount);
        prep.openTerminalTitle();
      },
      onAbortEarly: abortEarly,
    }),
    { exitOnCtrlC: false },
  );
  unmountInstance = unmount;

  let exitCode = 0;
  try {
    await waitUntilExit();
  } catch {
    exitCode = 1;
  } finally {
    process.removeListener("SIGINT", onSig);
    process.removeListener("SIGTERM", onSig);
    if (preparedRef !== undefined) {
      preparedRef.disposeRejectionHandler();
      preparedRef.lifecycle.exitProcess(exitCode);
    } else if (abortedEarly && altScreen) {
      try {
        out.write("\x1b[?1049l");
      } catch {
        /* ignore */
      }
    }
  }
  process.exitCode = exitCode;
  return true;
}
