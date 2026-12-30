import { evaluateKnownAccountIds, evaluateModelVersions } from "./added-names.mjs";
import {
  evaluateBannedGdtoolkitConfigs,
  evaluateBidiUnicode,
  evaluateCantFailTests,
  evaluateContextBudgets,
  evaluateDeepParentTraversals,
  evaluateDiffMutationReport,
} from "./code-scanners.mjs";
import { DEFAULT_RATCHETS, isPlainObject } from "./defaults.mjs";
import { evaluateEmbeddedPrograms } from "./embedded-programs.mjs";
import { evaluateNamingFailingFile } from "./failing-file.mjs";
import { collectOrgLiteralPairs } from "./org-literal-rules.mjs";
import { evaluateActionShaPins } from "./sha-pins.mjs";
import { evaluateSuppressionGrowth } from "./suppression-growth.mjs";
import { evaluateHermeticTestCommits } from "./test-commits.mjs";
import { evaluateUnwiredTests } from "./unwired-tests.mjs";
import {
  evaluateEnvScripts,
  evaluateIfFormatPacking,
  evaluateInlineRunLines,
  evaluateInlineScriptLines,
  evaluateLegacyGithubJs,
  evaluateNegatedCompoundIf,
  evaluateWorkflowAndActionInputs,
  evaluateWorkflowComments,
  evaluateWorkflowIfComplexity,
  evaluateWorkflowLineCount,
} from "./workflow-scanners.mjs";

export { DEFAULT_RATCHETS };

const MODE_STRICTNESS = ["advisory", "auto", "enforcing"];
const RULE_LEVELS = new Set(["off", "warn", "error"]);

const { $schema: _schema, schemaVersion: _version, ...ORG_SETTINGS } = DEFAULT_RATCHETS;

function resolveSetting(orgValue, override) {
  if (RULE_LEVELS.has(orgValue) && typeof override === "boolean") {
    return override ? "error" : "off";
  }
  if (typeof orgValue === "object" && !Array.isArray(orgValue)) {
    return mergeByKey(orgValue, override ?? {});
  }
  return override ?? orgValue;
}

function mergeByKey(orgValue, override) {
  const merged = { ...orgValue };
  for (const [key, value] of Object.entries(override)) {
    const bothObjects = isPlainObject(orgValue[key]) && isPlainObject(value);
    merged[key] = bothObjects ? { ...orgValue[key], ...value } : value;
  }
  return merged;
}

export function resolvePolicyRatchetSettings(overrides) {
  return Object.fromEntries(
    Object.entries(ORG_SETTINGS).map(([key, orgValue]) => [
      key,
      resolveSetting(orgValue, overrides?.[key]),
    ]),
  );
}

function groupFindingsByFile(list) {
  return Map.groupBy(list, (item) => item.file);
}

function buildBaseMaxByName(baseList) {
  const maxByName = new Map();
  for (const item of baseList) {
    if (item.name === undefined) continue;
    const prev = maxByName.get(item.name) ?? 0;
    if (item.actual > prev) maxByName.set(item.name, item.actual);
  }
  return maxByName;
}

function classifySingleHeadItem({ item, baseSlotSize, baseMaxByName, hasBase, mode, buckets }) {
  const grewBySlot = item.actual > baseSlotSize;
  const baseNamed = item.name === undefined ? undefined : baseMaxByName.get(item.name);
  const grewByName = baseNamed !== undefined && item.actual > baseNamed;
  const isBlocking =
    item.severity !== "warning" &&
    (mode === "enforcing" || (mode === "auto" && hasBase && (grewBySlot || grewByName)));
  const entry = { rule: item.rule, file: item.file, line: item.line, message: item.message };
  if (item.suppression !== undefined) entry.suppression = item.suppression;
  if (isBlocking) {
    buckets.blockingFindings.push({ ...entry, severity: "error" });
    return;
  }
  buckets.advisoryFindings.push({ ...entry, severity: "warning" });
}

