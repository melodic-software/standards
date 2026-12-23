import { parse as parseYaml } from "yaml";

import { parseCompositeIssueRef, unquoteAwk } from "./lockstep-behavior.mjs";
import { COMPOSITE_DIRECTORY, DriftError, REPORT_DIRECTORY } from "./lockstep-constants.mjs";

function compositeKeywordPattern(runShText, location) {
  const literal = runShText.match(/match\(chunk, \/(.+)\/\)\) break/);
  if (literal) {
    return literal[1];
  }
  const matchLoop = /match\(chunk, closing_regex\)\) break/.test(runShText);
  const gsubPass =
    /^\s*marked = lower$/m.test(runShText) &&
    /^\s*gsub\(closing_regex, "\\n&\\n", marked\)$/m.test(runShText) &&
    /^\s*count = split\(marked, pieces, "\\n"\)$/m.test(runShText);
  if (!matchLoop && !gsubPass) {
    return null;
  }
  const issueRef = parseCompositeIssueRef(runShText, location);
  const separator = runShText.match(/^\s*separator = custom \? "[^"]*" : "([^"]*)"$/m);
  const assembled = runShText.match(/^\s*closing_regex = "([^"]*)" separator ref$/m);
  const reference = /^\s*ref = "\(" ref "\)"$/m.test(runShText);
  if (issueRef === null || !separator || !assembled || !reference) {
    return null;
  }
  return `${assembled[1]}${separator[1]}(${issueRef})`;
}

export function parseCompositePatterns(runShText, location) {
  const keyword = compositeKeywordPattern(runShText, location);
  const marker = runShText.match(/tolower\(body\) ~ \/(.+)\/\) print "no-issue"/);
  if (!keyword || !marker) {
    throw new DriftError(
      `${location}: closing-keyword / no-issue-marker match expressions not found in run.sh`,
    );
  }
  if (!/lower = tolower\(line\)/.test(runShText)) {
    throw new DriftError(
      `${location}: the closing-keyword scan no longer lowercases the line (\`lower = tolower(line)\`), so the extracted pattern is not the one the gate applies`,
    );
  }
  return { keyword: new RegExp(keyword), marker: new RegExp(marker[1]) };
}

function parseActionYml(actionYmlText, location) {
  try {
    return parseYaml(actionYmlText);
  } catch (error) {
    throw new DriftError(`${location}: action.yml is not parsable YAML: ${error.message}`);
  }
}

function declaredInputDefault({ actionYmlText, location, runShText, input, runShPattern }) {
  const declared = parseActionYml(actionYmlText, location)?.inputs?.[input]?.default;
  return declared === undefined ? runShText.match(runShPattern)?.groups.val : declared;
}

const readsCommitConvention = (runShText) =>
  /^source "\$\{BASH_SOURCE\[0\]%\/\*\}\/title-rule\.sh"$/m.test(runShText);

export function parseCompositeTypes(actionYmlText, location, runShText = "") {
  const declared = declaredInputDefault({
    actionYmlText,
    location,
    runShText,
    input: "types",
    runShPattern: /^\s*TYPES="\$\{TYPES:?-(?<val>[^}"]+)\}"/m,
  });
  if (declared === undefined && readsCommitConvention(runShText)) {
    return null;
  }
  if (typeof declared !== "string") {
    throw new DriftError(
      `${location}: neither action.yml \`inputs.types.default\` nor run.sh \`TYPES\` default is declared`,
    );
  }
  const types = declared
    .split(",")
    .map((type) => type.trim())
    .filter(Boolean);
  if (types.length === 0) {
    throw new DriftError(`${location}: the \`types\` input default is empty`);
  }
  return types;
}

