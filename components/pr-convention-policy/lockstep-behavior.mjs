import { analyzeBodies } from "./lockstep-analyzer.mjs";
import { DriftError } from "./lockstep-constants.mjs";
import { runPrPreflight } from "./pr-preflight.mjs";

export const CLAUSE_DELIMITERS = [".", "!", "?", ";", ","];
export const NON_DELIMITERS = [":", "-", "(", ")", '"', "/", "[", "]", "*", "&"];
const SUFFIX_HOSTS = ["wo", "ca", "is", "should"];
const htmlComment = (text) => `<!-- ${text} -->`;
export const MASKINGS = [
  ["an HTML comment", htmlComment],
  ["a multi-line HTML comment", (text) => `<!--\n${text}\n-->`],
  ["a backtick fence", (text) => `\`\`\`\n${text}\n\`\`\``],
  ["a tilde fence with an info string", (text) => `~~~text\n${text}\n~~~`],
  ["an indented code block", (text) => `    ${text}`],
  ["a tab-indented code block", (text) => `\t${text}`],
  ["inline code", (text) => `See \`${text}\` here`],
  ["inline code of two backticks", (text) => `\`\`${text}\`\``],
];
export const UNTERMINATED_MASKINGS = [
  ["an unclosed HTML comment", (text) => `<!--\n${text}`],
  ["an unclosed backtick fence", (text) => `\`\`\`\n${text}`],
  ["an unclosed tilde fence", (text) => `~~~\n${text}`],
];
// GitHub's closing keywords, every inflection both copies accept.
// https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
export const GITHUB_CLOSING_KEYWORDS = [
  "close",
  "closes",
  "closed",
  "fix",
  "fixes",
  "fixed",
  "resolve",
  "resolves",
  "resolved",
];
const FILLERS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india"];

function fillers(count) {
  return Array.from({ length: count }, (_, index) => {
    if (index < FILLERS.length) {
      return FILLERS[index];
    }
    let suffix = "";
    for (let rest = index - FILLERS.length; ; rest = Math.floor(rest / 26) - 1) {
      suffix = String.fromCharCode(97 + (rest % 26)) + suffix;
      if (rest < 26) {
        break;
      }
    }
    return `filler${suffix}`;
  });
}

const capitalize = (word) => `${word[0].toUpperCase()}${word.slice(1)}`;
const capitalizeWords = (phrase) => phrase.split(" ").map(capitalize).join(" ");

function sectionsTail(sections, target, content = "") {
  const rendered = sections.map(
    (section) => `\n\n## ${section}\n${section === target ? content : section[0].toLowerCase()}`,
  );
  return `${rendered.join("")}\n`;
}

function* closingKeywordCases({ closingKeywords }) {
  for (const keyword of closingKeywords) {
    const lower = keyword.toLowerCase();
    yield [`${keyword} #12`, { closing: true }];
    yield [`${keyword} owner/repo#12`, { closing: true }];
    yield [`${keyword.toUpperCase()} #12`, { closing: true }];
    yield [`${keyword}: #12`, { closing: true }];
    yield [`${keyword}#12`, { closing: true }];
    yield [`${keyword}\t#12`, { closing: true }];
    yield [`${keyword} #12\r`, { closing: true }];
    yield [`- ${keyword} #12`, { closing: true }];
    yield [`> ${keyword} #12`, { closing: true }];
    yield [`x${lower} #12`, {}];
    yield [`${keyword} #12x`, {}];
    yield [`${keyword} https://github.com/owner/repo/issues/12`, {}];
  }
}

function* nonClosingMarkerCases({ nonClosingMarkers }) {
  for (const marker of nonClosingMarkers) {
    yield [`${marker}: #12`, { nonClosing: true }];
    yield [`   ${marker}: owner/repo#12`, { nonClosing: true }];
    yield [`See ${marker}: #12 for context`, {}];
    yield [`${marker}: #12 and more`, {}];
    yield [`${marker.toUpperCase()}: #12`, { nonClosing: true }];
    yield [`${marker}:#12`, { nonClosing: true }];
    yield [`${marker}: #12 \t`, { nonClosing: true }];
    yield [`${marker}: #12\r`, { nonClosing: true }];
    yield [`${marker} #12`, {}];
    yield [`- ${marker}: #12`, { nonClosing: true }];
    yield [`-${marker}: #12`, {}];
    yield [`> ${marker}: #12`, {}];
    if (marker.includes(" ")) {
      yield [`${marker.replaceAll(" ", " \t")}: #12`, { nonClosing: true }];
    }
  }
}