function takeUnchangedExpressions(headList, baseList) {
  const changedBase = [...baseList];
  const unchanged = [];
  const changed = [];
  for (const item of headList) {
    const index =
      item.expression === undefined
        ? -1
        : changedBase.findIndex((base) => base.expression === item.expression);
    if (index >= 0) changedBase.splice(index, 1);
    (index >= 0 ? unchanged : changed).push(item);
  }
  return { unchanged, changed, changedBase };
}

function classifyMonotonicFindings({ items, baseItems, mode, buckets }) {
  const baseByFile = baseItems ? groupFindingsByFile(baseItems) : null;
  const headByFile = groupFindingsByFile(items);
  for (const [file, fileItems] of headByFile.entries()) {
    const {
      unchanged,
      changed: headList,
      changedBase: baseList,
    } = mode === "auto"
      ? takeUnchangedExpressions(fileItems, baseByFile?.get(file) ?? [])
      : { unchanged: [], changed: fileItems, changedBase: baseByFile?.get(file) ?? [] };
    for (const { rule, line, message } of unchanged) {
      buckets.advisoryFindings.push({ rule, file, line, message, severity: "warning" });
    }
    const baseSizes = baseList.map((b) => b.actual).sort((a, b) => b - a);
    const baseMaxByName = buildBaseMaxByName(baseList);
    const rankedHead = [...headList].sort((a, b) => b.actual - a.actual);
    for (const [idx, item] of rankedHead.entries()) {
      classifySingleHeadItem({
        item,
        baseSlotSize: baseSizes[idx] ?? 0,
        baseMaxByName,
        hasBase: baseByFile !== null,
        mode,
        buckets,
      });
    }
  }
}

function budgetFindingGrew(item, base) {
  if (typeof item.maxLines === "number") {
    return (item.actualLines ?? 0) > (base?.lines ?? 0);
  }
  return item.actualBytes > (base?.bytes ?? 0);
}

function classifyBySeverity(findings, mode, buckets) {
  for (const item of findings) {
    if (item.severity === "error" && mode !== "advisory") {
      buckets.blockingFindings.push(item);
    } else {
      buckets.advisoryFindings.push({ ...item, severity: "warning" });
    }
  }
}

function classifyDirectFindings({ bidiFindings, budgetFindings, baseBudgetByFile, mode, buckets }) {
  classifyBySeverity(bidiFindings, mode, buckets);
  for (const item of budgetFindings) {
    const base = baseBudgetByFile?.get(item.file);
    const isBlocking =
      item.severity !== "warning" &&
      (mode === "enforcing" ||
        (mode === "auto" && baseBudgetByFile !== null && budgetFindingGrew(item, base)));
    if (isBlocking) {
      buckets.blockingFindings.push(item);
    } else {
      buckets.advisoryFindings.push({ ...item, severity: "warning" });
    }
  }
}

function restoreBaseTree(baseFiles, changes) {
  const removed = (changes?.baseFiles ?? []).map(({ path, basePath = path, content }) => ({
    path: basePath,
    content,
  }));
  return [...new Map([...removed, ...baseFiles].map((file) => [file.path, file])).values()];
}

