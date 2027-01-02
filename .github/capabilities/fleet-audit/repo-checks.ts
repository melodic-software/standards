import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import type { ExternalUse } from "#components/workflow-contracts/external-uses.mts";

import { findPlace, type ZizmorFinding } from "../shared/zizmor-findings.ts";
import { DEPENDABOT_ANALYZER, type RepoRecord, resolveMergeConfigScript } from "./fleet-plan.ts";
import { fetchCalledActions, type ReadTokens } from "./nested-actions.ts";

export type CheckOutcome = "pass" | "findings" | "error";

const DEPENDABOT_COMMAND = `node ${DEPENDABOT_ANALYZER} --root <clone of the repository> --repository <owner/name>`;
const ZIZMOR_OVERLAY_CANDIDATES = [
  path.join(".github", "zizmor.yaml"),
  path.join(".github", "zizmor.yml"),
  "zizmor.yaml",
  "zizmor.yml",
] as const;
const BASE_RULE_PATTERN = /^ {2}(?:unpinned-uses|dependabot-cooldown):/mu;

function hasZizmorInputs(dir: string): boolean {
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || !fs.existsSync(current)) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (
        /^(?:action|dependabot)\.ya?ml$/u.test(entry.name) ||
        (full.includes(`${path.sep}workflows${path.sep}`) && /\.ya?ml$/u.test(entry.name))
      ) {
        return true;
      }
    }
  }
  return false;
}

export function cloneRepository(repo: string, token: string): { dir: string; paths: string[] } {
  const dest = path.join(process.env.RUNNER_TEMP || "/tmp", "repos", repo);
  fs.rmSync(dest, { recursive: true, force: true });
  execFileSync(
    "gh",
    [
      "repo",
      "clone",
      `melodic-software/${repo}`,
      dest,
      "--",
      "--depth",
      "1",
      "--sparse",
      "--quiet",
    ],
    { stdio: "inherit", env: { ...process.env, GH_TOKEN: token } },
  );
  const hasHead =
    spawnSync("git", ["-C", dest, "rev-parse", "-q", "--verify", "HEAD"], { stdio: "ignore" })
      .status === 0;
  if (hasHead) {
    execFileSync("git", ["-C", dest, "sparse-checkout", "add", ".github"], { stdio: "inherit" });
  }
  const paths: string[] = [];
  for (const candidate of [path.join(dest, "action.yml"), path.join(dest, "action.yaml")]) {
    if (fs.existsSync(candidate)) paths.push(candidate);
  }
  if (hasZizmorInputs(path.join(dest, ".github"))) {
    paths.push(path.join(dest, ".github"));
  }
  return { dir: dest, paths };
}

function findZizmorOverlay(targetDir: string): string | null {
  for (const rel of ZIZMOR_OVERLAY_CANDIDATES) {
    const candidate = path.join(targetDir, rel);
    if (!fs.existsSync(candidate)) continue;
    const text = fs.readFileSync(candidate, "utf8");
    if (BASE_RULE_PATTERN.test(text)) {
      const localOverlay = path.join(targetDir, ".github", "zizmor-local.yaml");
      return fs.existsSync(localOverlay) ? localOverlay : candidate;
    }
    return candidate;
  }
  return null;
}

export function resolveZizmorConfigPath(targetDir: string, stem = "zizmor-merged"): string {
  const overlay = findZizmorOverlay(targetDir);
  if (overlay === null) {
    return ".github/zizmor.yaml";
  }
  const merged = path.join(process.env.RUNNER_TEMP || "/tmp", `${stem}.yaml`);
  execFileSync(
    "node",
    [
      resolveMergeConfigScript(process.cwd()),
      "--base",
      ".github/zizmor.yaml",
      "--overlay",
      overlay,
      "--allow-full-config",
      "--output",
      merged,
    ],
    { stdio: "inherit" },
  );
  return merged;
}

function describePlace(finding: ZizmorFinding): string {
  const { file, line } = findPlace(finding);
  if (file === undefined) return "";
  return line === undefined ? ` (${file})` : ` (${file}:${String(line)})`;
}

