import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

import { listExternalUses } from "#components/workflow-contracts/external-uses.mts";

import { OWNER } from "../shared/github.ts";
import { type Caller, checkOutStandards, clonePublicRepositories, git } from "./check-callers.ts";

const THIS_CHECK = ".github/capabilities/ci-tools/check-contract-versions.ts";
const POLICY = "components/pr-convention-policy/policy.json";
const TEMPLATE = "components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md";
const MANIFEST = "components/preflight-providers/manifest.json";
const CI_WORKFLOWS = `${OWNER}/ci-workflows`;
const CONTRACT_CHECK = ".github/actions/pr-require-checks/check-contract/run.sh";
const CALLED_CHECK =
  /^\.github\/(?:actions\/pr-require-checks\/check-(?:pr-)?contract|workflows\/pr-check-contract-reusable\.ya?ml)$/u;
const LOCKFILE = ".github/workflows/actions.lock";
const GH_STAND_IN = `#!/usr/bin/env bash
case "$*" in
  *graphql*) cat -- "$PULL_REQUEST_ANSWER" ;;
  *) echo '[[]]' ;;
esac
`;

interface Version {
  readonly commit: string;
  readonly checkout: string;
  readonly repositories: string[];
}

interface Rules {
  readonly standards: string;
  readonly commit: string;
}

type Verdict = "pass" | "fail";

interface ContractCase {
  readonly name: string;
  readonly body: string;
  readonly template: string;
  readonly expected: Verdict;
}

interface ActionsLock {
  readonly dependencies?: Readonly<Record<string, { readonly commit: string }>>;
}

export function finishTemplate(template: string): string {
  const finished = template
    .split(/<!--[\s\S]*?(?:-->|$)/u)
    .join(" ")
    .replaceAll(/^(\*\*.+:\*\*)[ \t]*$/gmu, "$1 Done.")
    .replaceAll(/^(## .+)$/gmu, "$1\n\nDone.");
  return `${finished.trim()}\n\nCloses #1\n`;
}

function listCases(before: string, now: string): ContractCase[] {
  const texts = [
    { text: "the finished text in the new form", body: finishTemplate(now), expected: "pass" },
    {
      text: "the finished text in the form before",
      body: finishTemplate(before),
      expected: "pass",
    },
    { text: "the untouched template", body: now, expected: "fail" },
  ] as const;
  const templates = new Map([
    [now, "after"],
    [before, before === now ? "before and after" : "before"],
  ]);
  return [...templates].flatMap(([template, moment]) =>
    texts.map(({ text, body, expected }) => ({
      name: `${text}, ${moment} the sync of the template`,
      body,
      template,
      expected,
    })),
  );
}

function listRefs({ repository, clone }: Caller): string[] {
  if (repository === CI_WORKFLOWS) return [git(clone, "rev-parse", "HEAD").trim()];
  const lockfile = path.join(clone, LOCKFILE);
  const lock = fs.existsSync(lockfile)
    ? (parseYaml(fs.readFileSync(lockfile, "utf8")) as ActionsLock | null)
    : null;
  const refs = listExternalUses(clone)
    .filter((use) => `${use.owner}/${use.repo}` === CI_WORKFLOWS && CALLED_CHECK.test(use.path))
    .map(({ ref }) => {
      const locked = lock?.dependencies?.[`${CI_WORKFLOWS}@${ref}`]?.commit;
      return locked?.replace(/^sha1-/u, "") ?? ref;
    });
  return [...new Set(refs)];
}

function checkOutRef(ref: string, directory: string): string {
  git(".", "init", "--quiet", "--", directory);
  const url = `https://github.com/${CI_WORKFLOWS}.git`;
  git(directory, "fetch", "--quiet", "--depth", "1", "--no-tags", "--", url, ref);
  git(directory, "checkout", "--quiet", "--detach", "FETCH_HEAD");
  return git(directory, "rev-parse", "HEAD").trim();
}

function checkOutVersions(callers: readonly Caller[], directory: string): Version[] {
  const byRef = new Map<string, string[]>();
  for (const caller of callers) {
    for (const ref of listRefs(caller)) {
      byRef.set(ref, [...(byRef.get(ref) ?? []), caller.repository]);
    }
  }
  const versions = new Map<string, Version>();
  for (const [index, [ref, repositories]] of [...byRef].entries()) {
    const checkout = path.join(directory, String(index));
    const commit = checkOutRef(ref, checkout);
    const known = versions.get(commit);
    if (known) known.repositories.push(...repositories);
    else versions.set(commit, { commit, checkout, repositories });
  }
  return [...versions.values()];
}

function answerPullRequest({ body, template }: ContractCase): string {
  const pullRequest = {
    title: "docs: fixture",
    body,
    author: { __typename: "User", login: "fixture" },
    labels: { totalCount: 0, nodes: [] },
    comments: { totalCount: 0, nodes: [] },
  };
  const pullRequestTemplates = [{ filename: "PULL_REQUEST_TEMPLATE.md", body: template }];
  return JSON.stringify({ data: { repository: { pullRequest, pullRequestTemplates } } });
}

function runContractCheck(
  { checkout }: Version,
  contractCase: ContractCase,
  { standards, commit }: Rules,
): { readonly result: string; readonly log: string } {
  const scratch = `${checkout}-run`;
  const bin = path.join(scratch, "bin");
  const answer = path.join(scratch, "answer.json");
  const output = path.join(scratch, "output");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "gh"), GH_STAND_IN, { mode: 0o755 });
  fs.writeFileSync(answer, answerPullRequest(contractCase));
  fs.writeFileSync(output, "");
  const { GITHUB_STEP_SUMMARY: _summary, GITHUB_TOKEN: _token, ...env } = process.env;
  const { stdout, stderr } = spawnSync("bash", [path.join(checkout, CONTRACT_CHECK)], {
    cwd: scratch,
    encoding: "utf8",
    env: {
      ...env,
      ASSET_CACHE_DIR: path.join(scratch, "cache"),
      BASE_REF: "",
      EVENT_NAME: "pull_request",
      GH_TOKEN: "fixture",
      GITHUB_OUTPUT: output,
      GITHUB_PATH: path.join(scratch, "path"),
      OPTIONS_JSON: JSON.stringify({ "title-mode": "off", "linkage-mode": "enforce" }),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
      PR_BASE_REPO_FULL_NAME: "fixture/fixture",
      PR_BASE_REPO_ID: "1",
      PR_HEAD_REF: "fixture",
      PR_HEAD_REPO_FULL_NAME: "fixture/fixture",
      PR_HEAD_REPO_ID: "1",
      PR_NUMBER: "1",
      PULL_REQUEST_ANSWER: answer,
      REPOSITORY: "fixture/fixture",
      RUNNER_TEMP: scratch,
      STANDARDS_DIR: standards,
      STANDARDS_REF: commit,
    },
  });
  const result = /^linkage=(\w+)$/mu.exec(fs.readFileSync(output, "utf8"))?.[1] ?? "no result";
  return { result, log: `${stdout}${stderr}` };
}

