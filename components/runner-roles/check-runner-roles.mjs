#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  escapeWorkflowData,
  escapeWorkflowProperty,
  parseWorkflowDocument,
  readJobLines,
} from "../github-actions-conventions/workflow-yaml.mjs";

const RULE = "runner-roles";
const WORKFLOWS_DIRECTORY = ".github/workflows";
const RUNNER_ROLES_REL_PATH = path.join("components", "runner-roles", "runner-roles.json");
export const DEFAULT_RUNNER_ROLES_PATH = path.join(import.meta.dirname, "runner-roles.json");

const LIGHT_FALLBACK = "ubuntu-slim";
const STANDARD_FALLBACK = "ubuntu-24.04";
const ARM_FALLBACK = "ubuntu-24.04-arm";
const SELF_HOSTED_AGENT_FALLBACK = "self-hosted-agent";
const SMALL_MACHINE_MINUTES = 15;
const LIGHT_FALLBACKS = new Set([LIGHT_FALLBACK, STANDARD_FALLBACK]);

const CALLER_CHOICE = { label: "a role its caller chooses", traits: { small: true } };
export const PLATFORM_LABELS = new Set(["ubuntu-24.04-arm", "windows-2025", "macos-26"]);
const RETIRED_INPUTS = ["runner", "agent-runner", "control-runner"];
const MOVABLE_WRITES = new Set(["issues", "pull-requests"]);
const NAMED_ROLE = /^\$\{\{ vars\.RUNNER_ROLE_([A-Z_]+) \|\| '([^']+)' \}\}$/u;
const CHOSEN_ROLE_EXPRESSION = `\${{ vars[format('RUNNER_ROLE_{0}', inputs.runner-role)] || (contains(inputs.runner-role, 'LIGHT') && '${LIGHT_FALLBACK}' || '${STANDARD_FALLBACK}') }}`;
const CHOSEN_ROLE_PUBLIC_ARM_EXPRESSION = `\${{ vars[format('RUNNER_ROLE_{0}', inputs.runner-role)] || (github.event.repository.visibility == 'public' && '${ARM_FALLBACK}' || contains(inputs.runner-role, 'LIGHT') && '${LIGHT_FALLBACK}' || '${STANDARD_FALLBACK}') }}`;
const CHOSEN_ROLE_ARM_STANDARD_EXPRESSION = `\${{ vars[format('RUNNER_ROLE_{0}', inputs.runner-role)] || (contains(inputs.runner-role, 'LIGHT') && '${LIGHT_FALLBACK}' || '${ARM_FALLBACK}') }}`;
export const CHOSEN_ROLE_EXPRESSIONS = new Set([
  CHOSEN_ROLE_EXPRESSION,
  CHOSEN_ROLE_PUBLIC_ARM_EXPRESSION,
  CHOSEN_ROLE_ARM_STANDARD_EXPRESSION,
]);
export const AGENT_ROLE_EXPRESSION = `\${{ inputs.runner-role == 'SELF_HOSTED_AGENT' && (vars.RUNNER_ROLE_SELF_HOSTED_AGENT || '${SELF_HOSTED_AGENT_FALLBACK}') || (vars.RUNNER_ROLE_AGENT || '${STANDARD_FALLBACK}') }}`;
const CHOSEN_ROLE_STATIC_FALLBACK =
  /^\$\{\{ vars\[format\('RUNNER_ROLE_\{0\}', inputs\.runner-role\)\] \|\| '([^']+)' \}\}$/u;
