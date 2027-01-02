import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { parse } from "yaml";

import { flatSteps } from "../workflow-contracts/slices/action-calls.mjs";
import { CI_WORKFLOWS_REMEDIATION, findInCiWorkflows } from "./ci-workflows-checkout.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";
import { resolveBase } from "./git-base.mjs";

const CHECK_ID = "filter-coverage";
const ACTION_NAME = "check-filter-coverage";
const ACTION_DIR = `.github/actions/${ACTION_NAME}`;
const WORKFLOWS_DIR = ".github/workflows";
const WORKFLOW_FILE = /\.ya?ml$/u;
const ACTION_REFERENCE = new RegExp(`/${ACTION_NAME}(?:@|$)`, "u");
const ERROR_COMMAND = /^::error[^:]*::(?:check-filter-coverage: )?(?<message>.*)$/mu;

const topLevelName = (file) => file.split("/", 1)[0];

function addsTopLevelPath(repoRoot, files, baseRef) {
  const base = resolveBase({ repoRoot, baseRef });
  const listing = spawnSync("git", ["-C", repoRoot, "ls-tree", "-z", "--name-only", base], {
    encoding: "utf8",
  });
  if (listing.status !== 0) {
    return true;
  }
  const known = new Set(listing.stdout.split("\0"));
  return files.some((file) => !known.has(topLevelName(file)));
}

function coverageSteps(repoRoot) {
  const dir = path.join(repoRoot, WORKFLOWS_DIR);
  let names;
  try {
    names = readdirSync(dir).filter((name) => WORKFLOW_FILE.test(name));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const text = readFileSync(path.join(dir, name), "utf8");
    if (!text.includes(ACTION_NAME)) {
      return [];
    }
    return Object.values(parse(text)?.jobs ?? {})
      .flatMap((job) => flatSteps(job?.steps))
      .filter((step) => ACTION_REFERENCE.test(step.uses ?? ""))
      .map((step) => ({ caller: `${WORKFLOWS_DIR}/${name}`, inputs: step.with ?? {} }));
  });
}

function actionInputs(action, given) {
  const defaults = Object.entries(action.inputs ?? {}).map(([name, spec]) => [name, spec.default]);
  return Object.fromEntries(
    Object.entries({ ...Object.fromEntries(defaults), ...given }).map(([name, value]) => [
      `INPUT_${name.toUpperCase()}`,
      String(value ?? ""),
    ]),
  );
}

function runAction({ repoRoot, actionFile, action, step, env }) {
  const entrypoint = path.join(path.dirname(actionFile), action.runs.main);
  const run = spawnSync(process.execPath, [entrypoint], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...env, ...actionInputs(action, step.inputs) },
  });
  if (run.status === 0) {
    return [];
  }
  const reported = ERROR_COMMAND.exec(run.stdout ?? "")?.groups.message;
  return [
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: reported ? "uncovered-path" : "check-failed",
      severity: "error",
      file: step.inputs.workflow ?? step.caller,
      message: reported ?? `${ACTION_NAME} did not run: ${(run.stderr ?? "").trim()}`,
      remediation: "Apply the Fix in the message; CI Status fails on the same finding.",
    }),
  ];
}

export async function runFilterCoverage({ repoRoot, files, baseRef, env = process.env }) {
  const relevant =
    !Array.isArray(files) ||
    files.some((file) => file.startsWith(`${WORKFLOWS_DIR}/`)) ||
    (files.length > 0 && addsTopLevelPath(repoRoot, files, baseRef));
  const steps = relevant ? coverageSteps(repoRoot) : [];
  if (steps.length === 0) {
    return [];
  }
  const actionFile = findInCiWorkflows(`${ACTION_DIR}/action.yml`, env, repoRoot);
  if (!actionFile) {
    return [
      makeNotCheckedDiagnostic({
        checkId: CHECK_ID,
        rule: "ci-workflows-unavailable",
        message: `Skipped ${CHECK_ID}: ci-workflows checkout not found locally.`,
        remediation: CI_WORKFLOWS_REMEDIATION,
      }),
    ];
  }
  const action = parse(readFileSync(actionFile, "utf8"));
  return steps.flatMap((step) => runAction({ repoRoot, actionFile, action, step, env }));
}
