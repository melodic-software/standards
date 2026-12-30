import path from "node:path";

export const MARKDOWN_EXT_RE = /\.md$/iu;

function safeDecodeUriComponent(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function resolveRelativeTarget(sourceFile, filePart) {
  if (filePart === "") {
    return sourceFile;
  }
  const decoded = safeDecodeUriComponent(filePart);
  if (decoded === null || decoded.startsWith("/") || decoded.includes("\\")) {
    return null;
  }
  const sourceDir = path.posix.dirname(sourceFile);
  const joined = sourceDir === "." ? decoded : `${sourceDir}/${decoded}`;
  const normalized = path.posix.normalize(joined);
  if (normalized === ".." || normalized.startsWith("../")) {
    return null;
  }
  return normalized.replace(/\/+$/u, "");
}