function disarmLogCommands(text: string): string {
  return text.replaceAll("##[", "## [").replaceAll(/^([\s\x85]*)::/gmu, "$1: :");
}

function runOnlineZizmor(
  zizmorBin: string,
  configPath: string,
  args: readonly string[],
  token: string,
): { exit: string; findings: ZizmorFinding[] } | undefined {
  const res = spawnSync(
    zizmorBin,
    [
      "--collect=all",
      ...["--config", configPath],
      ...["--format", "json-v1"],
      ...["--persona", "regular"],
      ...args,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GH_TOKEN: token } },
  );
  process.stderr.write(disarmLogCommands(res.stderr ?? ""));
  const exit = String(res.status);
  let findings: ZizmorFinding[];
  try {
    const report: unknown = JSON.parse(res.stdout ?? "");
    if (
      !Array.isArray(report) ||
      !report.every((item) => item !== null && typeof item === "object")
    )
      throw new TypeError("not a list of findings");
    findings = report;
  } catch {
    process.stdout.write(`::error::zizmor emitted unparsable output (exit ${exit})\n`);
    return undefined;
  }
  if (findings.length === 0 && res.status !== 0) {
    process.stdout.write(`::error::zizmor exited ${exit} without reporting a finding\n`);
    return undefined;
  }
  return { exit, findings };
}

export function runZizmorOnTarget(
  zizmorBin: string,
  configPath: string,
  paths: string[],
  token: string,
): CheckOutcome {
  const run = runOnlineZizmor(zizmorBin, configPath, paths, token);
  if (run === undefined) return "error";
  const { exit, findings } = run;
  if (findings.length === 0) return "pass";
  for (const item of findings) {
    process.stdout.write(
      `::error::zizmor: ${item.ident ?? "finding"}: ${item.desc ?? ""}${describePlace(item)}\n`,
    );
  }
  process.stdout.write(
    `::error::zizmor reported ${String(findings.length)} finding(s) (exit ${exit})\n`,
  );
  return "findings";
}

function hasCalledYaml(dir: string): boolean {
  return fs.readdirSync(dir, { recursive: true }).some((file) => /\.ya?ml$/u.test(String(file)));
}

function runNestedAdvisoryCheck(
  calledDir: string,
  repository: string,
  zizmorBin: string,
  token: string,
): CheckOutcome {
  if (!hasCalledYaml(calledDir)) return "pass";
  const run = runOnlineZizmor(zizmorBin, ".github/zizmor.yaml", ["--no-ignores", calledDir], token);
  if (run === undefined) return "error";
  const vulnerable = run.findings.filter(({ ident }) => ident === "known-vulnerable-actions");
  for (const finding of vulnerable) {
    const { file = "", line } = findPlace(finding);
    const primary = finding.locations?.find(({ symbolic }) => symbolic?.kind === "Primary");
    const text = `${path.relative(calledDir, file)}:${String(line)}: ${primary?.concrete?.feature ?? ""} (${primary?.symbolic?.annotation ?? ""})`;
    process.stdout.write(`::error::VULNERABLE: ${repository}: ${disarmLogCommands(text)}\n`);
  }
  if (vulnerable.length === 0) return "pass";
  process.stdout.write(
    "Fix: each VULNERABLE line above names a called action, its file and line, the nested action there and its advisory. Move a third-party action to a release that calls a patched version; if none does, replace the action. Correct a melodic-software action in its own repository. Calling the same release by tag is not a fix.\n",
  );
  return "findings";
}

export function runPinSweepForDir(
  dir: string,
  zizmorBin: string,
): { rc: number; outcome: CheckOutcome } {
  const res = spawnSync(
    "bash",
    ["components/zizmor/sweep.sh", "--config", ".github/zizmor.yaml", dir],
    { encoding: "utf8", env: { ...process.env, ZIZMOR: zizmorBin } },
  );
  process.stderr.write(disarmLogCommands(res.stderr ?? ""));
  const output = disarmLogCommands(res.stdout ?? "");
  process.stdout.write(output);
  const rc = res.status ?? 2;
  const unpinned = output.split(/\r?\n/u).filter((line) => line.startsWith("UNPINNED: "));
  for (const line of unpinned) {
    process.stdout.write(`::error::${line} (see components/zizmor/README.md)\n`);
  }
  if (unpinned.length > 0) return { rc, outcome: "findings" };
  if (rc === 0) return { rc, outcome: "pass" };
  process.stdout.write(`::error::pin sweep exited ${String(rc)} without reporting a finding\n`);
  return { rc, outcome: "error" };
}

