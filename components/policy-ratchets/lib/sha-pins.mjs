import {
  allowedFirstPartyRefs,
  CANARY_TAG_REF,
  CI_WORKFLOWS_REPOSITORY,
  DEFAULT_BRANCH_REF,
  OWN_ACTION_REFS,
} from "../../github-actions-conventions/first-party-refs.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { stripTrailingComment } from "./trailing-comments.mjs";
import {
  advanceNestedBlock,
  indentOf,
  isNonCommentLine,
  readScalar,
  resolveSeverity,
  scanWorkflowsAndActions,
} from "./workflow-yaml.mjs";

const USES_KEY_RE = /^(\s*(?:-\s+)?)(["']?)uses\2\s*:\s*(.*)$/su;
const USES_VALUE_RE = /^["']?([^'"\s#,}]+)/u;
const FLOW_START_RE = /^(?:-\s+)*(?:(["']?)[\w.-]+\1\s*:\s+)?(?:[&!]\S*\s+)*[[{]/u;
const FLOW_QUOTED_SCALAR_RE = /(?<=^|[\s,:{[])(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)')/gu;
const FLOW_USES_RE = /[{,]\s*uses\s*:\s*([^\s,{}[\]]+)/gu;
const HEX_40_RE = /^[0-9a-f]{40}$/u;
const DOCKER_DIGEST_RE = /@sha256:[0-9a-f]{64}$/iu;
const VERSION_TAG_RE = /^v\d+(?:\.\d+)*$/u;
const FIRST_PARTY_ORG_PREFIX = "melodic-software/";
const WORKFLOW_DIRECTORY = "/.github/workflows/";
const PLATFORM_ACTION_OWNERS = new Set([
  "actions",
  "github",
  "anthropics",
  "dependabot",
  "microsoft",
  "azure",
  "openai",
  "google",
  "google-github-actions",
]);

function isExemptUsesRef(usesTarget, strict) {
  if (usesTarget.startsWith("./") || usesTarget.startsWith("$/")) return true;
  if (usesTarget.startsWith("docker://")) return DOCKER_DIGEST_RE.test(usesTarget);
  const atIndex = usesTarget.lastIndexOf("@");
  if (atIndex <= 0) return false;
  const repoPath = usesTarget.slice(0, atIndex);
  const ref = usesTarget.slice(atIndex + 1);
  if (HEX_40_RE.test(ref)) return true;
  const firstPartyRefs = allowedFirstPartyRefs(repoPath);
  if (firstPartyRefs.length > 0) return firstPartyRefs.includes(ref);
  if (strict) return false;
  if (repoPath.startsWith(FIRST_PARTY_ORG_PREFIX)) {
    const ownRefs = repoPath.includes(WORKFLOW_DIRECTORY) ? [DEFAULT_BRANCH_REF] : OWN_ACTION_REFS;
    return ownRefs.includes(ref);
  }
  const slashIndex = repoPath.indexOf("/");
  if (slashIndex > 0) {
    const owner = repoPath.slice(0, slashIndex).toLowerCase();
    if (PLATFORM_ACTION_OWNERS.has(owner) && VERSION_TAG_RE.test(ref)) return true;
  }
  return false;
}

function describeUnpinnedUses(usesTarget) {
  if (usesTarget.startsWith("docker://")) {
    return `image reference '${usesTarget}' is not pinned to a digest. Fix: end it with @sha256:<64-character digest>. Not a fix: a tag.`;
  }
  return `action reference '${usesTarget}' is not pinned to a full commit SHA. Fix: end it with @<40-character SHA> # <version>, with @${CANARY_TAG_REF} for ${CI_WORKFLOWS_REPOSITORY} reusable workflows, or with ${OWN_ACTION_REFS.map((ref) => `@${ref}`).join(" or ")} for ${CI_WORKFLOWS_REPOSITORY} actions. Not a fix: a short SHA, @${DEFAULT_BRANCH_REF} on a reusable workflow, another branch, or any other tag of a shared or third-party action or workflow.`;
}

function normalizeFlowLine(line) {
  const unquoted = line.replace(FLOW_QUOTED_SCALAR_RE, (_match, double, single) => {
    const value = double ?? single;
    return /^[^\s#,{}[\]]+$/u.test(value) ? value : "_";
  });
  return stripTrailingComment(unquoted);
}

function readFlowCollection(lines, startIndex) {
  const parts = [];
  let depth = 0;
  let nextIndex = startIndex;
  do {
    const part = normalizeFlowLine(lines[nextIndex] ?? "");
    parts.push(part);
    depth += part.replace(/[^[{]/gu, "").length - part.replace(/[^\]}]/gu, "").length;
    nextIndex += 1;
  } while (depth > 0 && nextIndex < lines.length);
  return { text: parts.join(" "), nextIndex };
}

function readUsesTargets(lines, index) {
  if (FLOW_START_RE.test((lines[index] ?? "").trim())) {
    const { text, nextIndex } = readFlowCollection(lines, index);
    return { targets: [...text.matchAll(FLOW_USES_RE)].map((match) => match[1]), nextIndex };
  }
  const match = USES_KEY_RE.exec(lines[index] ?? "");
  if (!match) return { targets: [], nextIndex: index + 1 };
  const scalar = readScalar({ lines, index, keyIndent: match[1].length, tail: match[3] });
  const target = USES_VALUE_RE.exec(scalar?.valueLines[0] ?? "")?.[1];
  return { targets: target ? [target] : [], nextIndex: index + 1 };
}

function scanFileShaPins(normalized, lines, strict, severity, findings) {
  let blockIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!isNonCommentLine(line.trim())) continue;
    const blockState = advanceNestedBlock(line, indentOf(line), blockIndent);
    blockIndent = blockState.nestedBlockIndent;
    if (blockState.skip) continue;
    const { targets, nextIndex } = readUsesTargets(lines, i);
    for (const target of targets) {
      if (isExemptUsesRef(target, strict)) continue;
      findings.push({
        rule: "require-sha-pins",
        severity,
        file: normalized,
        line: i + 1,
        actual: 1,
        limit: 0,
        name: target,
        message: describeUnpinnedUses(target),
      });
    }
    i = nextIndex - 1;
  }
}

export function evaluateActionShaPins(files, mode = DEFAULT_RATCHETS.requireShaPins, options = {}) {
  if (mode === "off") return [];
  const strict = Boolean(options.strict);
  const severity = resolveSeverity(mode);
  return scanWorkflowsAndActions(files, (normalized, lines, findings) =>
    scanFileShaPins(normalized, lines, strict, severity, findings),
  );
}
