import { regExpReplace } from "../own-fields.js";
import { credentialAssignmentIsProse } from "./credential-assignment-context.js";
import { credentialValueMustBeHidden, looksLikeSecretValue } from "./credential-value.js";
import { countAddedRedactionSpans } from "./terminal-text-sanitizer.js";

/**
 * Ordered free-text redaction rules shared by local diagnostics, feedback exports, and approval cards.
 * Kept in a zero-side-effect leaf module (no config/disk/runtime imports) so lightweight guards load cleanly.
 */
const REDACTION_RULES: ReadonlyArray<{
  readonly name: string;
  readonly pattern: RegExp;
  readonly replace: string;
  /** When set, a match is kept verbatim unless the VALUE itself must be hidden. */
  readonly valueGated?: boolean;
}> = [
  {
    name: "bearer-token",
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
    replace: "Bearer [redacted]",
  },
  {
    name: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    replace: "[redacted-jwt]",
  },
  {
    // OpenAI/Anthropic, GitHub, Slack, AWS access-key, Google API/OAuth prefixes.
    name: "known-key-prefix",
    pattern:
      /\b(?:sk-(?:ant|proj|svcacct|or-v1)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z_-]+)\b/g,
    replace: "[redacted-key]",
  },
  {
    // `token=…`, `api_key: "…"`, `"client_secret":"…"`, `PASSWORD=…` — redact the VALUE, keep the key.
    // M10K-011 — exclude backtick `` so inline Markdown code fences are never eaten.
    name: "credential-assignment",
    valueGated: true,
    pattern:
      /\b([\w-]*(?:api[_-]?keys?|secret|tokens?|passwords?|pass[_-]?phrases?|passwd|pwd|authorization|access[_-]?keys?|private[_-]?keys?|client[_-]?secret|credential)[\w-]*)["']?[^\S\r\n]*[:=][^\S\r\n]*["']?[^\s"'`,}{]+/gi,
    replace: "$1=[redacted]",
  },
  {
    // The same assignment after a tool result or argv has been JSON-stringified.
    name: "escaped-credential-assignment",
    valueGated: true,
    pattern:
      /\b([\w-]*(?:api[_-]?keys?|secret|tokens?|passwords?|pass[_-]?phrases?|passwd|pwd|authorization|access[_-]?keys?|private[_-]?keys?|client[_-]?secret|credential)[\w-]*)\\?["']?[^\S\r\n]*[:=][^\S\r\n]*\\?["']?[^\s\\"'`,}{]+/gi,
    replace: "$1=[redacted]",
  },
  {
    // Command receipts frequently preserve argv (--api-key VALUE) instead of key/value syntax.
    name: "credential-argument",
    valueGated: true,
    pattern:
      /(?<![\w-])(--?[\w-]*(?:api[_-]?keys?|secret|tokens?|passwords?|pass[_-]?phrases?|passwd|pwd|authorization|access[_-]?keys?|private[_-]?keys?|client[_-]?secret|credential)[\w-]*[^\S\r\n]+)[^\s]+/gi,
    replace: "$1[redacted]",
  },
  { name: "home-path-unix", pattern: /(?:\/Users\/|\/home\/)[^/\s:"']+/g, replace: "~" },
  { name: "home-path-windows", pattern: /[A-Za-z]:\\Users\\[^\\/\s:"']+/g, replace: "~" },
];

/** The human-readable names of the redaction rules (for the export's redaction receipt). */
export const REDACTION_RULE_NAMES: readonly string[] = REDACTION_RULES.map((rule) => rule.name);

const SEPARATED_ASSIGNMENT_PREFIX_RE = /^\\?["']?[^\S\r\n]*[:=][^\S\r\n]*\\?["']?/u;

/**
 * Strip credentials and home-path usernames from one free-text field. Deterministic and pure — the
 * one place redaction is defined, shared by the ledger recorder, feedback-pack export, and approval cards.
 */
export function redactSensitiveText(text: string): string {
  let out = text;
  for (const rule of REDACTION_RULES) {
    out =
      rule.valueGated !== true
        ? regExpReplace(out, rule.pattern, rule.replace)
        : regExpReplace(
            out,
            rule.pattern,
            (match: string, key: string, offset: number, whole: string) => {
              const separatorAndValue = match.slice(match.indexOf(key) + key.length);
              // OCI/Docker image refs precede the repo segment with `/` and attach a tag/digest with `:`.
              if (offset > 0 && whole[offset - 1] === "/" && separatorAndValue.startsWith(":"))
                return match;
              const value = regExpReplace(separatorAndValue, SEPARATED_ASSIGNMENT_PREFIX_RE, "");
              if (!credentialValueMustBeHidden(value)) return match;
              const prose = credentialAssignmentIsProse({
                before: whole.slice(0, offset),
                separatorAndValue,
                after: whole.slice(offset + match.length),
              });
              if (prose && !looksLikeSecretValue(value)) return match;
              const placeholder = rule.replace.indexOf("$1");
              return placeholder >= 0
                ? `${rule.replace.slice(0, placeholder)}${key}${rule.replace.slice(placeholder + 2)}`
                : rule.replace;
            },
          );
  }
  return out;
}

const URL_USERINFO_REDACT_RE = /\b([a-z][a-z0-9+.-]*):\/\/[^\s/@:]+:[^\s/@]+@/gi;
const SENSITIVE_LOCAL_PATH_REDACT_RE =
  /(?:~|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/(?:\.?(?:aws|config|credentials)|\.omega\/[^\s:]+|\.config\/[^\s:]+|\.ssh\/[^\s:]+)/g;

/** Shared visible-card redaction: credentials, URL userinfo, and sensitive local config paths. */
export function redactApprovalVisibleText(value: string): string {
  return regExpReplace(
    regExpReplace(redactSensitiveText(value), URL_USERINFO_REDACT_RE, "$1://[redacted]@"),
    SENSITIVE_LOCAL_PATH_REDACT_RE,
    "[redacted-local-path]",
  );
}

/** Redact `value` for approval-card display and return how many spans were newly masked. */
export function redactApprovalTextWithCount(value: string): {
  readonly text: string;
  readonly maskedSpans: number;
} {
  const text = redactApprovalVisibleText(value);
  return { text, maskedSpans: countAddedRedactionSpans(value, text) };
}
