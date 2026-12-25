import { existsSync } from "node:fs";
import path from "node:path";

import {
  CapabilityUnavailableError,
  createDiagnostic,
  execProcess,
  probeExecutable,
} from "../contracts.mjs";

const CHECK_ID = "powershell-analyzer";
const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../../..");
const DEFAULT_SETTINGS_PATH = path.join(STANDARDS_ROOT, "PSScriptAnalyzerSettings.psd1");
const CUSTOM_RULES_PATH = path.join(STANDARDS_ROOT, "components", "psscriptanalyzer", "rules");
const RUNNER_SCRIPT_PATH = path.join(import.meta.dirname, "Invoke-PreflightPssa.ps1");
const POWERSHELL_EXT_RE = /\.(?:ps1|psm1|psd1)$/iu;
const ANALYZER_MISSING_STATUS = 3;
const REMEDIATION =
  "Install PowerShell 7.6+ and PSScriptAnalyzer (Install-Module PSScriptAnalyzer -Scope CurrentUser).";

function resolveSettingsPath(repoRoot) {
  const repoLocal = path.join(repoRoot, "PSScriptAnalyzerSettings.psd1");
  return existsSync(repoLocal) ? repoLocal : DEFAULT_SETTINGS_PATH;
}

function mapSeverity(psSeverity) {
  const normalized = String(psSeverity ?? "").toLowerCase();
  if (normalized === "information") {
    return "info";
  }
  return "error";
}

export const powershellAnalyzerAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => POWERSHELL_EXT_RE.test(file)),
  probeCapability: async (repoContext = {}) => {
    const command = repoContext.env?.PWSH_BIN || "pwsh";
    const probe = await probeExecutable({
      command,
      args: ["--version"],
      env: repoContext.env,
      remediation: REMEDIATION,
    });
    if (!probe.available) {
      return {
        available: false,
        reason: "pwsh is unavailable",
        remediation: REMEDIATION,
      };
    }
    return { available: true, command, version: probe.version };
  },
  describe: () => ({
    checkId: CHECK_ID,
    summary: "Analyzes PowerShell files using PSScriptAnalyzer settings and standards custom rules",
    fileGlobs: ["**/*.{ps1,psm1,psd1}"],
  }),
  run: async (matchedFiles, repoContext) => {
    const existingFiles = matchedFiles.filter((file) =>
      existsSync(path.join(repoContext.repoRoot, file)),
    );
    if (existingFiles.length === 0) {
      return [];
    }
    const command = repoContext.env?.PWSH_BIN || "pwsh";
    const settingsPath = resolveSettingsPath(repoContext.repoRoot);
    const absoluteFiles = existingFiles.map((file) => path.resolve(repoContext.repoRoot, file));
    const fileByAbsolute = new Map(absoluteFiles.map((abs, index) => [abs, existingFiles[index]]));
    const result = await execProcess({
      command,
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        RUNNER_SCRIPT_PATH,
        settingsPath,
        CUSTOM_RULES_PATH,
        ...absoluteFiles,
      ],
      cwd: repoContext.repoRoot,
      env: repoContext.env,
    });
    if (result.status === ANALYZER_MISSING_STATUS) {
      throw new CapabilityUnavailableError("PSScriptAnalyzer module is unavailable", REMEDIATION);
    }
    if (result.status !== 0 && /#Requires|does not meet the minimum/iu.test(result.stderr)) {
      throw new CapabilityUnavailableError(
        "PowerShell 7.6+ is required to run PSScriptAnalyzer preflight",
        REMEDIATION,
      );
    }
    const payload = result.stdout.trim();
    if (result.status !== 0) {
      const detail = (result.stderr || payload || "no output").trim().split(/\r?\n/u)[0];
      return [
        createDiagnostic({
          checkId: CHECK_ID,
          severity: "error",
          file: null,
          line: null,
          message: `PSScriptAnalyzer execution failed (exit ${String(result.status ?? result.errorCode)}): ${detail}`,
          remediation: REMEDIATION,
        }),
      ];
    }
    if (payload.length === 0) {
      return [];
    }
    const items = JSON.parse(payload);
    return items.map((item) =>
      createDiagnostic({
        checkId: CHECK_ID,
        severity: mapSeverity(item.severity),
        file: fileByAbsolute.get(item.file) ?? item.file ?? null,
        line: typeof item.line === "number" ? item.line : null,
        message: `[${item.rule}] ${item.message}`,
        remediation: "Fix the PSScriptAnalyzer finding according to PSScriptAnalyzerSettings.psd1.",
      }),
    );
  },
});
