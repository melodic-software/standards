import { normalizePath } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { resolveSeverity } from "./workflow-yaml.mjs";

const LEGACY_GITHUB_JS_RE = /^\.github\/.+\.(?:[cm]?js)$/u;

export function evaluateLegacyGithubJs(files, mode = DEFAULT_RATCHETS.banLegacyGithubJs) {
  if (mode === "off") return [];
  const severity = resolveSeverity(mode);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!LEGACY_GITHUB_JS_RE.test(normalized)) continue;
    findings.push({
      rule: "ban-legacy-github-js",
      severity,
      file: normalized,
      line: 1,
      actual: 1,
      limit: 0,
      name: normalized,
      message:
        "JavaScript file under .github/. Fix: write it in strict TypeScript (.ts). Not a fix: moving the JavaScript outside .github/.",
    });
  }
  return findings;
}