const CHOSEN_ROLE_PREFIX =
  /^\$\{\{ vars\[format\('RUNNER_ROLE_\{0\}', inputs\.runner-role\)\] \|\| /u;
const GITHUB_UBUNTU_LABEL = /^ubuntu-(?:slim|\d+\.\d+(?:-arm)?)$/u;
const SHARED_WORKFLOW = /^(?:melodic-software\/ci-workflows\/|\$\/|\.\/)/iu;
const INTERNAL_HELPER_WORKFLOW = /^(?:\$\/|\.\/)\.github\/workflows\/_[^/@]+\.ya?ml$/u;
const LOCAL_WORKFLOW_CALL = /^(?:\$\/|\.\/)(\.github\/workflows\/[^/@]+\.ya?ml)$/u;
const VERIFY_TRIGGER_WORKFLOW =
  /^(?:melodic-software\/ci-workflows\/\.github\/workflows\/verify-trigger\.ya?ml@v1|(?:\$\/|\.\/)\.github\/workflows\/verify-trigger\.ya?ml)$/u;
const TRUSTED_PUBLIC_TRIGGERS = new Set([
  "merge_group",
  "push",
  "schedule",
  "workflow_call",
  "workflow_dispatch",
]);
const FORWARDED_RUNNER_ROLE = /^\$\{\{ inputs\.runner-role \}\}$/u;
const FORWARDED_RUNNER_ROLE_FALLBACK = /^\$\{\{ inputs\.runner-role \|\| '([A-Za-z_]+)' \}\}$/u;
const NEEDS_RUNNER_ROLE_OUTPUT =
  /^\$\{\{ needs\.[A-Za-z_][\w-]*\.outputs\.(?:[A-Za-z0-9_-]*-)?runner-role(?: \|\| '([A-Za-z_]+)')? \}\}$/u;
export const STAGE_FLAGS_AGENT_ROLE_EXPRESSION = `\${{ inputs.runner-role == 'SELF_HOSTED_AGENT' && 'SELF_HOSTED_AGENT' || (contains(format(';{0};', inputs.stage-flags), ';provider=google;') && !contains(format(';{0};', inputs.stage-flags), ';metered=true;') && 'SELF_HOSTED_AGENT' || 'AGENT') }}`;
const MATRIX_LABEL = /^\$\{\{ matrix\.([\w-]+) \}\}$/u;
const EXPRESSION = /\$\{\{(?:'[^']*'|[^'])*?\}\}/gu;
const STRING_LITERAL = /'[^']*'/gu;
const SECRETS_CONTEXT = /(?<![\w.-])secrets\b(?:\.([A-Za-z_][\w-]*))?/giu;

export class RunnerRolesError extends Error {
  constructor(message) {
    super(message);
    this.name = "RunnerRolesError";
  }
}

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function resolveRoleFallback(entry, roleName) {
  if (typeof entry.defaultRunner === "string" && entry.defaultRunner.trim() !== "") {
    return entry.defaultRunner.trim();
  }
  return roleName.includes("LIGHT") ? LIGHT_FALLBACK : STANDARD_FALLBACK;
}

function allowsModelSecrets(entry, capabilities, roleName) {
  if (typeof capabilities.modelSecrets === "boolean") {
    return capabilities.modelSecrets;
  }
  const groups = Array.isArray(entry.allowedSecretGroups)
    ? entry.allowedSecretGroups
    : Array.isArray(capabilities.allowedSecretGroups)
      ? capabilities.allowedSecretGroups
      : [];
  return groups.includes("modelCredentials") || roleName === "AGENT";
}

function toRoleTraits(entry, roleName, strict) {
  const capabilities = isMap(entry.capabilities) ? entry.capabilities : {};
  const fallback = resolveRoleFallback(entry, roleName);
  const small =
    capabilities.compute === undefined
      ? fallback === LIGHT_FALLBACK
      : capabilities.compute === "small" || capabilities.compute === "light";
  const containers =
    typeof capabilities.containers === "boolean"
      ? capabilities.containers
      : roleName === "BUILD" || roleName === "HOSTED_BUILD";
  const credentials =
    typeof entry.credentialsAllowed === "boolean"
      ? entry.credentialsAllowed
      : capabilities.trustBoundary === "github-hosted" ||
        capabilities.trustBoundary === "immutable-hosted";
  const modelSecrets = allowsModelSecrets(entry, capabilities, roleName);
  const dedicatedSelfHosted = capabilities.trustBoundary === "dedicated-self-hosted";
  const acceptedFallbacks = strict || !small ? new Set([fallback]) : LIGHT_FALLBACKS;
  return {
    fallback,
    acceptedFallbacks,
    ...(small ? { small: true } : {}),
    ...(containers ? { containers: true } : {}),
    ...(credentials ? { credentials: true } : {}),
    ...(modelSecrets ? { modelSecrets: true } : {}),
    ...(dedicatedSelfHosted ? { dedicatedSelfHosted: true } : {}),
  };
}

function buildRolesMap(entries, { strict = false } = {}) {
  const roles = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.role !== "string" || entry.role.trim() === "") {
      continue;
    }
    const roleName = entry.role.trim();
    roles.set(roleName, toRoleTraits(entry, roleName, strict));
  }
  return roles;
}

function readSecretGroup(parsed) {
  const candidates = [
    parsed?.secretGroups?.modelCredentials?.secrets,
    parsed?.secretGroups?.modelCredentials,
    parsed?.capabilitySecrets?.modelCredentials,
    parsed?.modelCredentials,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length > 0) {
      return new Set(
        candidate
          .filter((item) => typeof item === "string" && item.trim() !== "")
          .map((item) => item.trim().toUpperCase()),
      );
    }
  }
  return new Set();
}