function* noIssueMarkerCases({ noIssueMarkers }) {
  for (const marker of noIssueMarkers) {
    yield [`${marker}: housekeeping`, { noIssue: true }];
    yield [`${marker.toUpperCase()}: housekeeping`, { noIssue: true }];
    yield [`There is ${marker.toLowerCase()} here`, { noIssue: true }];
    yield [`${marker}s here`, {}];
  }
}

const firstTriggerOf = ({ negatedClosers }) => negatedClosers.triggerWords[0];
const negatedLine = (body, closer) =>
  `This does ${firstTriggerOf(body)} ${closer.toLowerCase()} #12`;
const curlyQuotes = (text) => text.replaceAll("'", "’");

function linkageLines({ nonClosingMarkers, noIssueMarkers }, closer) {
  return [
    { text: `${closer} #11`, expect: { closing: true } },
    ...nonClosingMarkers.map((marker) => ({
      text: `${marker}: #13`,
      expect: { nonClosing: true },
    })),
    ...noIssueMarkers.map((marker) => ({
      text: `${marker}: housekeeping`,
      expect: { noIssue: true },
    })),
  ];
}

function* triggerWordCases({ negatedClosers }, closer) {
  const { triggerSuffixes, triggerWords, wordWindow } = negatedClosers;
  const lower = closer.toLowerCase();
  const inside = fillers(wordWindow - 1).join(" ");
  const outside = fillers(wordWindow).join(" ");
  for (const trigger of [...triggerWords, ...triggerSuffixes.map((suffix) => `does${suffix}`)]) {
    yield [`${trigger} ${inside} ${closer} #12`.replace("  ", " "), { negated: trigger }];
    yield [`${trigger} ${outside} ${closer} #12`, { closing: true }];
    for (const cased of [trigger.toUpperCase(), capitalize(trigger)]) {
      yield [`This ${cased} ${lower} #12`, { negated: cased }];
    }
    if (trigger.includes("'")) {
      for (const written of [trigger, trigger.toUpperCase()]) {
        yield [`This ${curlyQuotes(written)} ${lower} #12`, { negated: written }];
      }
    }
  }
}

function* triggerSuffixCases({ negatedClosers }, closer) {
  const lower = closer.toLowerCase();
  const words = negatedClosers.triggerSuffixes.flatMap((suffix) =>
    SUFFIX_HOSTS.map((host) => `${host}${suffix}`),
  );
  for (const cased of words.flatMap((word) => [word, word.toUpperCase(), capitalize(word)])) {
    yield [`This ${cased} ${lower} #12`, { negated: cased }];
    if (cased.includes("'")) {
      yield [`This ${curlyQuotes(cased)} ${lower} #12`, { negated: cased }];
    }
  }
}

function* negationReachCases(body, closer) {
  const { affirmativePhrases, wordWindow } = body.negatedClosers;
  const firstTrigger = firstTriggerOf(body);
  const lower = closer.toLowerCase();
  const outside = fillers(wordWindow).join(" ");
  yield [`This ${firstTrigger}e ${lower} #12`, { closing: true }];
  yield [`This can${firstTrigger} ${lower} #12`, { closing: true }];
  yield [`${firstTrigger} ${outside.replace(" ", "-")} ${closer} #12`, { closing: true }];
  const references = Array.from({ length: wordWindow }, (_, index) => `#${index + 1}`);
  yield [`${firstTrigger} ${references.join(" ")} ${closer} #12`, { negated: firstTrigger }];
  yield [`${firstTrigger}\n${closer} #12`, { closing: true }];
  for (const delimiter of CLAUSE_DELIMITERS) {
    yield [`It is ${firstTrigger}${delimiter} ${closer} #12`, { closing: true }];
  }
  for (const mark of NON_DELIMITERS) {
    yield [`It is ${firstTrigger}${mark} ${closer} #12`, { negated: firstTrigger }];
  }
  for (const phrase of affirmativePhrases) {
    for (const cased of [phrase, phrase.toUpperCase(), capitalizeWords(phrase)]) {
      yield [`This ${cased} ${lower} #12`, { closing: true }];
    }
  }
}

function* negationBesideLinkageCases(body, closer) {
  const firstTrigger = firstTriggerOf(body);
  const negated = negatedLine(body, closer);
  for (const { text, expect } of linkageLines(body, closer)) {
    yield [`${text}\n${negated}`, { ...expect, negated: firstTrigger }];
    yield [`${negated}\n${text}`, { ...expect, negated: firstTrigger }];
  }
  const bothWays = { closing: true, negated: firstTrigger };
  yield [`${closer} #11 but does ${firstTrigger} ${closer.toLowerCase()} #12`, bothWays];
  yield [`${negated}; ${closer} #11`, bothWays];
}