function collectMonotonicPairs(sources, ratchets) {
  const {
    files,
    baseFiles,
    repositoryFiles,
    baseRepositoryFiles,
    helperFiles,
    baseHelperFiles,
    changes,
  } = sources;
  const run = (fn) => [fn(files), baseFiles ? fn(baseFiles) : null];
  const runOnGrowth = (fn) => [...run(fn), "auto"];
  const ifFindings = (rule) => (f) =>
    evaluateWorkflowIfComplexity(f, ratchets.maxIfOperators).filter((item) => item.rule === rule);
  const longConditions = evaluateWorkflowIfComplexity(files, ratchets.warnIfOperators)
    .filter(({ rule, actual }) => rule === "max-if-operators" && actual <= ratchets.maxIfOperators)
    .map((item) => ({
      ...item,
      severity: "warning",
      message: item.message.replace("(max ", "(hard to read above "),
    }));
  const scannedPaths = new Set(files.map((file) => file.path));
  const isScanned = (finding) => scannedPaths.has(finding.file);
  const fixturePaths = new Set(sources.fixtureFiles.map((file) => file.path));
  const isScannedForLiterals = (finding) => isScanned(finding) || fixturePaths.has(finding.file);
  const unwiredTests = evaluateUnwiredTests(repositoryFiles, ratchets).filter(isScanned);
  return [
    run((f) => evaluateInlineRunLines(f, ratchets.maxInlineRunLines)),
    run((f) => evaluateInlineScriptLines(f, ratchets.maxInlineScriptLines)),
    run((f) => evaluateDeepParentTraversals(f, ratchets.noDeepParentTraversal)),
    [
      evaluateCantFailTests(files, ratchets.cantFailTests, repositoryFiles),
      baseFiles &&
        evaluateCantFailTests(
          baseFiles,
          ratchets.cantFailTests,
          restoreBaseTree(baseRepositoryFiles, changes),
        ),
    ],
    run((f) => evaluateEnvScripts(f, ratchets.banEnvScripts)),
    [
      evaluateHermeticTestCommits(files, ratchets.hermeticTestCommits, helperFiles),
      baseFiles &&
        evaluateHermeticTestCommits(
          baseFiles,
          ratchets.hermeticTestCommits,
          restoreBaseTree(baseHelperFiles, changes),
        ),
    ],
    runOnGrowth(ifFindings("max-if-operators")),
    [longConditions, null],
    run(ifFindings("ban-if-fromjson")),
    runOnGrowth((f) => evaluateNegatedCompoundIf(f, ratchets.banNegatedCompoundIf)),
    run((f) => evaluateIfFormatPacking(f, ratchets.banIfFormatPacking)),
    run((f) =>
      evaluateWorkflowAndActionInputs(
        f,
        ratchets.maxWorkflowInputs,
        ratchets.maxActionInputs,
        ratchets.maxWorkflowInputsByFile,
      ),
    ),
    run((f) => evaluateWorkflowComments(f, ratchets.zeroWorkflowComments)),
    run((f) => evaluateWorkflowLineCount(f, ratchets.maxWorkflowLines)),
    run((f) =>
      evaluateActionShaPins(f, ratchets.requireShaPins, { strict: ratchets.requireShaPinsStrict }),
    ),
    run((f) => evaluateLegacyGithubJs(f, ratchets.banLegacyGithubJs)),
    [
      evaluateSuppressionGrowth(changes, ratchets.noSuppressionGrowth, {
        repositoryFiles,
        baseRepositoryFiles: restoreBaseTree(baseRepositoryFiles ?? [], changes),
      }).filter(isScannedForLiterals),
      [],
    ],
    ...collectOrgLiteralPairs(sources, ratchets),
    [
      unwiredTests,
      unwiredTests.length > 0 && baseRepositoryFiles
        ? evaluateUnwiredTests(restoreBaseTree(baseRepositoryFiles, changes), ratchets)
        : null,
    ],
    [evaluateEmbeddedPrograms(changes, ratchets.maxEmbeddedProgramLines).filter(isScanned), []],
  ];
}

function buildBaseBudgetByFile(baseFindings) {
  const byFile = new Map();
  for (const item of baseFindings) {
    const prev = byFile.get(item.file) ?? { bytes: 0, lines: 0 };
    if (typeof item.maxBytes === "number") prev.bytes = Math.max(prev.bytes, item.actualBytes);
    if (typeof item.maxLines === "number") prev.lines = Math.max(prev.lines, item.actualLines ?? 0);
    byFile.set(item.file, prev);
  }
  return byFile;
}

function resolveHelperPool(explicitHelpers, repositoryFiles, fallbackFiles) {
  if (explicitHelpers) return explicitHelpers;
  return repositoryFiles && repositoryFiles.length > 0 ? repositoryFiles : fallbackFiles;
}

export function evaluatePolicyRatchets(input) {
  return evaluateNamingFailingFile(evaluateRules, input);
}

