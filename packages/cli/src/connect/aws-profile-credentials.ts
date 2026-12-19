import { execFile } from "node:child_process";
import type { AwsCredentialProvider } from "@omega/core";
import type { AwsCredentials } from "@omega/memory/backends";

export interface AwsExportCredentials {
  readonly Version?: number;
  readonly AccessKeyId?: string;
  readonly SecretAccessKey?: string;
  readonly SessionToken?: string;
  readonly Expiration?: string;
}

export interface AwsProfileCredentialOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly run?: (profile: string, env: NodeJS.ProcessEnv) => Promise<string>;
}

/** Parse the JSON emitted by `aws configure export-credentials --format process`. */
export function parseAwsExportCredentials(text: string, now: () => number = Date.now): AwsCredentials & { readonly expiresAt?: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The AWS CLI returned credentials in an unexpected format.");
  }
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("The AWS CLI returned credentials in an unexpected format.");
  }
  const value = parsed as AwsExportCredentials;
  const accessKeyId = value.AccessKeyId?.trim();
  const secretAccessKey = value.SecretAccessKey?.trim();
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("The AWS CLI did not return an access key and secret key for the selected profile.");
  }
  const expiration = value.Expiration?.trim();
  const expiresAt = expiration === undefined ? undefined : Date.parse(expiration);
  if (expiration !== undefined && (!Number.isFinite(expiresAt) || expiresAt <= now())) {
    throw new Error("The AWS CLI returned expired credentials for the selected profile.");
  }
  return {
    accessKeyId,
    secretAccessKey,
    ...(value.SessionToken?.trim() ? { sessionToken: value.SessionToken.trim() } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {})
  };
}

async function runAwsExportCredentials(profile: string, env: NodeJS.ProcessEnv): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    execFile(
      "aws",
      ["configure", "export-credentials", "--profile", profile, "--format", "process"],
      { env, maxBuffer: 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(new Error(`AWS CLI could not export credentials for profile "${profile}": ${stderr.trim() || "command failed"}`));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

/**
 * Build a lazy AWS credential provider. The AWS CLI remains the owner of SSO, role and
 * credential_process refresh; this closure only caches the last export until its Expiration.
 */
export function awsProfileCredentialProvider(
  profile: string,
  options: AwsProfileCredentialOptions = {}
): AwsCredentialProvider {
  const name = profile.trim();
  if (name.length === 0 || name.includes("\u0000")) throw new Error("AWS profile must be a non-empty name.");
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const run = options.run ?? runAwsExportCredentials;
  let cached: (AwsCredentials & { readonly expiresAt?: number }) | undefined;
  let pending: Promise<AwsCredentials> | undefined;
  return async () => {
    const current = now();
    if (cached !== undefined && (cached.expiresAt === undefined || current < cached.expiresAt)) {
      return cached;
    }
    if (pending !== undefined) return await pending;
    pending = run(name, env).then((text) => {
      const next = parseAwsExportCredentials(text, now);
      cached = next;
      return next;
    }).finally(() => {
      pending = undefined;
    });
    return await pending;
  };
}
