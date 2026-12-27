import { renderTemplate } from "./contract-docs.mjs";
import {
  checkCompositeBehavior,
  checkPreflightBehavior,
  parseCompositeSections,
} from "./lockstep-behavior.mjs";
import { CONSUMER_REPOSITORIES, collect, DriftError } from "./lockstep-constants.mjs";
import { assertMentionsAnyRendered } from "./lockstep-markdown.mjs";
import {
  assertCompositeIssueRefDefault,
  assertCompositeVerdictReads,
  parseCompositeNegation,
  parseCompositeNonClosing,
  parseCompositePatterns,
  parseCompositeRequireScope,
  parseCompositeTypes,
  parseMarkdownHeadings,
} from "./lockstep-parsers.mjs";

function assertPatternsEnforce(patterns, policy, location) {
  const missing = [];
  for (const keyword of policy.body.closingKeywords) {
    if (!patterns.keyword.test(` ${keyword.toLowerCase()} #12 `)) {
      missing.push(`closing keyword "${keyword}"`);
    }
  }
  for (const marker of policy.body.noIssueMarkers) {
    if (!patterns.marker.test(` ${marker.toLowerCase()}: none `)) {
      missing.push(`no-issue marker "${marker}"`);
    }
  }
  if (missing.length > 0) {
    throw new DriftError(`${location}: declared pattern rejects ${missing.join(", ")}`);
  }
}

function setDifference(actual, expected) {
  const parts = [];
  const missing = expected.filter((item) => !actual.includes(item));
  const unexpected = actual.filter((item) => !expected.includes(item));
  if (missing.length > 0) {
    parts.push(`missing ${missing.join(", ")}`);
  }
  if (unexpected.length > 0) {
    parts.push(`unexpected ${unexpected.join(", ")}`);
  }
  return parts.join("; ");
}

function assertNonClosing({ markers }, policy, location) {
  const expected = policy.body.nonClosingMarkers.map((marker) => marker.toLowerCase());
  const difference = setDifference(markers, expected);
  if (difference !== "") {
    throw new DriftError(`${location}: non-closing markers ${difference}`);
  }
}

function assertNegation(actual, policy, location) {
  const expected = policy.body.negatedClosers;
  const problems = [];
  for (const field of ["triggerWords", "triggerSuffixes", "affirmativePhrases"]) {
    const difference = setDifference(actual[field], expected[field]);
    if (difference !== "") {
      problems.push(`${field} ${difference}`);
    }
  }
  if (actual.wordWindow !== expected.wordWindow) {
    problems.push(`wordWindow is ${actual.wordWindow}, policy says ${expected.wordWindow}`);
  }
  if (problems.length > 0) {
    throw new DriftError(`${location}: negated-closer rule ${problems.join(", ")}`);
  }
}

const TRANSITIONAL_LEGACY_SECTIONS = new Set(["Related"]);

function assertCompatibleSections(actual, required, optional, location) {
  const transitional = new Set(
    (optional ?? []).filter((name) => TRANSITIONAL_LEGACY_SECTIONS.has(name)),
  );
  const unexpected = actual.filter((name) => !required.includes(name) && !transitional.has(name));
  const actualRequiredOrder = actual.filter((name) => required.includes(name));
  if (unexpected.length > 0 || JSON.stringify(actualRequiredOrder) !== JSON.stringify(required)) {
    throw new DriftError(
      `${location}: section list [${actual.join(", ")}] != policy [${required.join(", ")}]`,
    );
  }
}

function assertAllowedTypes(actual, expected, location) {
  if (actual === null) {
    return;
  }
  const difference = setDifference(actual, expected);
  if (difference === "") {
    return;
  }
  throw new DriftError(
    `${location}: allowed title types ${difference} (declared: ${actual.join(", ")})`,
  );
}

function assertRequireScope(actual, expected, location) {
  if (actual !== expected) {
    throw new DriftError(`${location}: require-scope is ${actual}, policy says ${expected}`);
  }
}

function assertContainsSections(headings, expected, location) {
  const missing = expected.filter((name) => !headings.includes(name));
  if (missing.length > 0) {
    throw new DriftError(
      `${location}: missing policy section heading(s): ${missing.join(", ")} (found: ${headings.join(", ")})`,
    );
  }
}