function readCatalogFile(source, strict) {
  try {
    const parsed = JSON.parse(fs.readFileSync(source, "utf8"));
    const roles = buildRolesMap(Array.isArray(parsed?.roles) ? parsed.roles : [], { strict });
    if (roles.size === 0) {
      throw new Error("it lists no roles");
    }
    const modelSecrets = readSecretGroup(parsed);
    if (modelSecrets.size === 0) {
      throw new Error("it lists no model secrets");
    }
    return { roles, modelSecrets, source };
  } catch (error) {
    throw new RunnerRolesError(
      `The shared runner roles could not be read from ${source}, so no workflow was checked: ${error.message}. Fix ${RUNNER_ROLES_REL_PATH} in melodic-software/standards, then rerun this job.`,
    );
  }
}

export function loadRunnerRolesCatalog({
  standardsRoot = "",
  runnerRolesPath = "",
  strict = false,
} = {}) {
  const trimmedPath = runnerRolesPath.trim();
  if (trimmedPath !== "") {
    return readCatalogFile(path.resolve(trimmedPath), strict);
  }
  const trimmedStandards = standardsRoot.trim();
  if (trimmedStandards !== "") {
    return readCatalogFile(path.join(trimmedStandards, RUNNER_ROLES_REL_PATH), strict);
  }
  return readCatalogFile(DEFAULT_RUNNER_ROLES_PATH, strict);
}

const valuesNamed = (map, name) =>
  Object.keys(map)
    .filter((key) => key.toLowerCase() === name.toLowerCase())
    .map((key) => map[key]);

function matrixValues(job, key) {
  const matrix = job.strategy?.matrix;
  if (!isMap(matrix)) {
    return [];
  }
  const include = valuesNamed(matrix, "include").flat();
  const lists = valuesNamed(matrix, key);
  const isLiteral =
    include.every(isMap) &&
    lists.every(Array.isArray) &&
    [matrix, ...include].every((map) => Object.keys(map).every((name) => !name.includes("${{")));
  return isLiteral ? [...lists.flat(), ...include.flatMap((entry) => valuesNamed(entry, key))] : [];
}

function isPlatformCheck(job, text, isPublic) {
  if (!isPublic) {
    return false;
  }
  const matrixKey = MATRIX_LABEL.exec(text)?.[1];
  const labels = matrixKey ? matrixValues(job, matrixKey) : [text];
  return (
    labels.some((label) => PLATFORM_LABELS.has(label)) &&
    labels.every((label) => PLATFORM_LABELS.has(label) || label === STANDARD_FALLBACK)
  );
}

function declaresWorkflowCallInput(workflow, inputName) {
  return (
    isMap(workflow?.on?.workflow_call?.inputs) &&
    Object.hasOwn(workflow.on.workflow_call.inputs, inputName)
  );
}

function declaresSafeAgentRoleInput(workflow) {
  if (!declaresWorkflowCallInput(workflow, "runner-role")) {
    return false;
  }
  const spec = workflow.on.workflow_call.inputs["runner-role"];
  const fallback = isMap(spec) ? spec.default : undefined;
  return fallback === undefined || fallback === "" || fallback === "AGENT";
}

function workflowTriggerNames(workflow) {
  const trigger = workflow?.on;
  if (typeof trigger === "string") {
    return [trigger];
  }
  if (Array.isArray(trigger)) {
    return trigger.filter((name) => typeof name === "string");
  }
  return isMap(trigger) ? Object.keys(trigger) : [];
}

function hasUntrustedPublicTrigger(workflow) {
  const triggers = workflowTriggerNames(workflow);
  return triggers.length === 0 || triggers.some((name) => !TRUSTED_PUBLIC_TRIGGERS.has(name));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function directNeeds(job) {
  if (typeof job?.needs === "string") {
    return [job.needs];
  }
  return Array.isArray(job?.needs) ? job.needs.filter((item) => typeof item === "string") : [];
}

function transitiveNeeds(jobs, startId) {
  const visited = new Set();
  const queue = [...directNeeds(jobs[startId])];
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) {
      continue;
    }
    visited.add(id);
    if (isMap(jobs[id])) {
      queue.push(...directNeeds(jobs[id]));
    }
  }
  return visited;
}

function splitTopLevelAnd(body) {
  const terms = [];
  let depth = 0;
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "'") {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) {
      continue;
    }
    depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
    if (depth === 0 && body.startsWith("&&", i)) {
      terms.push(body.slice(start, i).trim());
      start = i + 2;
      i += 1;
    }
  }
  if (inQuotes || depth !== 0) {
    return null;
  }
  terms.push(body.slice(start).trim());
  return terms;
}

