import { renderTemplate } from "./contract-docs.mjs";
import {
  checkCompositeBehavior,
  checkHookBehavior,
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
  parseGatePatterns,
  parseGateSections,
  parseMarkdownHeadings,
  parseValidatorNegation,
  parseValidatorNonClosing,
  parseValidatorPatterns,
  parseValidatorSections,
} from "./lockstep-parsers.mjs";

function assertPatternsEnforce(patterns, policy, location, { lowercaseProbe = false } = {}) {
  const probe = (text) => (lowercaseProbe ? text.toLowerCase() : text);
  const missing = [];
  for (const keyword of policy.body.closingKeywords) {
    if (!patterns.keyword.test(probe(` ${keyword} #12 `))) {
      missing.push(`closing keyword "${keyword}"`);
    }
  }
  for (const marker of policy.body.noIssueMarkers) {
    if (!patterns.marker.test(probe(` ${marker}: none `))) {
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

function assertExactSections(actual, expected, location) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new DriftError(
      `${location}: section list [${actual.join(", ")}] != policy [${expected.join(", ")}]`,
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
      assertExactSections(
        parseCompositeSections(runShText, location),
        policy.body.requiredSections,
        location,
      ),
    patterns: () =>
      assertPatternsEnforce(
        parseCompositePatterns(runShText, location),
        policy,
        label("enforcement patterns"),
        { lowercaseProbe: true },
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
    assertExactSections(
      parseValidatorSections(texts.hookValidator, "hook validator"),
      sections,
      "hook validator",
    ),
  );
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
  run(() =>
    assertPatternsEnforce(
      parseValidatorPatterns(texts.hookValidator, "hook validator"),
      policy,
      "hook validator (enforcement patterns)",
      { lowercaseProbe: true },
    ),
  );
  run(gate.nonClosing);
  run(gate.negation);
  run(() =>
    assertNonClosing(
      parseValidatorNonClosing(texts.hookValidator, "hook validator (non-closing markers)"),
      policy,
      "hook validator (non-closing markers)",
    ),
  );
  run(() =>
    assertNegation(
      parseValidatorNegation(texts.hookValidator, "hook validator (negated closers)"),
      policy,
      "hook validator (negated closers)",
    ),
  );
  run(gate.issueRefDefault);
  run(gate.behavior);
  run(gate.verdictReads);
  run(() => checkHookBehavior(texts.hookValidator, policy, "hook validator (behavior)"));
  return errors;
}

function pinLabel(sha) {
  return sha === "main" ? "at main" : `pin ${sha.slice(0, 7)}`;
}

export function checkPinnedReusable(policy, repo, sha, reusableText) {
  const location = `caller ${repo} ${pinLabel(sha)}`;
  const errors = [];
  const run = (fn) => collect(errors, fn);
  run(() =>
    assertExactSections(
      parseGateSections(reusableText, location),
      policy.body.requiredSections,
      location,
    ),
  );
  run(() => assertPatternsEnforce(parseGatePatterns(reusableText, location), policy, location));
  return errors;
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
      errors.push(
        `caller ${repo}: no check-contract composite step and no pr-issue-linkage caller`,
      );
      continue;
    }
    if (resolution.kind === "composite") {
      errors.push(
        ...checkPinnedComposite(
          policy,
          repo,
          resolution.sha,
          resolution.runSh,
          resolution.actionYml,
        ),
      );
      continue;
    }
    errors.push(...checkPinnedReusable(policy, repo, resolution.sha, resolution.reusable));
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
