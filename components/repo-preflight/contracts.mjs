import { execFile } from "node:child_process";
import process from "node:process";

export const PROFILES = Object.freeze(["fast", "full"]);
export const SURFACES = Object.freeze(["describe", "pr", "check"]);
export const SEVERITIES = Object.freeze(["error", "warning", "info"]);
export const CHECK_STATUSES = Object.freeze(["passed", "failed", "skipped"]);
export const SKIP_REASONS = Object.freeze({
  CAPABILITY_UNAVAILABLE: "capability-unavailable",
  NO_MATCHING_FILES: "no-matching-files",
  PROFILE_EXCLUDED: "profile-excluded",
  FILTERED_OUT: "filtered-out",
});

const DEFAULT_PROCESS_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export class PreflightConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "PreflightConfigurationError";
  }
}

export class CapabilityUnavailableError extends Error {
  constructor(reason, remediation = "") {
    super(reason);
    this.name = "CapabilityUnavailableError";
    this.remediation = remediation;
  }
}

export function createDiagnostic({
  checkId,
  severity = "error",
  file = null,
  line = null,
  message,
  remediation = "",
}) {
  if (typeof checkId !== "string" || checkId.length === 0) {
    throw new PreflightConfigurationError("Diagnostic checkId must be a non-empty string.");
  }
  if (!SEVERITIES.includes(severity)) {
    throw new PreflightConfigurationError(`Invalid diagnostic severity: ${String(severity)}`);
  }
  if (typeof message !== "string" || message.length === 0) {
    throw new PreflightConfigurationError("Diagnostic message must be a non-empty string.");
  }
  return Object.freeze({
    checkId,
    severity,
    file: file === null || file === undefined || file === "" ? null : String(file),
    line: Number.isInteger(line) && line > 0 ? line : null,
    message,
    remediation: typeof remediation === "string" ? remediation : "",
  });
}

export function createCheckResult({
  checkId,
  status,
  diagnostics = [],
  skipReason = null,
  remediation = null,
  durationMs = 0,
  matchedFiles = [],
}) {
  if (!CHECK_STATUSES.includes(status)) {
    throw new PreflightConfigurationError(`Invalid check status: ${String(status)}`);
  }
  return Object.freeze({
    checkId,
    status,
    diagnostics: Object.freeze([...diagnostics]),
    skipReason,
    remediation,
    durationMs: Math.round(durationMs * 100) / 100,
    matchedFiles: Object.freeze([...matchedFiles]),
  });
}

export function validatePreflightCheck(adapter) {
  if (adapter === null || typeof adapter !== "object") {
    throw new PreflightConfigurationError("Preflight adapter must be an object.");
  }
  if (typeof adapter.id !== "string" || !/^[a-z0-9-]+$/u.test(adapter.id)) {
    throw new PreflightConfigurationError(
      `Preflight adapter id must be kebab-case, got ${JSON.stringify(adapter.id)}`,
    );
  }
  if (
    !Array.isArray(adapter.surfaces) ||
    adapter.surfaces.length === 0 ||
    !adapter.surfaces.every((surface) => SURFACES.includes(surface))
  ) {
    throw new PreflightConfigurationError(
      `Preflight adapter "${adapter.id}" must declare valid surfaces.`,
    );
  }
  if (
    !Array.isArray(adapter.profiles) ||
    adapter.profiles.length === 0 ||
    !adapter.profiles.every((profile) => PROFILES.includes(profile))
  ) {
    throw new PreflightConfigurationError(
      `Preflight adapter "${adapter.id}" must declare valid profiles.`,
    );
  }
  for (const methodName of ["matchFiles", "probeCapability", "describe", "run"]) {
    if (typeof adapter[methodName] !== "function") {
      throw new PreflightConfigurationError(
        `Preflight adapter "${adapter.id}" must implement ${methodName}().`,
      );
    }
  }
  return adapter;
}

export function execProcess({
  command,
  args = [],
  cwd = process.cwd(),
  env = process.env,
  timeoutMs = DEFAULT_PROCESS_TIMEOUT_MS,
}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd,
        env,
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER_BYTES,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ status: 0, stdout: stdout ?? "", stderr: stderr ?? "", errorCode: null });
          return;
        }
        const status = typeof error.code === "number" ? error.code : null;
        const errorCode = typeof error.code === "string" ? error.code : null;
        resolve({
          status,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          errorCode,
          timedOut: Boolean(error.killed),
        });
      },
    );
  });
}

export async function probeExecutable({
  command,
  args = ["--version"],
  env = process.env,
  remediation = "",
}) {
  const result = await execProcess({ command, args, env, timeoutMs: 5_000 });
  if (result.status === 0) {
    const version = (result.stdout || result.stderr).split(/\r?\n/u)[0]?.trim() ?? "";
    return { available: true, version };
  }
  const reason =
    result.errorCode === "ENOENT"
      ? `${command} is not installed or not on PATH`
      : `${command} capability probe failed`;
  return {
    available: false,
    reason,
    remediation,
  };
}