function requiresProceedTrue(condition, gateId) {
  const trimmed = String(condition ?? "").trim();
  const wrapped = /^\$\{\{([\s\S]+)\}\}$/u.exec(trimmed);
  if (!wrapped || wrapped[1].includes("}}") || wrapped[1].includes("||")) {
    return false;
  }
  const terms = splitTopLevelAnd(wrapped[1].trim());
  if (!terms) {
    return false;
  }
  const proceedCheck = new RegExp(
    `^needs\\.${escapeRegExp(gateId)}\\.outputs\\.proceed\\s*==\\s*'true'$`,
    "u",
  );
  return terms.some((term) => proceedCheck.test(term));
}

function isVerifyTriggerGated(workflow, jobId, job) {
  if (!isMap(workflow?.jobs)) {
    return false;
  }
  for (const upstreamId of transitiveNeeds(workflow.jobs, jobId)) {
    const upstreamUses = String(workflow.jobs[upstreamId]?.uses ?? "");
    if (VERIFY_TRIGGER_WORKFLOW.test(upstreamUses) && requiresProceedTrue(job?.if, upstreamId)) {
      return true;
    }
  }
  return false;
}

function resolveLocalCallee(uses) {
  return LOCAL_WORKFLOW_CALL.exec(String(uses ?? ""))?.[1] ?? null;
}

function isPublicUntrustedJob({ file, workflow, jobId, job, isPublic, publicUntrustedReachable }) {
  if (!isPublic || !publicUntrustedReachable.has(file)) {
    return false;
  }
  return !(hasUntrustedPublicTrigger(workflow) && isVerifyTriggerGated(workflow, jobId, job));
}

const PUBLIC_UNTRUSTED_SELF_HOSTED_PROBLEM =
  "uses SELF_HOSTED_AGENT in a workflow reachable from an untrusted public trigger (outside merge_group, push, schedule, workflow_call, workflow_dispatch); gate execution behind melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@v1 with proceed == 'true' or use AGENT";

function readAgentRoleOverride(workflow, { isPublicUntrusted, catalog, referencedRoles }) {
  if (!declaresSafeAgentRoleInput(workflow)) {
    return null;
  }
  referencedRoles.add("SELF_HOSTED_AGENT");
  if (isPublicUntrusted) {
    return { problem: PUBLIC_UNTRUSTED_SELF_HOSTED_PROBLEM };
  }
  const traits = catalog.roles.get("AGENT");
  return traits ? { role: { label: "AGENT", traits } } : null;
}

function readNamedRole(named, { isPublicUntrusted, catalog, referencedRoles }) {
  const [, label, fallback] = named;
  const traits = catalog.roles.get(label);
  if (!traits) {
    return {
      problem: `names unknown runner role '${label}'; use one of ${[...catalog.roles.keys()].join(", ")}`,
    };
  }
  referencedRoles.add(label);
  if (!traits.acceptedFallbacks.has(fallback)) {
    return { problem: `falls back to '${fallback}'; ${label} falls back to '${traits.fallback}'` };
  }
  if (traits.dedicatedSelfHosted && isPublicUntrusted) {
    return { problem: PUBLIC_UNTRUSTED_SELF_HOSTED_PROBLEM };
  }
  return { role: { label, traits } };
}

function readRole(context) {
  const { workflow, job, isPublic } = context;
  const text = typeof job["runs-on"] === "string" ? job["runs-on"] : "";
  if (CHOSEN_ROLE_EXPRESSIONS.has(text)) {
    return { role: CALLER_CHOICE };
  }
  if (text === AGENT_ROLE_EXPRESSION) {
    const agentRole = readAgentRoleOverride(workflow, context);
    if (agentRole !== null) {
      return agentRole;
    }
  }
  const chosenStatic = CHOSEN_ROLE_STATIC_FALLBACK.exec(text);
  if (chosenStatic) {
    return { problem: `falls back to '${chosenStatic[1]}'; write ${CHOSEN_ROLE_EXPRESSION}` };
  }
  if (CHOSEN_ROLE_PREFIX.test(text)) {
    return { problem: `uses an unexpected fallback expression; write ${CHOSEN_ROLE_EXPRESSION}` };
  }
  const named = NAMED_ROLE.exec(text);
  if (named) {
    return readNamedRole(named, context);
  }
  if (isPlatformCheck(job, text, isPublic)) {
    return { role: null };
  }
  return {
    problem: `has runs-on ${JSON.stringify(job["runs-on"])}, which names no runner role; write \${{ vars.RUNNER_ROLE_<ROLE> || '${LIGHT_FALLBACK}' }} for LIGHT/HOSTED_LIGHT, '${STANDARD_FALLBACK}' for BUILD/AGENT/HOSTED_BUILD, or '${SELF_HOSTED_AGENT_FALLBACK}' for SELF_HOSTED_AGENT`,
  };
}

