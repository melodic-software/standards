#!/usr/bin/env node

import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { ConfigurationError, parseUniqueJson, readJson } from "./policy-input.mjs";
import { actionCallFindings } from "./slices/action-calls.mjs";
import { ACTIONS_LOCK_PATH, finding, utcDay } from "./slices/constants.mjs";
import { auditWorkflowJob } from "./slices/job-auditor.mjs";
import { switchoverFindings } from "./slices/maps-and-permissions.mjs";
import { validatePolicy } from "./slices/policy-validation.mjs";
import {
  pinProvenanceFindings,
  readActionsLock,
  repositoryActionIndex,
  repositoryWorkflowIndex,
} from "./slices/workflow-io.mjs";

export { ConfigurationError, parseUniqueJson, validatePolicy };

const DEFAULT_POLICY_PATH = path.join(import.meta.dirname, "policy.json");

async function repositoryActionFindings(root, { approvedActionContracts: contracts }) {
  const index = await repositoryActionIndex(root);
  return [...index.values()].flatMap(({ file, action, error }) =>
    action
      ? actionCallFindings({ file, scope: action, steps: action.runs?.steps, contracts })
      : finding("action-parse", file, undefined, error),
  );
}

export async function auditRepository({
  root = process.cwd(),
  policyPath = DEFAULT_POLICY_PATH,
  today = new Date().toISOString().slice(0, 10),
} = {}) {
  if (utcDay(today) === undefined) {
    throw new ConfigurationError("today must be a real calendar date (YYYY-MM-DD)");
  }
  const resolvedRoot = path.resolve(root);
  const resolvedPolicy = path.isAbsolute(policyPath)
    ? policyPath
    : path.join(resolvedRoot, policyPath);
  const policy = validatePolicy(await readJson(resolvedPolicy, "runner policy"));
  const findings = [];
  const workflowIndex = await repositoryWorkflowIndex(resolvedRoot);
  const actionsLock = await readActionsLock(resolvedRoot);
  if (actionsLock.error) {
    findings.push(finding("actions-lock-parse", ACTIONS_LOCK_PATH, undefined, actionsLock.error));
  }
  const policyFile = path.relative(resolvedRoot, resolvedPolicy) || path.basename(resolvedPolicy);
  findings.push(...switchoverFindings(policy.approvedReusableWorkflowContracts, today, policyFile));

  for (const { file, workflow, source, error } of workflowIndex.values()) {
    if (source) {
      findings.push(...pinProvenanceFindings(source, file, workflow));
    }
    if (!workflow) {
      findings.push(finding("workflow-parse", file, undefined, error));
      continue;
    }
    for (const [jobId, job] of Object.entries(workflow.jobs)) {
      findings.push(...auditWorkflowJob({ file, workflow, jobId, job, policy, workflowIndex }));
    }
  }
  findings.push(...(await repositoryActionFindings(resolvedRoot, policy)));

  const uniqueFindings = new Map();
  for (const item of findings) {
    const key = [item.file, item.job ?? "", item.rule].join("\0");
    if (!uniqueFindings.has(key)) {
      uniqueFindings.set(key, item);
    }
  }
  return [...uniqueFindings.values()].sort((left, right) =>
    [left.file, left.job ?? "", left.rule, left.message]
      .join("\0")
      .localeCompare([right.file, right.job ?? "", right.rule, right.message].join("\0")),
  );
}

export function parseArguments(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        json: { default: false, type: "boolean" },
        policy: { default: DEFAULT_POLICY_PATH, type: "string" },
        "repository-visibility": { type: "string" },
        root: { default: process.cwd(), type: "string" },
      },
      strict: true,
    });
    return {
      root: values.root,
      policyPath: values.policy,
      json: values.json,
    };
  } catch (error) {
    throw new ConfigurationError(error instanceof Error ? error.message : String(error));
  }
}

async function main() {
  try {
    const { json, ...options } = parseArguments(process.argv.slice(2));
    const findings = await auditRepository(options);
    if (json) {
      process.stdout.write(`${JSON.stringify({ findings, ok: findings.length === 0 }, null, 2)}\n`);
    } else if (findings.length === 0) {
      process.stdout.write("Runner policy passed.\n");
    } else {
      for (const item of findings) {
        const location = item.job ? `${item.file}#${item.job}` : item.file;
        process.stderr.write(`${location}: ${item.rule}: ${item.message}\n`);
      }
    }
    process.exitCode = findings.length === 0 ? 0 : 1;
  } catch (error) {
    const output = error instanceof Error ? error.message : String(error);
    process.stderr.write(`runner-policy: ${output}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