function assertMentions(text, terms, location) {
  const missing = terms.filter((term) => !text.includes(term));
  if (missing.length > 0) {
    throw new DriftError(`${location}: does not mention: ${missing.join(", ")}`);
  }
}

function compositeChecks(policy, runShText, actionYmlText, location, { labeled }) {
  const label = (suffix) => (labeled ? `${location} (${suffix})` : location);
  return {
    sections: () =>
      assertCompatibleSections(
        parseCompositeSections(runShText, location),
        policy.body.requiredSections,
        policy.body.optionalSections,
        location,
      ),
    patterns: () =>
      assertPatternsEnforce(
        parseCompositePatterns(runShText, location),
        policy,
        label("enforcement patterns"),
      ),
    types: () =>
      assertAllowedTypes(
        parseCompositeTypes(actionYmlText, location, runShText),
        policy.title.allowedTypes,
        label("title types"),
      ),
    requireScope: () =>
      assertRequireScope(
        parseCompositeRequireScope(actionYmlText, location, runShText),
        policy.title.requireScope,
        label("require-scope"),
      ),
    nonClosing: () =>
      assertNonClosing(
        parseCompositeNonClosing(runShText, label("non-closing markers")),
        policy,
        label("non-closing markers"),
      ),
    negation: () =>
      assertNegation(
        parseCompositeNegation(runShText, label("negated closers")),
        policy,
        label("negated closers"),
      ),
    issueRefDefault: () => assertCompositeIssueRefDefault(runShText, actionYmlText, location),
    behavior: () => checkCompositeBehavior(runShText, policy, `${location} (behavior)`, location),
    verdictReads: () => assertCompositeVerdictReads(runShText, `${location} (verdict)`),
  };
}

export function checkCopies(policy, texts) {
  const errors = [];
  const sections = policy.body.requiredSections;
  const run = (fn) => collect(errors, fn);
  const gate = compositeChecks(policy, texts.gateRun, texts.gateAction, "gate composite", {
    labeled: true,
  });
  run(gate.sections);
  run(gate.patterns);
  run(gate.types);
  run(gate.requireScope);
  run(() =>
    assertContainsSections(parseMarkdownHeadings(texts.orgTemplate), sections, "org PR template"),
  );
  run(() => assertMentions(texts.orgTemplate, ["Closes"], "org PR template (closing keyword)"));
  run(() =>
    assertMentionsAnyRendered(
      texts.orgTemplate,
      policy.body.noIssueMarkers,
      "org PR template (no-issue markers)",
    ),
  );
  run(gate.nonClosing);
  run(gate.negation);
  run(gate.issueRefDefault);
  run(gate.behavior);
  run(gate.verdictReads);
  run(() => checkPreflightBehavior(policy, "pr-preflight (behavior)"));
  return errors;
}

function pinLabel(sha) {
  return sha === "main" ? "at main" : `pin ${sha.slice(0, 7)}`;
}

export function checkPinnedComposite(policy, repo, sha, runShText, actionYmlText) {
  const location = `caller ${repo} ${pinLabel(sha)}`;
  const errors = [];
  const checks = compositeChecks(policy, runShText, actionYmlText, location, { labeled: false });
  for (const check of Object.values(checks)) {
    collect(errors, check);
  }
  return errors;
}

export function checkFleet(policy, resolutions) {
  const errors = [];
  for (const repo of CONSUMER_REPOSITORIES) {
    const resolution = resolutions.get(repo);
    if (resolution === undefined) {
      errors.push(`caller ${repo}: the fleet scan produced no artifact resolution`);
      continue;
    }
    if (resolution.kind === "unresolved") {
      continue;
    }
    if (resolution.kind === "none") {
      errors.push(`caller ${repo}: no check-contract composite step`);
      continue;
    }
    errors.push(
      ...checkPinnedComposite(policy, repo, resolution.sha, resolution.runSh, resolution.actionYml),
    );
  }
  return errors;
}

export function checkGeneratedTemplate(policy, orgTemplate, committedTemplates) {
  return orgTemplate === renderTemplate(policy) || committedTemplates.includes(orgTemplate)
    ? []
    : [
        "org PR template: matches neither this branch's generated template nor any version committed on standards main; change policy.json here and let the sync deliver it",
      ];
}