function refusedPermissions(permissions) {
  if (!isMap(permissions)) {
    return [
      typeof permissions === "string" ? `permissions: ${permissions}` : "undeclared permissions",
    ];
  }
  return Object.entries(permissions)
    .filter(([scope, access]) => access === "write" && !MOVABLE_WRITES.has(scope))
    .map(([scope]) => `${scope}: write`);
}

function strings(node) {
  if (typeof node === "string") {
    return [node];
  }
  return node !== null && typeof node === "object" ? Object.values(node).flatMap(strings) : [];
}

function refusedSecrets(node, allowModelSecrets, allowedModelSecrets) {
  const refused = [];
  const expressions = strings(node).flatMap((text) => [...text.matchAll(EXPRESSION)]);
  for (const [expression] of expressions) {
    const code = expression.replace(STRING_LITERAL, "''");
    for (const [, name] of code.matchAll(SECRETS_CONTEXT)) {
      const secret = name?.toUpperCase();
      if (secret === undefined) {
        refused.push("the secrets context in a form other than secrets.NAME");
      } else if (
        secret !== "GITHUB_TOKEN" &&
        !(allowModelSecrets && allowedModelSecrets.has(secret))
      ) {
        refused.push(`secret ${secret}`);
      }
    }
  }
  return [...new Set(refused)];
}

function heldCredentials(workflow, job, { modelSecrets = false }, allowedModelSecrets) {
  return [
    ...refusedPermissions(job.permissions ?? workflow.permissions),
    ...(job.environment !== undefined && !modelSecrets ? ["a deployment environment"] : []),
    ...refusedSecrets([workflow.env, job], modelSecrets, allowedModelSecrets),
  ];
}

function roleProblems(workflow, job, { label, traits }, catalog) {
  const problems = [];
  const held = traits.credentials
    ? []
    : heldCredentials(workflow, job, traits, catalog.modelSecrets);
  if (held.length > 0) {
    problems.push(
      `holds ${held.join(", ")} on ${label}, which may leave GitHub; use HOSTED_LIGHT or HOSTED_BUILD`,
    );
  }
  if (!traits.containers && (job.container ?? job.services) !== undefined) {
    problems.push(`runs a container on ${label}; only BUILD and HOSTED_BUILD run containers`);
  }
  const minutes = job["timeout-minutes"];
  if (traits.small && !(typeof minutes === "number" && minutes <= SMALL_MACHINE_MINUTES)) {
    problems.push(
      `needs timeout-minutes of ${SMALL_MACHINE_MINUTES} or less on ${label}, because the small machine stops a job then`,
    );
  }
  return problems;
}

function forwardsDeclaredRole(workflow, job, role) {
  return (
    FORWARDED_RUNNER_ROLE.test(String(role ?? "")) &&
    INTERNAL_HELPER_WORKFLOW.test(String(job.uses ?? "")) &&
    declaresWorkflowCallInput(workflow, "runner-role")
  );
}

function isAllowedInternalHelperRoleExpression(workflow, job, role, catalog) {
  const text = String(role ?? "");
  if (
    !INTERNAL_HELPER_WORKFLOW.test(String(job.uses ?? "")) ||
    !isMap(workflow?.on?.workflow_call)
  ) {
    return false;
  }
  const fallbackMatch = FORWARDED_RUNNER_ROLE_FALLBACK.exec(text);
  if (fallbackMatch) {
    return (
      declaresWorkflowCallInput(workflow, "runner-role") && catalog.roles.has(fallbackMatch[1])
    );
  }
  const needsMatch = NEEDS_RUNNER_ROLE_OUTPUT.exec(text);
  if (needsMatch) {
    return needsMatch[1] === undefined || catalog.roles.has(needsMatch[1]);
  }
  return (
    text === STAGE_FLAGS_AGENT_ROLE_EXPRESSION &&
    declaresWorkflowCallInput(workflow, "runner-role") &&
    declaresWorkflowCallInput(workflow, "stage-flags")
  );
}