function* negatedCloserCases(body) {
  for (const closer of body.closingKeywords) {
    yield* triggerWordCases(body, closer);
    yield* triggerSuffixCases(body, closer);
    yield* negationReachCases(body, closer);
    yield* negationBesideLinkageCases(body, closer);
  }
  const negated = negatedLine(body, body.closingKeywords[0]);
  const negatedOnly = { noIssue: true, negated: firstTriggerOf(body) };
  for (const marker of body.noIssueMarkers) {
    yield [`${marker}; ${negated.toLowerCase()}`, negatedOnly];
    yield [`${negated}; ${marker.toLowerCase()}`, negatedOnly];
  }
}

function* pairedLinkageCases(body) {
  const linkage = linkageLines(body, body.closingKeywords[0]);
  for (const first of linkage) {
    for (const second of linkage.filter((line) => line !== first)) {
      yield [`${first.text}\n${second.text}`, { ...first.expect, ...second.expect }];
    }
  }
}

function* githubKeywordCases(body) {
  const firstTrigger = firstTriggerOf(body);
  const spelled = body.closingKeywords.map((keyword) => keyword.toLowerCase());
  for (const form of GITHUB_CLOSING_KEYWORDS) {
    if (!spelled.includes(form)) {
      yield [`${capitalize(form)} #12`, { closing: true }];
      yield [`${form.toUpperCase()} #12`, { closing: true }];
    }
    yield [`This does ${firstTrigger} ${form} #12`, { negated: firstTrigger }];
  }
}

function* maskedCases(body) {
  const { closingKeywords, nonClosingMarkers, noIssueMarkers } = body;
  const negatedLines = closingKeywords.map((closer) => negatedLine(body, closer));
  const maskedLines = [
    `${closingKeywords[0]} #12`,
    ...nonClosingMarkers.map((marker) => `${marker}: #12`),
    ...negatedLines,
    `${noIssueMarkers[0]}: housekeeping`,
  ];
  for (const [, mask] of MASKINGS) {
    for (const text of maskedLines) {
      yield [mask(text), {}];
    }
    for (const negated of negatedLines) {
      yield [`${mask(negated)}\n\n${nonClosingMarkers[0]}: #13`, { nonClosing: true }];
    }
  }
  for (const [, mask] of UNTERMINATED_MASKINGS) {
    for (const text of maskedLines) {
      yield [mask(text), {}];
    }
  }
}

export function linkageMatrix({ body }) {
  const none = { closing: false, nonClosing: false, noIssue: false, negated: null };
  const tail = sectionsTail(body.requiredSections);
  return [
    ...closingKeywordCases(body),
    ...nonClosingMarkerCases(body),
    ...noIssueMarkerCases(body),
    ...negatedCloserCases(body),
    ...pairedLinkageCases(body),
    ...githubKeywordCases(body),
    ...maskedCases(body),
  ].map(([line, expect]) => ({ line, expect: { ...none, ...expect }, body: `${line}${tail}` }));
}

function describe(verdict) {
  const parts = [];
  if (verdict.closing) parts.push("closing");
  if (verdict.nonClosing) parts.push("non-closing");
  if (verdict.noIssue) parts.push("no-issue");
  if (verdict.negated) parts.push(`negated by "${verdict.negated}"`);
  return parts.length === 0 ? "no linkage" : parts.join(" + ");
}

function reportMismatches(mismatches, location) {
  if (mismatches.length === 0) {
    return;
  }
  const shown = mismatches
    .slice(0, 6)
    .map(
      ({ line, expected, actual }) =>
        `${JSON.stringify(line)} should be ${expected}, got ${actual}`,
    );
  const more =
    mismatches.length > shown.length ? `; and ${mismatches.length - shown.length} more` : "";
  throw new DriftError(
    `${location}: linkage behavior differs from policy on ${mismatches.length} sample bod${mismatches.length === 1 ? "y" : "ies"}: ${shown.join("; ")}${more}`,
  );
}

export const unquoteAwk = (text) => text.replaceAll(`'"'"'`, "'");