export function runNestedActionCheck(
  listUses: () => ExternalUse[],
  repository: string,
  zizmorBin: string,
  tokens: ReadTokens,
): CheckOutcome {
  const calledDir = path.join(process.env.RUNNER_TEMP || "/tmp", "called-actions", repository);
  try {
    const unread = fetchCalledActions(listUses(), calledDir, tokens);
    for (const line of unread) {
      process.stdout.write(
        `::error::called action not read, so its nested actions are unchecked: ${disarmLogCommands(line)}\n`,
      );
    }
    const advisories = runNestedAdvisoryCheck(calledDir, repository, zizmorBin, tokens.publicToken);
    const { outcome: pins } = runPinSweepForDir(calledDir, zizmorBin);
    if (pins === "findings") {
      process.stdout.write(
        "Fix: each UNPINNED line above names a called action, its file and line, and the nested action there. Move a third-party action to a release that pins its nested actions by full commit SHA; if none does, replace the action. Correct a melodic-software action in its own repository. Calling the same action by tag is not a fix.\n",
      );
    }
    const outcomes = [advisories, pins];
    if (outcomes.includes("findings")) return "findings";
    return unread.length > 0 || outcomes.includes("error") ? "error" : "pass";
  } catch (error) {
    process.stdout.write(
      `::error::nested actions are unchecked: ${disarmLogCommands(String(error))}\n`,
    );
    return "error";
  } finally {
    fs.rmSync(calledDir, { recursive: true, force: true });
  }
}

function analyzeDependabot(root: string, repository: string) {
  const res = spawnSync(
    process.execPath,
    [
      DEPENDABOT_ANALYZER,
      "--root",
      root,
      "--repository",
      `melodic-software/${repository}`,
      "--json",
    ],
    { encoding: "utf8" },
  );
  return { ...res, hasVerdict: (res.status === 0 || res.status === 1) && res.stdout !== "" };
}

export function runDependabotPolicy(dir: string, repo: RepoRecord): CheckOutcome {
  const res = analyzeDependabot(dir, repo.repository);
  if (!res.hasVerdict && analyzeDependabot(process.cwd(), "standards").hasVerdict) {
    process.stdout.write(
      `::error::.github/dependabot.yml or .github/dependabot-policy.json: unreadable-settings: the Dependabot policy check cannot read the repository's settings. Fix: run \`${DEPENDABOT_COMMAND}\` in standards after \`npm run install:deps\`, then correct the file that its error names. Deleting .github/dependabot.yml is not a fix.\n${res.stderr}`,
    );
    return "findings";
  }
  if (res.stderr) process.stderr.write(res.stderr);
  if (!res.hasVerdict) {
    process.stdout.write(
      `::error::the Dependabot policy check exited ${String(res.status)} without a verdict, also on standards itself. Fix: run \`${DEPENDABOT_COMMAND}\` in standards after \`npm run install:deps\`, then correct the analyzer or policy file that its error names. Leaving the repository out of the audit is not a fix.\n`,
    );
    return "error";
  }
  if (res.status === 0) return "pass";
  const { findings } = JSON.parse(res.stdout) as {
    findings: { file: string; rule: string; entry?: string; message: string }[];
  };
  for (const { file, rule, entry, message } of findings) {
    const location = entry === undefined ? file : `${file}#${entry}`;
    process.stdout.write(`::error::${location}: ${rule}: ${message}\n`);
  }
  process.stdout.write(
    `Fix: where a finding names its own fix, apply that one. Otherwise add or correct .github/dependabot.yml so that it meets components/dependabot-policy/README.md, then run \`${DEPENDABOT_COMMAND}\` in standards after \`npm run install:deps\`; it prints every finding in full. Deleting an updates entry, or adding an exception whose reason is not true, is not a fix.\n`,
  );
  return "findings";
}