export function parseCompositeRequireScope(actionYmlText, location, runShText = "") {
  const declared = declaredInputDefault({
    actionYmlText,
    location,
    runShText,
    input: "require-scope",
    runShPattern: /^\s*REQUIRE_SCOPE="\$\{REQUIRE_SCOPE:?-(?<val>true|false)\}"/m,
  });
  if (declared === "true" || (typeof declared === "boolean" && declared)) {
    return true;
  }
  if (declared === "false" || (typeof declared === "boolean" && !declared)) {
    return false;
  }
  if (declared === undefined) {
    throw new DriftError(
      `${location}: neither action.yml \`inputs.require-scope.default\` nor run.sh \`REQUIRE_SCOPE\` default is declared`,
    );
  }
  throw new DriftError(
    `${location}: \`inputs.require-scope.default\` is not a boolean: ${JSON.stringify(declared)}`,
  );
}

export function assertCompositeIssueRefDefault(runShText, actionYmlText, location) {
  const issueRef = parseCompositeIssueRef(runShText, location);
  if (issueRef === null) {
    return;
  }
  const declared = parseActionYml(actionYmlText, location)?.inputs?.["issue-ref-pattern"]?.default;
  if (declared !== undefined && declared !== "" && declared !== issueRef) {
    throw new DriftError(
      `${location}: action.yml's \`issue-ref-pattern\` default ${JSON.stringify(declared)} differs from run.sh's DEFAULT_ISSUE_REF_PATTERN ${JSON.stringify(issueRef)}`,
    );
  }
}

export function parseGateSections(workflowText, location) {
  const arrayMatch = workflowText.match(/const requiredSections = \[([\s\S]*?)\n\s*\];/);
  if (!arrayMatch) {
    throw new DriftError(`${location}: no \`const requiredSections = [...]\` block found`);
  }
  const names = [...arrayMatch[1].matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1]);
  if (names.length === 0) {
    throw new DriftError(`${location}: requiredSections block carries no name: entries`);
  }
  return names;
}

export function parseGatePatterns(workflowText, location) {
  const keyword = workflowText.match(/const CLOSING_KEYWORD =\s*\/(.+)\/([dgimsuvy]*);/);
  const marker = workflowText.match(/const NO_ISSUE_MARKER =\s*\/(.+)\/([dgimsuvy]*);/);
  if (!keyword || !marker) {
    throw new DriftError(
      `${location}: CLOSING_KEYWORD / NO_ISSUE_MARKER regex declarations not found`,
    );
  }
  // `g` and `y` make `.test()` stateful via lastIndex, so repeated probes would read a moved cursor.
  // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RegExp/test
  const probeFlags = (flags) => flags.replaceAll(/[gy]/g, "");
  return {
    keyword: new RegExp(keyword[1], probeFlags(keyword[2])),
    marker: new RegExp(marker[1], probeFlags(marker[2])),
  };
}

export function parseValidatorSections(shellText, location) {
  const match = shellText.match(/REQUIRED_SECTIONS=\(([^)]*)\)/);
  if (!match) {
    throw new DriftError(`${location}: no REQUIRED_SECTIONS=(...) declaration found`);
  }
  const names = match[1].split(/\s+/).filter(Boolean);
  if (names.length === 0) {
    throw new DriftError(`${location}: REQUIRED_SECTIONS declaration is empty`);
  }
  return names;
}