export function parseCompositeSections(runShText, location) {
  const literal = [...runShText.matchAll(/section_report\("([^"]+)"\)/g)].map((m) => m[1]);
  if (literal.length > 0) {
    return literal;
  }
  const hasDynamicLoop =
    /for\s*\(i = 1; i <= req_count; i\+\+\)\s*\{\s*section_report\(req_sections\[i\]\)\s*\}/.test(
      runShText,
    ) && runShText.includes('ENVIRON["REQUIRED_SECTIONS"]');
  if (!hasDynamicLoop) {
    throw new DriftError(
      `${location}: no \`section_report("<name>")\` calls or dynamic \`req_sections\` loop found in run.sh`,
    );
  }
  const awkFallbacks = [...runShText.matchAll(/^\s*req_sections\[(\d+)\]\s*=\s*"([^"]+)"$/gm)].map(
    ([, index, name]) => ({ index: Number(index), name }),
  );
  if (
    awkFallbacks.length === 0 ||
    awkFallbacks.some((entry, position) => entry.index !== position + 1)
  ) {
    throw new DriftError(
      `${location}: dynamic \`req_sections\` loop lacks contiguous fallback \`req_sections[1..N] = "<name>"\` entries in run.sh`,
    );
  }
  const awkNames = awkFallbacks.map(({ name }) => name);
  const shellFn = runShText.match(/^resolve_required_sections\(\) \{([\s\S]*?)^\}$/m);
  if (shellFn) {
    const shellFallback = shellFn[1].match(/^\s*else\s*\n\s*printf '%s\\n' ([^\n]+)$/m);
    if (!shellFallback) {
      throw new DriftError(
        `${location}: resolve_required_sections() lacks a \`printf '%s\\n' ...\` fallback in run.sh`,
      );
    }
    const shellNames = shellFallback[1]
      .trim()
      .split(/\s+/)
      .map((token) => token.replace(/^['"]|['"]$/g, ""))
      .filter(Boolean);
    if (shellNames.join("\0") !== awkNames.join("\0")) {
      throw new DriftError(
        `${location}: resolve_required_sections() fallback (${shellNames.join(", ")}) differs from analyze_body() fallback (${awkNames.join(", ")})`,
      );
    }
  }
  return awkNames;
}

function extractCompositeAnalyzer(runShText, location) {
  const match = runShText.match(/^analyze_body\(\) \{\n {2}awk '\n([\s\S]*?)\n'\n\}$/m);
  if (!match) {
    throw new DriftError(
      `${location}: run.sh has no \`analyze_body() { awk '...' }\` analyzer to execute`,
    );
  }
  return unquoteAwk(match[1]);
}

export function parseCompositeIssueRef(runShText, location) {
  if (!runShText.includes('ENVIRON["ISSUE_REF_PATTERN"]')) {
    return null;
  }
  const declaration = runShText.match(/^DEFAULT_ISSUE_REF_PATTERN='([^']+)'$/m);
  const wired =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: bash, not a JS template
    runShText.includes('ISSUE_REF_PATTERN="${ISSUE_REF_PATTERN:-$DEFAULT_ISSUE_REF_PATTERN}"') &&
    /^export ISSUE_REF_PATTERN DEFAULT_ISSUE_REF_PATTERN$/m.test(runShText);
  if (!declaration || !wired) {
    throw new DriftError(
      `${location}: run.sh reads ISSUE_REF_PATTERN but does not declare and export DEFAULT_ISSUE_REF_PATTERN as its fallback`,
    );
  }
  return declaration[1];
}

function readVerdict(report) {
  const negated = report.find((line) => line.startsWith("negated\t"));
  return {
    closing: report.includes("closing"),
    nonClosing: report.includes("non-closing"),
    noIssue: report.includes("no-issue"),
    negated: negated?.split("\t")[2] ?? null,
  };
}

const ACCEPTED = "accepted";
const SECTION_EMPTY = "section-empty";
const SECTION_MISSING = "section-missing";

function sectionAliasSamples({ requiredSections, closingKeywords, sectionAliases }) {
  const renderBody = (sections, target, content) =>
    `${closingKeywords[0]} #12${sectionsTail(sections, target, content)}`;
  const samples = [];
  for (const [canonical, aliases] of Object.entries(sectionAliases ?? {})) {
    for (const alias of aliases) {
      const heading = `## ${alias} (alias for ## ${canonical})`;
      const aliasedSections = requiredSections.map((section) =>
        section === canonical ? alias : section,
      );
      samples.push(
        { line: heading, body: renderBody(aliasedSections), expected: ACCEPTED },
        {
          line: `empty ## ${canonical} + ${heading}`,
          body: renderBody([...requiredSections, alias], canonical),
          expected: ACCEPTED,
        },
        {
          line: `empty ${heading}`,
          body: renderBody(aliasedSections, alias),
          expected: SECTION_EMPTY,
        },
        {
          line: `comment-only ${heading}`,
          body: renderBody(aliasedSections, alias, htmlComment("placeholder")),
          expected: SECTION_EMPTY,
        },
        {
          line: `missing ## ${canonical} / ## ${alias}`,
          body: renderBody(requiredSections.filter((section) => section !== canonical)),
          expected: SECTION_MISSING,
        },
      );
    }
  }
  return samples;
}

function sectionOutcome(rules) {
  const failures = rules.filter((rule) => rule === SECTION_MISSING || rule === SECTION_EMPTY);
  return failures.join(", ") || ACCEPTED;
}

function serializeSectionAliases(sectionAliases) {
  return Object.entries(sectionAliases)
    .map(([canonical, aliases]) => `${canonical}=${aliases.join(",")}`)
    .join("\n");
}

function sectionMismatches(samples, reports, source) {
  const mismatches = [];
  for (const [index, { line, expected }] of samples.entries()) {
    const rules = reports[index]
      .filter((row) => row.includes("\t"))
      .map((row) => row.split("\t")[0]);
    const actual = sectionOutcome(rules);
    if (actual !== expected) {
      mismatches.push({ line: `SECTION_ALIASES ${source}: ${line}`, expected, actual });
    }
  }
  return mismatches;
}

const compositeMismatchCache = new Map();

export function checkCompositeBehavior(runShText, policy, location, wiringLocation = location) {
  const program = extractCompositeAnalyzer(runShText, location);
  const issueRef = parseCompositeIssueRef(runShText, wiringLocation);
  const key = `${JSON.stringify(policy.body)}\0${program}\0${issueRef}`;
  if (!compositeMismatchCache.has(key)) {
    const env =
      issueRef === null ? {} : { ISSUE_REF_PATTERN: issueRef, DEFAULT_ISSUE_REF_PATTERN: issueRef };
    const analyze = (cases, aliases) => {
      const bodies = cases.map(({ body }) => body);
      const inputs = aliases ? { ...env, SECTION_ALIASES: serializeSectionAliases(aliases) } : env;
      return analyzeBodies(program, bodies, inputs, location);
    };
    const samples = linkageMatrix(policy);
    const aliasSamples = sectionAliasSamples(policy.body);
    const reports = analyze([...samples, ...aliasSamples]);
    const mismatches = samples
      .map(({ line, expect }, index) => ({
        line,
        expected: describe(expect),
        actual: describe(readVerdict(reports[index])),
      }))
      .filter(({ expected, actual }) => expected !== actual);
    if (aliasSamples.length > 0) {
      const { sectionAliases } = policy.body;
      const [canonical] = Object.keys(sectionAliases);
      const override = { [canonical]: [`Custom ${canonical}`] };
      const custom = sectionAliasSamples({ ...policy.body, sectionAliases: override });
      mismatches.push(
        ...sectionMismatches(aliasSamples, reports.slice(samples.length), "unset"),
        ...sectionMismatches(aliasSamples, analyze(aliasSamples, sectionAliases), "policy"),
        ...sectionMismatches(custom, analyze(custom, override), "override"),
      );
    }
    compositeMismatchCache.set(key, mismatches);
  }
  reportMismatches(compositeMismatchCache.get(key), location);
}

function preflightVerdict(findings) {
  const triggerMatch = findings
    .filter((item) => item.rule === "negated-closing-keyword")
    .map((item) => /\(trigger "([^"]+)"\)/u.exec(item.message)?.[1] ?? null)
    .find((trigger) => trigger !== null);
  return {
    linked: !findings.some((item) => item.rule === "closing-keyword-missing"),
    negated: triggerMatch ?? null,
  };
}

export function checkPreflightBehavior(policy, location = "pr-preflight (behavior)") {
  const show = (verdict) =>
    `${verdict.linked ? "linked" : "unlinked"}${verdict.negated ? ` + negated by "${verdict.negated}"` : ""}`;
  const validTitle = `${policy.title.allowedTypes[0]}: verify lockstep`;
  const mismatches = [];

  for (const { line, body, expect } of linkageMatrix(policy)) {
    const findings = runPrPreflight({ title: validTitle, body, policy });
    const actual = preflightVerdict(findings);
    const expected = {
      linked: expect.closing || expect.nonClosing || expect.noIssue,
      negated: expect.negated,
    };
    if (show(actual) !== show(expected)) {
      mismatches.push({ line, expected: show(expected), actual: show(actual) });
    }
  }
  for (const { line, body, expected } of sectionAliasSamples(policy.body)) {
    const rules = runPrPreflight({ title: validTitle, body, policy })
      .filter((item) => item.field === "body")
      .map((item) => item.rule);
    const actual = sectionOutcome(rules);
    if (actual !== expected) {
      mismatches.push({ line, expected, actual });
    }
  }
  reportMismatches(mismatches, location);
}
