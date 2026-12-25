import { existsSync } from "node:fs";
import path from "node:path";

import { batchPaths, createDiagnostic, execProcess, probeExecutable } from "../contracts.mjs";

const CHECK_ID = "ast-grep";
const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../../..");
const SG_CONFIG_PATH = path.join(STANDARDS_ROOT, "components", "ast-grep", "sgconfig.yaml");
const LOCAL_AST_GREP_BIN = path.join(STANDARDS_ROOT, "node_modules", ".bin", "ast-grep");
const SUPPORTED_EXT_RE = /\.(?:cs|go|py|sh|bash|js|jsx|mjs|cjs|ts|tsx|mts|cts)$/iu;

function resolveAstGrepCommand(env) {
  if (env?.AST_GREP_BIN) {
    return env.AST_GREP_BIN;
  }
  return "ast-grep";
}

async function findExecutable(env) {
  const primary = resolveAstGrepCommand(env);
  const probe = await probeExecutable({
    command: primary,
    args: ["--version"],
    env,
    remediation: "Install ast-grep on PATH or run 'npm ci' inside melodic-software/standards.",
  });
  if (probe.available) {
    return { available: true, command: primary, version: probe.version };
  }
  if (!env?.AST_GREP_BIN && existsSync(LOCAL_AST_GREP_BIN)) {
    const localProbe = await probeExecutable({
      command: LOCAL_AST_GREP_BIN,
      args: ["--version"],
      env,
    });
    if (localProbe.available) {
      return { available: true, command: LOCAL_AST_GREP_BIN, version: localProbe.version };
    }
  }
  return probe;
}

export const astGrepAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => SUPPORTED_EXT_RE.test(file)),
  probeCapability: async (repoContext = {}) => findExecutable(repoContext.env),
  describe: () => ({
    checkId: CHECK_ID,
    summary:
      "Runs standards ast-grep structural rules across C#, Go, Python, Shell, JavaScript, and TypeScript",
    fileGlobs: [
      "**/*.cs",
      "**/*.go",
      "**/*.py",
      "**/*.{sh,bash}",
      "**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
    ],
  }),
  run: async (matchedFiles, repoContext) => {
    const existingFiles = matchedFiles.filter((file) =>
      existsSync(path.join(repoContext.repoRoot, file)),
    );
    if (existingFiles.length === 0) {
      return [];
    }
    const resolved = await findExecutable(repoContext.env);
    if (!resolved.available) {
      return [];
    }
    const diagnostics = [];
    for (const batch of batchPaths(existingFiles)) {
      const result = await execProcess({
        command: resolved.command,
        args: ["scan", "--config", SG_CONFIG_PATH, "--json=compact", "--", ...batch],
        cwd: repoContext.repoRoot,
        env: repoContext.env,
      });
      const payload = result.stdout.trim();
      if (payload.startsWith("[")) {
        const matches = JSON.parse(payload);
        diagnostics.push(
          ...matches.map((item) =>
            createDiagnostic({
              checkId: CHECK_ID,
              severity: item.severity === "warning" ? "warning" : "error",
              file: item.file ?? null,
              line: typeof item.range?.start?.line === "number" ? item.range.start.line + 1 : null,
              message: `[${item.ruleId}] ${item.message}`,
              remediation:
                item.note ?? "Refactor the matched construct to satisfy the ast-grep rule.",
            }),
          ),
        );
        continue;
      }
      if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || "no output").trim().split(/\r?\n/u)[0];
        diagnostics.push(
          createDiagnostic({
            checkId: CHECK_ID,
            severity: "error",
            file: null,
            line: null,
            message: `ast-grep execution failed (exit ${String(result.status ?? result.errorCode)}): ${detail}`,
            remediation: "Verify ast-grep installation and components/ast-grep/sgconfig.yaml.",
          }),
        );
        return diagnostics;
      }
    }
    return diagnostics;
  },
});