export function parseMarkdownHeadings(markdownText) {
  return [...markdownText.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
}

const VALIDATOR_OPERANDS = {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: bash parameter expansions, not JS placeholders
  CLOSING_ERE: { operand: "chunk", sources: ['lower="${line,,}"', 'chunk="${lower:off}"'] },
  NO_ISSUE_ERE: { operand: "lower", sources: [`lower=$'\\n'"\${1,,}"$'\\n'`] },
};

function assertValidatorOperand(shellText, name, location) {
  const { operand, sources } = VALIDATOR_OPERANDS[name];
  const uses = [...shellText.matchAll(new RegExp(`"\\$(\\w+)" =~ \\$${name}\\b`, "g"))];
  const lowercased =
    uses.length > 0 &&
    uses.every((use) => use[1] === operand) &&
    sources.every((source) => shellText.includes(source));
  if (!lowercased) {
    throw new DriftError(
      `${location}: scan_linkage no longer matches ${name} only against the lowercased \`$${operand}\` (${sources.join(", ")}), so the extracted pattern is not the one the hook applies`,
    );
  }
}

const ereToJs = (ere) =>
  new RegExp(ere.replaceAll("[[:space:]]", "\\s").replaceAll("[[:blank:]]", "[ \\t]"));

export function parseValidatorPatterns(shellText, location) {
  const keyword = shellText.match(/^CLOSING_ERE='([^']+)'/m);
  const marker = shellText.match(/^NO_ISSUE_ERE='([^']+)'/m);
  if (!keyword || !marker) {
    throw new DriftError(`${location}: CLOSING_ERE / NO_ISSUE_ERE declarations not found`);
  }
  assertValidatorOperand(shellText, "CLOSING_ERE", location);
  assertValidatorOperand(shellText, "NO_ISSUE_ERE", location);
  return { keyword: ereToJs(keyword[1]), marker: ereToJs(marker[1]) };
}

function nonClosingAlternation(pattern, location) {
  const group = pattern.match(
    /^\^(?: \{0,3\})?(?:\(\[-\*\+\](?:\[ \\t\]|\[\[:blank:\]\])\+\)\?)?\(([^()]+)\):/,
  );
  if (!group) {
    throw new DriftError(
      `${location}: the non-closing pattern does not open with an anchored \`^(<marker>|...):\` group: ${pattern}`,
    );
  }
  return group[1]
    .split("|")
    .map((marker) => marker.replaceAll(/\[\[:blank:\]\]\+|\[ \\t\]\+/g, " "));
}

export function parseValidatorNonClosing(shellText, location) {
  const declaration = shellText.match(/^NON_CLOSING_ERE='([^']+)'/m);
  if (!declaration) {
    throw new DriftError(`${location}: NON_CLOSING_ERE declaration not found`);
  }
  return { markers: nonClosingAlternation(declaration[1], location) };
}

export function parseCompositeNonClosing(runShText, location) {
  const declaration =
    runShText.match(/rest ~ \/(.+)\/\) \{\s*has_non_closing = 1/) ??
    (/rest ~ non_closing_regex\) \{\s*has_non_closing = 1/.test(runShText)
      ? runShText.match(/^\s*non_closing_regex = "([^"]*)" ref "[^"]*"$/m)
      : null);
  if (!declaration) {
    throw new DriftError(
      `${location}: the \`rest ~ /.../\` non-closing marker test (has_non_closing = 1) was not found in run.sh`,
    );
  }
  return { markers: nonClosingAlternation(declaration[1], location) };
}

