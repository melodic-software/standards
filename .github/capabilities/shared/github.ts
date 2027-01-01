import { spawnSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

export type GhApi = (args: readonly string[], body?: Record<string, unknown>) => unknown;

export const OWNER = "melodic-software";
const MAX_ATTEMPTS = 3;

export function callGhApi(
  args: readonly string[],
  body?: Record<string, unknown>,
  token?: string,
): unknown {
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync("gh", ["api", ...args, ...(body ? ["--input", "-"] : [])], {
      encoding: "utf8",
      input: body ? JSON.stringify(body) : "",
      env: token ? { ...process.env, GH_TOKEN: token } : process.env,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status === 0) return JSON.parse(result.stdout);
    if (body || attempt === MAX_ATTEMPTS) {
      throw new Error(
        `gh api ${args.at(-1) ?? ""} failed: ${result.stderr || String(result.error)}`,
      );
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 1000);
  }
}

export function report(summary: string): void {
  process.stdout.write(summary);
  const { GITHUB_STEP_SUMMARY } = process.env;
  if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, summary, "utf8");
}

export function failRun(message: string): void {
  process.stdout.write(`::error::${message}\n`);
  process.exitCode = 1;
}
