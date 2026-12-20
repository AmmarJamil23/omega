/**
 * The shell used for a user-provided command line on the local host.
 *
 * POSIX hosts use bash so the existing shell-tool language stays stable. Windows uses the
 * host-selected command interpreter (`ComSpec`) with explicit flags; it must not assume bash or WSL.
 */
export interface SupportedShellInvocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly description: string;
}

export function resolveSupportedShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  loginShell = true,
): SupportedShellInvocation {
  if (platform === "win32") {
    // COMSPEC is an environment convention, not an arbitrary interpreter selector. Accept only
    // the system command interpreter's basename so a poisoned environment cannot silently switch
    // this tool to PowerShell or another parser that the guard does not understand.
    const command =
      [env.ComSpec, env.COMSPEC]
        .map((value) => value?.trim())
        .find((value) => value !== undefined && /(?:^|[\\/])cmd\.exe$/iu.test(value)) ?? "cmd.exe";
    return {
      command,
      args: ["/d", "/s", "/c"],
      description: `${command} /d /s /c`,
    };
  }
  const flag = loginShell ? "-lc" : "-c";
  return {
    command: "bash",
    args: [flag],
    description: `bash ${flag}`,
  };
}

export function shellInvocationArgv(
  commandLine: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  loginShell = true,
): readonly string[] {
  const shell = resolveSupportedShell(platform, env, loginShell);
  return [shell.command, ...shell.args, commandLine];
}

/**
 * Choose the interpreter for the sandbox that will actually execute the command.
 * A Windows host still uses bash when the command is routed into a non-local sandbox,
 * whose target is the POSIX workspace; only a local Windows sandbox uses cmd.exe.
 */
export function resolveShellForSandbox(
  sandbox: { readonly mode?: string; readonly shellPlatform?: NodeJS.Platform },
  env: NodeJS.ProcessEnv = process.env,
  loginShell = true,
  hostPlatform: NodeJS.Platform = process.platform,
): SupportedShellInvocation {
  const targetPlatform =
    sandbox.shellPlatform ??
    (hostPlatform === "win32" && sandbox.mode !== "local" ? "linux" : hostPlatform);
  return resolveSupportedShell(targetPlatform, env, loginShell);
}