function localCalleeSelfHostedProblems(
  job,
  { isPublicUntrusted, parsedWorkflows, selfHostedReaching },
) {
  if (!isPublicUntrusted) {
    return [];
  }
  const callee = resolveLocalCallee(job.uses);
  if (!callee) {
    return [];
  }
  if (!parsedWorkflows.has(callee)) {
    return [
      `calls local workflow '${callee}', which cannot be resolved to verify it avoids SELF_HOSTED_AGENT from an untrusted public trigger`,
    ];
  }
  if (selfHostedReaching.has(callee)) {
    return [
      `calls '${callee}', which can run SELF_HOSTED_AGENT from an untrusted public trigger; gate execution behind verify-trigger or use AGENT`,
    ];
  }
  return [];
}

function knownCallRoleProblems(role, traits, { job, isPublicUntrusted, referencedRoles }) {
  referencedRoles.add(role);
  if (!traits.dedicatedSelfHosted) {
    return [];
  }
  if (!INTERNAL_HELPER_WORKFLOW.test(String(job.uses ?? ""))) {
    return [
      `passes runner role '${role}' to a shared workflow whose chosen-role expression falls back to '${STANDARD_FALLBACK}'; name ${role} directly in runs-on or pass it only to an internal helper workflow`,
    ];
  }
  return isPublicUntrusted ? [PUBLIC_UNTRUSTED_SELF_HOSTED_PROBLEM] : [];
}

function isSafePublicRoleForward(role, { workflow, job, parsedWorkflows, selfHostedReaching }) {
  if (hasUntrustedPublicTrigger(workflow) || !forwardsDeclaredRole(workflow, job, role)) {
    return false;
  }
  const callee = resolveLocalCallee(job.uses);
  return Boolean(callee && parsedWorkflows.has(callee) && !selfHostedReaching.has(callee));
}

function dynamicCallRoleProblems(role, context) {
  const { workflow, job, isPublicUntrusted, catalog, referencedRoles } = context;
  const text = String(role ?? "");
  const allowed =
    forwardsDeclaredRole(workflow, job, role) ||
    isAllowedInternalHelperRoleExpression(workflow, job, role, catalog);
  if (!allowed) {
    return isPublicUntrusted && text.startsWith("${{")
      ? [
          `passes dynamic runner-role '${role}' in a workflow reachable from an untrusted public trigger; use a literal non-self-hosted role or gate execution behind verify-trigger`,
        ]
      : null;
  }
  if (isPublicUntrusted && !isSafePublicRoleForward(role, context)) {
    return [
      `passes dynamic runner-role '${role}' in a workflow reachable from an untrusted public trigger; use a literal non-self-hosted role or gate execution behind verify-trigger`,
    ];
  }
  if (text.toUpperCase().includes("SELF_HOSTED_AGENT")) {
    referencedRoles.add("SELF_HOSTED_AGENT");
  }
  return [];
}

function callRoleProblems(role, context) {
  if (role === undefined) {
    return localCalleeSelfHostedProblems(context.job, context);
  }
  const traits = context.catalog.roles.get(role);
  if (traits) {
    return [
      ...knownCallRoleProblems(role, traits, context),
      ...localCalleeSelfHostedProblems(context.job, context),
    ];
  }
  const dynamicProblems = dynamicCallRoleProblems(role, context);
  if (dynamicProblems !== null) {
    return dynamicProblems;
  }
  const roleNames = [...context.catalog.roles.keys()];
  return [`passes unknown runner role '${role}'; use one of ${roleNames.join(", ")}`];
}

function callProblems(context) {
  const { job } = context;
  const passed = isMap(job.with) ? job.with : {};
  const [role] = valuesNamed(passed, "runner-role");
  const retired = SHARED_WORKFLOW.test(job.uses)
    ? RETIRED_INPUTS.filter((name) => valuesNamed(passed, name).length > 0)
    : [];
  return [
    ...callRoleProblems(role, context),
    ...retired.map(
      (name) => `passes '${name}'; the shared job names its own role, so delete that line`,
    ),
  ];
}

function jobProblems(context) {
  if (typeof context.job.uses === "string") {
    return callProblems(context);
  }
  const { problem, role } = readRole(context);
  if (problem) {
    return [problem];
  }
  return role === null ? [] : roleProblems(context.workflow, context.job, role, context.catalog);
}

