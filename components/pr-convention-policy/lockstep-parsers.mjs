import { parse as parseYaml } from "yaml";

import { parseCompositeIssueRef, unquoteAwk } from "./lockstep-behavior.mjs";
import {
  COMPOSITE_DIRECTORY,
  DriftError,
  PR_CONTRACT_DIRECTORY,
  REPORT_DIRECTORY,
} from "./lockstep-constants.mjs";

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

const TITLE_RULE_MODULE = "title-rule.sh";

export function listSourcedModules(runShText) {
  return [...runShText.matchAll(/^\s+([\w-]+\.sh)(?: \\|; do)$/gm)].map((m) => m[1]);
}

const readsCommitConvention = (runShText) =>
  runShText.includes(`\nsource "\${BASH_SOURCE[0]%/*}/${TITLE_RULE_MODULE}"\n`) ||
  listSourcedModules(runShText).includes(TITLE_RULE_MODULE);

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

export function parseMarkdownHeadings(markdownText) {
  return [...markdownText.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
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
      /analysis="(\$scratch|\$\{scratch_dir\})\/analysis\.txt"\s*\n\s*analyze_body <"\1\/body\.txt" >"\$analysis"\n/,
    ],
    [
      "a linkage module gets the directory that holds the analyzer's input",
      {
        test: (text) =>
          !/analyze_body <"\$\{scratch_dir\}\/body\.txt"/.test(text) ||
          /^evaluate_pr_linkage "\$pr_author" "\$scratch" "\$pr_response"$/m.test(text),
      },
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
          String.raw`negated_quoted=""(?: kind text trigger)?\s*\n\s*while IFS=\$'\\t' read -r kind text trigger; do\s*\n\s*case "\$kind" in\s*\n(?:(?!\bdone\b)[\s\S])*?\n\s*negated\) negated_quoted\+=[^\n]*\n(?:(?!\bdone\b)[\s\S])*?done <"\$analysis"\n\s*\n\s*if \[\[ -n "\$negated_quoted" \]\]; then\s*\n\s*linkage_errors\+=\("Negated closing reference`,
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
const COMPOSITE_DIRECTORY_PATTERN = `(?:${[
  COMPOSITE_DIRECTORY,
  REPORT_DIRECTORY,
  PR_CONTRACT_DIRECTORY,
]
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

export function detectArtifactPin(workflowText) {
  const pinned = workflowText.match(COMPOSITE_PIN_PATTERN);
  if (pinned) {
    return { kind: "composite", sha: pinned[1] };
  }
  if (COMPOSITE_LOCAL_PATTERN.test(workflowText)) {
    return { kind: "composite", sha: "main", local: true };
  }
  return null;
}
