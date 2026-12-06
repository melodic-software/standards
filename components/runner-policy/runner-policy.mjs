#!/usr/bin/env node

import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { ConfigurationError, parseUniqueJson } from "./policy-input.mjs";
import { readJson, readRepositoryConfig, resolveRepositoryOwner } from "./slices/config-io.mjs";
import { ACTIONS_LOCK_PATH, DEFAULT_CONFIG_PATH, finding, utcDay } from "./slices/constants.mjs";
import { visibilityScopedReusableContractFindings } from "./slices/external-reusable.mjs";
import { auditWorkflowJob, inventoryDriftFindings } from "./slices/job-auditor.mjs";
import { parseLocalReusableWorkflowReference } from "./slices/local-reusable.mjs";
import { switchoverFindings } from "./slices/maps-and-permissions.mjs";
import { validatePolicy, validateRepositoryConfig } from "./slices/policy-validation.mjs";
import {
  pinProvenanceFindings,
  readActionsLock,
  repositoryWorkflowIndex,
} from "./slices/workflow-io.mjs";

export { ConfigurationError, parseUniqueJson, validatePolicy };

const MODULE_DIRECTORY = import.meta.dirname;
const DEFAULT_POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");

export async function auditRepository({
  root = process.cwd(),
  configPath = DEFAULT_CONFIG_PATH,
  policyPath = DEFAULT_POLICY_PATH,
  repositoryVisibility,
  githubRepository,
  today = new Date().toISOString().slice(0, 10),
} = {}) {
  if (utcDay(today) === undefined) {
    throw new ConfigurationError("today must be a real calendar date (YYYY-MM-DD)");
  }
  const resolvedRoot = path.resolve(root);
  const resolvedConfig = path.isAbsolute(configPath)
    ? configPath
    : path.join(resolvedRoot, configPath);
  const resolvedPolicy = path.isAbsolute(policyPath)
    ? policyPath
    : path.join(resolvedRoot, policyPath);
  const basePolicy = validatePolicy(await readJson(resolvedPolicy, "runner policy"));
  if (repositoryVisibility && !new Set(["public", "private"]).has(repositoryVisibility)) {
    throw new ConfigurationError('repository visibility evidence must be "public" or "private"');
  }
  const config = validateRepositoryConfig(
    await readRepositoryConfig(resolvedConfig, { configPath, repositoryVisibility }),
    basePolicy,
  );
  if (repositoryVisibility && repositoryVisibility !== config.visibility) {
    throw new ConfigurationError(
      `repository visibility evidence is ${repositoryVisibility}, but .github/runner-policy.json declares ${config.visibility}`,
    );
  }
  const repositoryOwner = resolveRepositoryOwner(config, githubRepository);
  const policy = { ...basePolicy, repositoryOwner };
  const findings = [];
  const consumedExceptions = new Set();
  const consumedLocalRoutingGrants = new Set();
  const consumedRequiredReusableCallInputs = new Set();
  const workflowIndex = await repositoryWorkflowIndex(resolvedRoot);
  const actionsLock = await readActionsLock(resolvedRoot);
  if (actionsLock.error) {
    findings.push(finding("actions-lock-parse", ACTIONS_LOCK_PATH, undefined, actionsLock.error));
  }
  const policyFile = path.relative(resolvedRoot, resolvedPolicy) || path.basename(resolvedPolicy);
  findings.push(
    ...visibilityScopedReusableContractFindings(policy.approvedReusableWorkflowContracts, {
      visibility: config.visibility,
      repositoryVisibility,
      policyFile,
    }),
    ...switchoverFindings(policy.approvedReusableWorkflowContracts, today, policyFile),
  );
  const localPermissionVisits = new Set();
  const localIncomingFiles = new Set();
  for (const record of workflowIndex.values()) {
    if (!record.workflow) {
      continue;
    }
    for (const job of Object.values(record.workflow.jobs)) {
      const reference = parseLocalReusableWorkflowReference(job?.uses);
      if (reference.file) {
        localIncomingFiles.add(reference.file);
      }
    }
  }

  for (const record of workflowIndex.values()) {
    const { file, workflow } = record;
    if (record.source) {
      findings.push(...pinProvenanceFindings(record.source, file, workflow));
    }
    if (!workflow) {
      findings.push(finding("workflow-parse", file, undefined, record.error));
      continue;
    }
    for (const [jobId, job] of Object.entries(workflow.jobs)) {
      findings.push(
        ...auditWorkflowJob({
          file,
          workflow,
          jobId,
          job,
          policy,
          config,
          workflowIndex,
          actionsLock,
          localIncomingFiles,
          localPermissionVisits,
          consumedExceptions,
          consumedLocalRoutingGrants,
          consumedRequiredReusableCallInputs,
        }),
      );
    }
  }

  findings.push(
    ...inventoryDriftFindings(config, {
      consumedExceptions,
      consumedLocalRoutingGrants,
      consumedRequiredReusableCallInputs,
    }),
  );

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

export function parseArguments(argv, environment = process.env) {
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        config: { default: DEFAULT_CONFIG_PATH, type: "string" },
        json: { default: false, type: "boolean" },
        policy: { default: DEFAULT_POLICY_PATH, type: "string" },
        "repository-visibility": { type: "string" },
        root: { default: process.cwd(), type: "string" },
      },
      strict: true,
    });
    return {
      root: values.root,
      configPath: values.config,
      policyPath: values.policy,
      repositoryVisibility: values["repository-visibility"] ?? environment.CI_REPOSITORY_VISIBILITY,
      githubRepository: environment.GITHUB_REPOSITORY,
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