function variableProblems(variables, catalog, referencedRoles) {
  return [...catalog.roles].flatMap(([role, { credentials, dedicatedSelfHosted, fallback }]) => {
    const name = `RUNNER_ROLE_${role}`;
    const machine = variables[name];
    if (!machine) {
      if (dedicatedSelfHosted && !referencedRoles.has(role)) {
        return [];
      }
      return [
        `The variable ${name} is missing, so its jobs run on ${fallback}; deploy it from github-iac.`,
      ];
    }
    if (dedicatedSelfHosted && machine !== fallback) {
      return [
        `The variable ${name} holds '${machine}', which drifts from '${fallback}'; ${role} is an immutable dedicated self-hosted role and is never mutated by spillover.`,
      ];
    }
    return credentials && !GITHUB_UBUNTU_LABEL.test(machine)
      ? [
          `The variable ${name} holds '${machine}', which is not a GitHub-hosted Ubuntu label; ${role} jobs hold credentials and never leave GitHub.`,
        ]
      : [];
  });
}

function parseWorkflowEntry(root, file) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  try {
    return { workflow: parseWorkflowDocument(source), jobLines: readJobLines(source) };
  } catch (error) {
    return { parseError: error.message };
  }
}

function unguardedLocalCallees(workflow) {
  const directUntrusted = hasUntrustedPublicTrigger(workflow);
  const callees = [];
  for (const [jobId, job] of Object.entries(workflow?.jobs ?? {})) {
    if (directUntrusted && isVerifyTriggerGated(workflow, jobId, job)) {
      continue;
    }
    const callee = resolveLocalCallee(job?.uses);
    if (callee) {
      callees.push(callee);
    }
  }
  return callees;
}

function collectPublicUntrustedReachable(parsedWorkflows) {
  const reachable = new Set();
  const queue = [];
  for (const [file, entry] of parsedWorkflows) {
    if (entry.workflow && hasUntrustedPublicTrigger(entry.workflow)) {
      reachable.add(file);
      queue.push(file);
    }
  }
  while (queue.length > 0) {
    const workflow = parsedWorkflows.get(queue.shift())?.workflow;
    for (const callee of unguardedLocalCallees(workflow)) {
      if (!reachable.has(callee)) {
        reachable.add(callee);
        queue.push(callee);
      }
    }
  }
  return reachable;
}

function jobDirectlyReachesSelfHosted(job, catalog) {
  if (typeof job?.uses === "string") {
    const passed = isMap(job.with) ? job.with : {};
    const [role] = valuesNamed(passed, "runner-role");
    if (role === undefined) {
      return false;
    }
    const upper = String(role).toUpperCase();
    return (
      Boolean(catalog.roles.get(upper)?.dedicatedSelfHosted) || upper.includes("SELF_HOSTED_AGENT")
    );
  }
  const text = typeof job?.["runs-on"] === "string" ? job["runs-on"] : "";
  if (text === AGENT_ROLE_EXPRESSION) {
    return true;
  }
  const named = NAMED_ROLE.exec(text);
  return Boolean(named && catalog.roles.get(named[1])?.dedicatedSelfHosted);
}

function workflowCallsAny(workflow, targets) {
  return Object.values(workflow?.jobs ?? {}).some((job) => {
    const callee = resolveLocalCallee(job?.uses);
    return Boolean(callee && targets.has(callee));
  });
}

function collectSelfHostedReaching(parsedWorkflows, catalog) {
  const reaching = new Set();
  for (const [file, entry] of parsedWorkflows) {
    const jobs = Object.values(entry.workflow?.jobs ?? {});
    if (entry.parseError || jobs.some((job) => jobDirectlyReachesSelfHosted(job, catalog))) {
      reaching.add(file);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [file, entry] of parsedWorkflows) {
      if (!reaching.has(file) && workflowCallsAny(entry.workflow, reaching)) {
        reaching.add(file);
        changed = true;
      }
    }
  }
  return reaching;
}

function workflowFindings(file, entry, sharedContext) {
  if (entry.parseError) {
    return [{ file, message: `Could not be parsed: ${entry.parseError}` }];
  }
  const { workflow, jobLines } = entry;
  return Object.entries(workflow?.jobs ?? {}).flatMap(([jobId, job]) => {
    const isPublicUntrusted = isPublicUntrustedJob({
      file,
      workflow,
      jobId,
      job,
      isPublic: sharedContext.isPublic,
      publicUntrustedReachable: sharedContext.publicUntrustedReachable,
    });
    return jobProblems({ ...sharedContext, file, workflow, jobId, job, isPublicUntrusted }).map(
      (problem) => ({ file, line: jobLines.get(jobId), message: `Job '${jobId}' ${problem}.` }),
    );
  });
}

