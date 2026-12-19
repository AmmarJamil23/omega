import path from "node:path";

/**
 * Normalize a path for containment comparisons without changing the filesystem path used for I/O.
 * Windows accepts several spellings for the same filesystem path; native realpath calls below are
 * still responsible for resolving aliases such as 8.3 names and junctions.
 */
export function normalizePathForContainment(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return path.normalize(value);

  let normalized = value.replaceAll("/", "\\");
  if (normalized.startsWith("\\\\?\\UNC\\")) {
    normalized = `\\\\${normalized.slice("\\\\?\\UNC\\".length)}`;
  } else if (normalized.startsWith("\\\\?\\")) {
    normalized = normalized.slice("\\\\?\\".length);
  } else if (normalized.startsWith("\\\\.\\UNC\\")) {
    normalized = `\\\\${normalized.slice("\\\\.\\UNC\\".length)}`;
  } else if (normalized.startsWith("\\\\.\\") && /^[A-Za-z]:\\/.test(normalized.slice("\\\\.\\".length))) {
    normalized = normalized.slice("\\\\.\\".length);
  }
  return path.win32.normalize(normalized).toLowerCase();
}

/**
 * Returns true when candidate is root itself or a descendant of root. On Windows comparison is
 * case-insensitive and accepts drive-letter, UNC, extended-length and device path spellings.
 */
export function isPathInsideRoot(root: string, candidate: string, platform: NodeJS.Platform = process.platform): boolean {
  const normalizedRoot = normalizePathForContainment(root, platform);
  const normalizedCandidate = normalizePathForContainment(candidate, platform);
  const pathApi = platform === "win32" ? path.win32 : path;
  const separator = platform === "win32" ? "\\" : path.sep;
  const rootName = pathApi.parse(normalizedRoot).root;
  return normalizedRoot === rootName
    ? normalizedCandidate.startsWith(normalizedRoot)
    : normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${separator}`);
}

/** Returns true only for a non-root descendant of root. */
export function isPathStrictlyInsideRoot(root: string, candidate: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!isPathInsideRoot(root, candidate, platform)) return false;
  return normalizePathForContainment(root, platform) !== normalizePathForContainment(candidate, platform);
}