const quoteLog = (log: string): string =>
  log.trimEnd().replaceAll("::", ": :").replaceAll(/^/gmu, "  ");

function findVersions(directory: string, synced: Caller): Version[] | undefined {
  try {
    const callers = [synced, ...clonePublicRepositories(path.join(directory, "clones"))];
    return checkOutVersions(callers, path.join(directory, "versions"));
  } catch (error) {
    process.exitCode = 1;
    process.stdout.write(
      `${quoteLog(String(error))}\n::error title=Callers::Could not read the versions of PR Check Contract in use, as shown above. No text was tested, so this says nothing about the rules. Fix: re-run this job. If the same read fails again, correct the reference that it names. Not a fix: removing this check.\n`,
    );
    return undefined;
  }
}

function runBefore(version: Version, baseCase: ContractCase, rules: Rules): Verdict | undefined {
  const { result, log } = runContractCheck(version, baseCase, rules);
  if (result === "pass" || result === "fail") return result;
  process.exitCode = 1;
  process.stdout.write(
    `${quoteLog(log)}\n::error title=Callers::PR Check Contract at ${CI_WORKFLOWS}@${version.commit}, used in ${version.repositories.join(", ")}, gives no verdict (${result}) even with the rules before this change, as shown above. So this says nothing about the rules. Fix: re-run this job, because a download may have failed. If it fails again, move those repositories to a version that works. Not a fix: removing this check.\n`,
  );
  return undefined;
}

function reportVersion(
  version: Version,
  cases: readonly ContractCase[],
  { rules, before }: { readonly rules: Rules; readonly before: Verdict },
): void {
  const users = version.repositories.join(", ");
  const wrong: string[] = [];
  for (const contractCase of cases) {
    const { name, expected } = contractCase;
    const { result, log } = runContractCheck(version, contractCase, rules);
    process.stdout.write(`${name}: ${result}, expected ${expected}\n`);
    if (result === expected) continue;
    wrong.push(`${name} (${result}, expected ${expected})`);
    process.stdout.write(`${quoteLog(log)}\n`);
  }
  if (wrong.length === 0) return;
  process.exitCode = 1;
  const advice =
    before === "pass"
      ? "Fix: keep what that version reads, or first move those repositories to a version that accepts both forms."
      : "It already refused a finished text with the rules before this change, so this change is not the cause. Fix: restore what that version reads, or move those repositories to a version that works.";
  process.stdout.write(
    `::error title=Callers::With the rules of this change, PR Check Contract at ${CI_WORKFLOWS}@${version.commit}, used in ${users}, gives the wrong result for ${wrong.join("; ")}, as shown above. ${advice} Not a fix: removing this check.\n`,
  );
}

function main(): void {
  const branch = (process.env.BASE_REF ?? "").replace(/^refs\/heads\//u, "");
  if (!branch) return;
  const base = git(".", "merge-base", `origin/${branch}`, "HEAD").trim();
  const scope = [POLICY, TEMPLATE, MANIFEST, THIS_CHECK];
  if (git(".", "diff", "--name-only", base, "HEAD", "--", ...scope) === "") return;

  const work = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "contract-"));
  try {
    const commit = git(".", "rev-parse", "HEAD").trim();
    const standards = path.join(work, "standards");
    checkOutStandards(base, path.join(standards, base));
    const changed = checkOutStandards("HEAD", path.join(standards, commit));
    const versions = findVersions(work, {
      repository: `${OWNER}/standards and each repository with its synced caller`,
      clone: changed,
    });
    if (!versions) return;
    if (versions.length === 0) {
      process.exitCode = 1;
      process.stdout.write(
        `::error title=Callers::No repository calls PR Check Contract, so this check would prove nothing. Fix: correct the search in ${THIS_CHECK}. Not a fix: removing this check.\n`,
      );
      return;
    }
    const before = git(".", "show", `${base}:${TEMPLATE}`);
    const baseCase: ContractCase = {
      name: "the finished text with the rules before",
      body: finishTemplate(before),
      template: before,
      expected: "pass",
    };
    const cases = listCases(before, fs.readFileSync(path.join(changed, TEMPLATE), "utf8"));
    for (const version of versions) {
      process.stdout.write(
        `PR Check Contract ${version.commit}, used in ${version.repositories.join(", ")}\n`,
      );
      const verdict = runBefore(version, baseCase, { standards, commit: base });
      if (verdict) reportVersion(version, cases, { rules: { standards, commit }, before: verdict });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