function resolveTargetWorkflows(root, explicitFiles) {
  if (Array.isArray(explicitFiles)) {
    return explicitFiles
      .map((file) => file.replaceAll("\\", "/"))
      .filter(
        (file) =>
          file.startsWith(`${WORKFLOWS_DIRECTORY}/`) &&
          /\.ya?ml$/u.test(file) &&
          fs.existsSync(path.join(root, file)),
      )
      .sort((a, b) => a.localeCompare(b));
  }
  const directory = path.join(root, WORKFLOWS_DIRECTORY);
  if (!fs.existsSync(directory)) {
    return [];
  }
  return fs
    .readdirSync(directory)
    .filter((name) => /\.ya?ml$/u.test(name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => `${WORKFLOWS_DIRECTORY}/${name}`);
}

export function checkRunnerRoles({
  root,
  isPublic = false,
  variables = {},
  checkVariables = true,
  strict = false,
  standardsRoot = "",
  runnerRolesPath = "",
  files = null,
}) {
  const catalog = loadRunnerRolesCatalog({ standardsRoot, runnerRolesPath, strict });
  const targetFiles = resolveTargetWorkflows(root, files);
  const allWorkflowFiles = isPublic ? resolveTargetWorkflows(root, null) : targetFiles;
  const parsedWorkflows = new Map(
    [...new Set([...allWorkflowFiles, ...targetFiles])].map((file) => [
      file,
      parseWorkflowEntry(root, file),
    ]),
  );
  const publicUntrustedReachable = isPublic
    ? collectPublicUntrustedReachable(parsedWorkflows)
    : new Set();
  const selfHostedReaching = isPublic
    ? collectSelfHostedReaching(parsedWorkflows, catalog)
    : new Set();
  const shouldCheckVars = !isPublic && checkVariables;
  const referencedRoles = new Set();
  const sharedContext = {
    isPublic,
    catalog,
    referencedRoles,
    parsedWorkflows,
    publicUntrustedReachable,
    selfHostedReaching,
  };
  const fileFindings = targetFiles.flatMap((file) =>
    workflowFindings(file, parsedWorkflows.get(file), sharedContext),
  );
  const findings = [
    ...(shouldCheckVars ? variableProblems(variables, catalog, referencedRoles) : []).map(
      (message) => ({ message }),
    ),
    ...fileFindings,
  ];
  return { findings, checkedWorkflows: targetFiles.length };
}

export function formatAnnotation({ file, line, message }) {
  const location = [
    ...(file ? [`file=${escapeWorkflowProperty(file)}`] : []),
    ...(line ? [`line=${line}`] : []),
    `title=${RULE}`,
  ].join(",");
  return `::error ${location}::${escapeWorkflowData(message)}`;
}

function parseCliOptions(argv, env) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        json: { default: false, type: "boolean" },
        offline: { default: false, type: "boolean" },
        root: { type: "string" },
        "standards-root": { type: "string" },
        strict: { default: false, type: "boolean" },
        visibility: { type: "string" },
      },
      strict: true,
    }));
  } catch (error) {
    throw new RunnerRolesError(error instanceof Error ? error.message : String(error));
  }

  const defaultCheckVariables = env.INPUT_VARIABLES !== undefined || env.GITHUB_ACTIONS === "true";
  return {
    root: values.root ?? (env.INPUT_ROOT || process.cwd()),
    isPublic:
      values.visibility === undefined
        ? env.INPUT_VISIBILITY === "public"
        : values.visibility === "public",
    variables: JSON.parse(env.INPUT_VARIABLES?.trim() || "{}") ?? {},
    checkVariables: values.offline ? false : defaultCheckVariables,
    strict: values.strict || env.INPUT_STRICT === "true",
    standardsRoot:
      values["standards-root"] ?? (env.INPUT_STANDARDS_ROOT || env["INPUT_STANDARDS-ROOT"] || ""),
    json: values.json,
  };
}

export function main(
  argv = process.argv.slice(2),
  env = process.env,
  log = (line) => process.stdout.write(`${line}\n`),
) {
  let options;
  let result;
  try {
    options = parseCliOptions(argv, env);
    result = checkRunnerRoles(options);
  } catch (error) {
    if (!(error instanceof RunnerRolesError)) {
      throw error;
    }
    log(formatAnnotation({ message: error.message }));
    return 1;
  }
  const { findings, checkedWorkflows } = result;
  if (options.json) {
    log(JSON.stringify({ ok: findings.length === 0, checkedWorkflows, findings }, null, 2));
  } else {
    for (const finding of findings) {
      log(formatAnnotation(finding));
    }
    log(`${RULE}: ${findings.length} finding(s) in ${checkedWorkflows} workflow(s).`);
  }
  return findings.length > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