function evaluateRules(input) {
  const ratchets = resolvePolicyRatchetSettings(input.ratchets);
  const mode = input.mode === "enforcing" || input.mode === "advisory" ? input.mode : ratchets.mode;
  const mutationReport = evaluateDiffMutationReport({
    mutationReport: input.mutationReport,
    changedFiles: input.changedFiles,
  });
  const buckets = { blockingFindings: [], advisoryFindings: [] };
  const baseFiles = Array.isArray(input.baseFiles) ? input.baseFiles : null;
  const bidiFiles = input.bidiFiles ?? input.files;
  const baseBudgetByFile = baseFiles
    ? buildBaseBudgetByFile(
        evaluateContextBudgets(baseFiles, ratchets.contextBudgetsKb, ratchets.contextBudgets),
      )
    : null;

  classifyDirectFindings({
    bidiFindings: evaluateBidiUnicode(
      bidiFiles,
      ratchets.bidiUnicode,
      input.gitBinaryPaths ?? new Set(),
      ratchets.bidiUnicodeExclude,
    ),
    budgetFindings: evaluateContextBudgets(
      input.files,
      ratchets.contextBudgetsKb,
      ratchets.contextBudgets,
    ),
    baseBudgetByFile,
    mode,
    buckets,
  });

  const repositoryFiles = input.repositoryFiles ?? input.files;
  const baseRepositoryFiles = input.baseRepositoryFiles ?? baseFiles;
  const sources = {
    files: input.files,
    baseFiles,
    fixtureFiles: input.fixtureFiles ?? [],
    baseFixtureFiles: input.baseFixtureFiles ?? [],
    repositoryFiles,
    baseRepositoryFiles,
    helperFiles: resolveHelperPool(input.helperFiles, repositoryFiles, input.files),
    baseHelperFiles: resolveHelperPool(input.baseHelperFiles, baseRepositoryFiles, baseFiles),
    changes: input.changes,
  };
  for (const [items, baseItems, enforcedAs = mode] of collectMonotonicPairs(sources, ratchets)) {
    classifyMonotonicFindings({
      items,
      baseItems,
      mode: mode === "enforcing" ? enforcedAs : mode,
      buckets,
    });
  }
  buckets.advisoryFindings.push(...mutationReport.findings);
  const gdtoolkitTargets = input.trackedPaths
    ? input.trackedPaths.map((filePath) => ({ path: filePath }))
    : [...input.files, ...(input.fixtureFiles ?? [])];
  classifyBySeverity(evaluateBannedGdtoolkitConfigs(gdtoolkitTargets), mode, buckets);
  classifyBySeverity(evaluateModelVersions(input.files, baseFiles), mode, buckets);
  classifyBySeverity(evaluateKnownAccountIds(input.files, baseFiles, ratchets), mode, buckets);

  return {
    ok: buckets.blockingFindings.length === 0,
    mode,
    blockingFindings: buckets.blockingFindings,
    advisoryFindings: buckets.advisoryFindings,
    mutationReport,
  };
}

function findingKey(f) {
  const message = f.message.replace(/\(max \d+\)|> \d+ (?:bytes(?: \(\d+ KB\))?|lines)/gu, "");
  return [f.rule, f.file, f.line ?? "", f.column ?? "", message].join("\0");
}

function takeUnseen(findings, seenKeys) {
  return findings.filter((finding) => {
    const key = findingKey(finding);
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });
}

export function strictestResult(baseResult, headResult) {
  const seenKeys = new Set();
  const blockingFindings = takeUnseen(
    [...baseResult.blockingFindings, ...headResult.blockingFindings],
    seenKeys,
  );
  const advisoryFindings = takeUnseen(
    [...baseResult.advisoryFindings, ...headResult.advisoryFindings],
    seenKeys,
  );
  return { ok: blockingFindings.length === 0, blockingFindings, advisoryFindings };
}

export function strictestMode(modes) {
  return MODE_STRICTNESS[Math.max(...modes.map((m) => MODE_STRICTNESS.indexOf(m)))];
}

export function mergeEvaluations(baseResult, headResult) {
  const merged = strictestResult(baseResult, headResult);
  return {
    ...baseResult,
    ok: merged.ok,
    mode: strictestMode([baseResult.mode, headResult.mode]),
    blockingFindings: merged.blockingFindings,
    advisoryFindings: merged.advisoryFindings,
  };
}
