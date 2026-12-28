import path from "node:path";

import { extractHeadings } from "./markdown.mjs";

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

function getHeadingSlugs(filePath, fileMap, slugCache) {
  if (slugCache.has(filePath)) {
    return slugCache.get(filePath);
  }
  const content = fileMap.get(filePath);
  if (typeof content !== "string") {
    return null;
  }
  const slugs = new Set(extractHeadings(content).map((heading) => heading.slug.toLowerCase()));
  slugCache.set(filePath, slugs);
  return slugs;
}

function hasTrackedDirectory(dirPath, allPaths) {
  const prefix = `${dirPath}/`;
  for (const candidate of allPaths) {
    if (candidate.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

export function validateRelativeLinks({ sourceFile, links, fileMap, allPaths, slugCache }) {
  const findings = [];
  for (const link of links) {
    const resolved = resolveRelativeTarget(sourceFile, link.filePart);
    if (resolved === null) {
      findings.push({
        rule: "broken-relative-link",
        file: sourceFile,
        line: link.line,
        message: `Relative link "${link.target}" is malformed or escapes the repository root.`,
        remediation: "Update the link target to a valid repo-relative path within the repository.",
      });
      continue;
    }
    const existsAsFile = allPaths.has(resolved);
    const existsAsDir =
      !existsAsFile && link.anchor === "" && hasTrackedDirectory(resolved, allPaths);
    if (!existsAsFile && !existsAsDir) {
      findings.push({
        rule: "broken-relative-link",
        file: sourceFile,
        line: link.line,
        message: `Relative link "${link.target}" resolves to "${resolved}", which is not a tracked file.`,
        remediation: "Point the link to an existing tracked file or remove the stale reference.",
        relatedFiles: [resolved],
      });
      continue;
    }
    if (link.anchor === "" || !existsAsFile || !MARKDOWN_EXT_RE.test(resolved)) {
      continue;
    }
    const slugs = getHeadingSlugs(resolved, fileMap, slugCache);
    const decodedAnchor = safeDecodeUriComponent(link.anchor);
    const normalizedAnchor = (decodedAnchor ?? link.anchor).toLowerCase();
    if (slugs !== null && !slugs.has(normalizedAnchor)) {
      findings.push({
        rule: "broken-link-anchor",
        file: sourceFile,
        line: link.line,
        message: `Link anchor "#${link.anchor}" in "${link.target}" does not match any heading in "${resolved}".`,
        remediation: `Update the "#${link.anchor}" fragment to match an existing heading anchor in "${resolved}".`,
        relatedFiles: [resolved],
      });
    }
  }
  return findings;
}
