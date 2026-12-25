import { existsSync } from "node:fs";
import path from "node:path";

import { batchPaths, createDiagnostic, execProcess, probeExecutable } from "../contracts.mjs";

const CHECK_ID = "zizmor";
const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../../..");
const DEFAULT_ZIZMOR_CONFIG = path.join(STANDARDS_ROOT, ".github", "zizmor.yaml");
const RELEVANT_FILE_RE =
  /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.github\/actions\/.+\/action\.ya?ml|\.github\/dependabot\.ya?ml|action\.ya?ml)$/u;

function resolveZizmorConfig(repoRoot) {
  for (const candidate of [".github/zizmor.yaml", ".github/zizmor.yml"]) {
    const full = path.join(repoRoot, candidate);
    if (existsSync(full)) {
      return full;
    }
  }
  return DEFAULT_ZIZMOR_CONFIG;
}

function mapSeverity(raw) {
  const normalized = String(raw ?? "").toLowerCase();
  if (normalized === "informational") {
    return "info";
  }
  if (normalized === "low") {
    return "warning";
  }
  return "error";
}

export function parseZizmorJson(stdout) {
  const payload = stdout.trim();
  if (payload.length === 0) {
    return [];
  }
  const findings = JSON.parse(payload);
  return findings.map((item) => {
    const firstLocation = Array.isArray(item.locations) ? item.locations[0] : null;
    const file = firstLocation?.symbolic?.key?.Local?.verbatim_path ?? null;
    const row = firstLocation?.concrete?.location?.start_point?.row;
    const line = typeof row === "number" ? row + 1 : null;
    return createDiagnostic({
      checkId: CHECK_ID,
      severity: mapSeverity(item.determinations?.severity),
      file,
      line,
      message: `[${item.ident}] ${item.desc}`,
      remediation: item.url ? `See ${item.url}` : "Address the zizmor workflow security finding.",
    });
  });
}

export const zizmorAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => RELEVANT_FILE_RE.test(file)),
  probeCapability: (repoContext = {}) =>
    probeExecutable({
      command: repoContext.env?.ZIZMOR_BIN || "zizmor",
      args: ["--version"],
      env: repoContext.env,
      remediation: "Install zizmor on PATH to run offline GitHub Actions security audits.",
    }),
  describe: () => ({
    checkId: CHECK_ID,
    summary: "Runs zizmor --offline GitHub Actions security audits using org zizmor.yaml",
    fileGlobs: [
      ".github/workflows/*.{yml,yaml}",
      ".github/actions/**/action.{yml,yaml}",
      ".github/dependabot.{yml,yaml}",
      "action.{yml,yaml}",
    ],
  }),
  run: async (matchedFiles, repoContext) => {
    const existingFiles = matchedFiles.filter((file) =>
      existsSync(path.join(repoContext.repoRoot, file)),
    );
    if (existingFiles.length === 0) {
      return [];
    }
    const command = repoContext.env?.ZIZMOR_BIN || "zizmor";
    const configPath = resolveZizmorConfig(repoContext.repoRoot);
    const diagnostics = [];
    for (const batch of batchPaths(existingFiles)) {
      const result = await execProcess({
        command,
        args: [
          "--offline",
          "--no-progress",
          "--quiet",
          "--format",
          "json",
          "--config",
          configPath,
          "--",
          ...batch,
        ],
        cwd: repoContext.repoRoot,
        env: repoContext.env,
      });
      const payload = result.stdout.trim();
      if (payload.startsWith("[")) {
        diagnostics.push(...parseZizmorJson(payload));
        continue;
      }
      if (result.status !== 0) {
        const detail = (result.stderr || payload || "no output").trim().split(/\r?\n/u)[0];
        diagnostics.push(
          createDiagnostic({
            checkId: CHECK_ID,
            severity: "error",
            file: null,
            line: null,
            message: `zizmor execution failed (exit ${String(result.status ?? result.errorCode)}): ${detail}`,
            remediation: "Verify zizmor installation and .github/zizmor.yaml configuration.",
          }),
        );
        return diagnostics;
      }
    }
    return diagnostics;
  },
});