export function assertCompositeVerdictReads(runShText, location) {
  const reportWrites = runShText.match(/>>?\s*"\$analysis"/g) ?? [];
  const links = [
    [
      "the PR body is written to the analyzer's input",
      /jq -r (?:'\.body \/\/ ""'|\.body) <"\$pr_json" >"\$scratch\/body\.txt"/,
    ],
    [
      "analyze_body writes the report run.sh reads",
      /analysis="\$scratch\/analysis\.txt"\s*\n\s*analyze_body <"\$scratch\/body\.txt" >"\$analysis"\n/,
    ],
    ["nothing else writes the report", { test: () => reportWrites.length === 1 }],
    [
      "a missing or empty section report is a linkage error",
      new RegExp(
        [
          String.raw`while IFS=\$'\\t' read -r kind name _rest; do\s*\n\s*case "\$kind" in\s*\n\s*section-missing\)\s*\n\s*linkage_errors\+=\("Missing a \\"## \$\{name\}\\" section\.[^\n]*\n\s*;;\s*\n\s*section-empty\)\s*\n\s*linkage_errors\+=\("The \\"## \$\{name\}\\" section is empty\."\)\s*\n\s*;;\s*\n\s*\*\) ;;\s*\n\s*esac\s*\n\s*done <"\$analysis"\n`,
          String.raw`while IFS=\$'\\t' read -r kind text trigger; do\s*\n\s*case "\$kind" in\s*\n\s*section-missing\) linkage_errors\+=\("Missing a \\"## \$\{text\}\\" section\.[^\n]*\n\s*section-empty\) linkage_errors\+=\("The \\"## \$\{text\}\\" section is empty\.[^\n]*"\) ;;\s*\n(?:\s*negated\)[^\n]*\n)?\s*\*\) ;;\s*\n\s*esac\s*\n\s*done <"\$analysis"\n`,
        ].join("|"),
      ),
    ],
    [
      "a `non-closing` report satisfies linkage",
      /(?:if ! grep -qx 'closing' "\$analysis" &&\s*! grep -qx 'non-closing' "\$analysis" &&\s*! grep -qx 'no-issue' "\$analysis"|if ! grep -qxE 'closing\|non-closing\|no-issue' "\$analysis"); then\s*\n\s*linkage_errors\+=\((?:'Missing a native|"Missing a \$\{keyword_kind\}) closing keyword/,
    ],
    [
      "a `negated` report is a linkage error",
      new RegExp(
        [
          String.raw`negated_quoted=""\s*\n\s*while IFS=\$'\\t' read -r kind text trigger; do\s*\n\s*\[\[ "\$kind" == negated \]\] \|\| continue\n(?:(?!\bdone\b)[\s\S])*?done <"\$analysis"\n\s*\n\s*if \[\[ -n "\$negated_quoted" \]\]; then\s*\n\s*linkage_errors\+=\("Negated closing reference`,
          String.raw`negated_quoted=""\s*\n\s*while IFS=\$'\\t' read -r kind text trigger; do\s*\n\s*case "\$kind" in\s*\n(?:(?!\bdone\b)[\s\S])*?\n\s*negated\) negated_quoted\+=[^\n]*\n(?:(?!\bdone\b)[\s\S])*?done <"\$analysis"\n\s*\n\s*if \[\[ -n "\$negated_quoted" \]\]; then\s*\n\s*linkage_errors\+=\("Negated closing reference`,
        ].join("|"),
      ),
    ],
    [
      "a linkage error fails the check",
      /if \[\[ \$\{#linkage_errors\[@\]\} -gt 0 \]\]; then\s*\n\s*linkage_result=fail\n/,
    ],
  ];
  const missing = links.filter(([, pattern]) => !pattern.test(runShText));
  if (missing.length > 0) {
    throw new DriftError(
      `${location}: run.sh no longer acts on the analyzer's report: ${missing.map(([link]) => link).join("; ")}`,
    );
  }
}

export function parseValidatorNegation(shellText, location) {
  const window =
    shellText.match(/\(\(n > (\d+)\)\) && first=\$\(\(n - (\d+)\)\)/) ??
    shellText.match(/i >= 0 && \$\{#words\[@\]\} < (\d+);/);
  const affirmative = shellText.match(
    /\[\[ "\$lower" == (\w+) \]\] && \(\(i \+ 1 < n\)\) && \[\[ "\$\{words\[i \+ 1\],,\}" == (\w+) \]\] && continue/,
  );
  const cases = shellText.match(/case "\$lower" in\s*\n\s*([^\n)]+)\)/);
  if (!window || !affirmative || !cases) {
    throw new DriftError(
      `${location}: negation_trigger_to's window, "not only" exception, or trigger \`case\` not found`,
    );
  }
  const words = [];
  const suffixes = [];
  for (const alternative of cases[1].split("|").map((item) => item.trim())) {
    const suffix = alternative.match(/^\*"([^"]+)"$/);
    if (suffix) {
      suffixes.push(suffix[1]);
    } else if (/^[a-z]+$/.test(alternative)) {
      words.push(alternative);
    } else {
      throw new DriftError(
        `${location}: negation_trigger_to has a trigger alternative this check cannot read: ${alternative}`,
      );
    }
  }
  return {
    triggerWords: words,
    triggerSuffixes: suffixes,
    affirmativePhrases: [`${affirmative[1]} ${affirmative[2]}`],
    wordWindow: Number(window[1]),
  };
}

function compositeNegationWindow(runShText) {
  const lastWords = runShText.match(/first = \(count > (\d+)\) \? count - (\d+) : 1/);
  if (lastWords) {
    return lastWords;
  }
  const backward = runShText.match(/if \(in_word && has_letter && \+\+seen == (\d+)\) break/);
  if (backward && /^\s*tail = substr\(line, start, keyword_index - start\)$/m.test(runShText)) {
    return backward;
  }
  return null;
}

export function parseCompositeNegation(runShText, location) {
  const window = compositeNegationWindow(runShText);
  const affirmative = runShText.match(
    /if \(lower == "(\w+)" && i < count && tolower\(words\[i \+ 1\]\) == "(\w+)"\) continue/,
  );
  const triggers = runShText.match(
    /if \((lower == "\w+"(?:\s*\|\|\s*lower == "\w+")*)\) return word/,
  );
  const suffix = unquoteAwk(runShText).match(
    /if \(tolower\(substr\(word, length\(word\) - (\d+)\)\) == "([^"]+)"\) return word/,
  );
  if (!window || !affirmative || !triggers || !suffix) {
    throw new DriftError(
      `${location}: negation_trigger's window, "not only" exception, trigger words, or suffix test not found in run.sh`,
    );
  }
  return {
    triggerWords: [...triggers[1].matchAll(/lower == "(\w+)"/g)].map((m) => m[1]),
    triggerSuffixes: [suffix[2]],
    affirmativePhrases: [`${affirmative[1]} ${affirmative[2]}`],
    wordWindow: Number(window[1]),
  };
}

const USES_PREFIX = String.raw`^[^#\n]*\buses:\s*`;
const COMPOSITE_DIRECTORY_PATTERN = `(?:${[COMPOSITE_DIRECTORY, REPORT_DIRECTORY]
  .map((directory) => directory.replaceAll(".", "\\."))
  .join("|")})`;
const COMPOSITE_PIN_PATTERN = new RegExp(
  `${USES_PREFIX}melodic-software/ci-workflows/${COMPOSITE_DIRECTORY_PATTERN}@([0-9a-f]{40}|main)(?=[\\s"']|$)`,
  "m",
);
const COMPOSITE_LOCAL_PATTERN = new RegExp(
  `${USES_PREFIX}[.$]/${COMPOSITE_DIRECTORY_PATTERN}(?=\\s|$)`,
  "m",
);
const REUSABLE_PIN_PATTERN = new RegExp(
  `${USES_PREFIX}\\S*pr-issue-linkage\\.yml@([0-9a-f]{40})`,
  "m",
);

export function detectArtifactPin(workflowText) {
  const pinned = workflowText.match(COMPOSITE_PIN_PATTERN);
  if (pinned) {
    return { kind: "composite", sha: pinned[1] };
  }
  if (COMPOSITE_LOCAL_PATTERN.test(workflowText)) {
    return { kind: "composite", sha: "main", local: true };
  }
  const reusable = workflowText.match(REUSABLE_PIN_PATTERN);
  if (reusable) {
    return { kind: "reusable", sha: reusable[1] };
  }
  return null;
}

export function parseCallerPin(workflowText, location) {
  const match = workflowText.match(REUSABLE_PIN_PATTERN);
  if (!match) {
    throw new DriftError(`${location}: no 40-hex pr-issue-linkage.yml@<sha> pin found`);
  }
  return match[1];
}
