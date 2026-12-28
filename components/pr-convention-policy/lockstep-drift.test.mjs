import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { renderTemplate } from "./contract-docs.mjs";
import { deriveConsumerRepositories, PR_CONTRACT_DIRECTORY } from "./lockstep-constants.mjs";
import {
  CONSUMER_REPOSITORIES,
  checkCopies,
  checkFleet,
  checkGeneratedTemplate,
  DriftError,
  detectArtifactPin,
  FetchError,
  MODES,
  maskCode,
  parseCompositeRequireScope,
  parseCompositeSections,
  parseCompositeTypes,
  parseMarkdownHeadings,
  parseMode,
  REPORT_DIRECTORY,
  readGateComposite,
  requirePinScanToken,
  resolveConsumerArtifact,
  runPinScan,
} from "./lockstep-drift.mjs";
import {
  BACKTICKED_TEMPLATE,
  GOOD_COMPOSITE_ACTION,
  GOOD_COMPOSITE_RUN,
  GOOD_TEMPLATE,
  goodTexts,
  MODULE_DIRECTORY,
  mutate,
  POLICY,
} from "./lockstep-fixtures.mjs";

test("policy fixture agreement: every good fixture matches policy.json", () => {
  assert.deepEqual(checkCopies(POLICY, goodTexts()), []);
});

test("parsers extract the narrow surfaces", () => {
  assert.deepEqual(
    parseCompositeSections(GOOD_COMPOSITE_RUN, "composite"),
    POLICY.body.requiredSections,
  );
  assert.deepEqual(
    parseCompositeTypes(GOOD_COMPOSITE_ACTION, "composite"),
    POLICY.title.allowedTypes,
  );
  assert.equal(
    parseCompositeRequireScope(GOOD_COMPOSITE_ACTION, "composite"),
    POLICY.title.requireScope,
  );
  assert.deepEqual(parseMarkdownHeadings(GOOD_TEMPLATE), POLICY.body.requiredSections);
});

test("mutated composite section list is reported", () => {
  const errors = mutate("gateRun", 'section_report("Fix")', 'section_report("Patch")');
  assert.equal(errors.filter((e) => e.startsWith("gate composite:")).length, 1, errors.join("; "));
  assert.match(errors[0], /Patch/);

  const legacyRelatedErrors = mutate(
    "gateRun",
    'section_report("Verification")',
    'section_report("Verification")\n  section_report("Related")',
  );
  assert.ok(
    legacyRelatedErrors.some(
      (e) =>
        e.startsWith("gate composite:") &&
        /section list \[Summary, Fix, Verification, Related\] != policy \[Summary, Fix, Verification\]/.test(
          e,
        ),
    ),
    legacyRelatedErrors.join("; "),
  );
});

test("dynamic PR-template SSOT composite sections parse fallback defaults and fail closed on drift", () => {
  const dynamicRun = `#!/usr/bin/env bash
resolve_required_sections() {
  if [[ -n "$extracted" ]]; then
    printf '%s\\n' "$extracted"
  else
    printf '%s\\n' Summary Fix Verification
  fi
}
analyze_body() {
  awk '
BEGIN {
  raw_req_count = split(ENVIRON["REQUIRED_SECTIONS"], raw_req, "\\n")
  if (req_count == 0) {
    req_sections[1] = "Summary"
    req_sections[2] = "Fix"
    req_sections[3] = "Verification"
    req_count = 3
  }
}
END {
  for (i = 1; i <= req_count; i++) {
    section_report(req_sections[i])
  }
}
'
}
`;
  assert.deepEqual(parseCompositeSections(dynamicRun, "composite"), POLICY.body.requiredSections);
  assert.throws(
    () =>
      parseCompositeSections(
        dynamicRun.replace('req_sections[2] = "Fix"', 'req_sections[2] = "Patch"'),
        "composite",
      ),
    /differs from analyze_body\(\) fallback/,
  );
  assert.throws(
    () =>
      parseCompositeSections(
        dynamicRun.replace(
          "printf '%s\\n' Summary Fix Verification",
          "printf '%s\\n' Summary Patch Verification",
        ),
        "composite",
      ),
    /differs from analyze_body\(\) fallback/,
  );
  assert.throws(
    () =>
      parseCompositeSections(
        dynamicRun.replace("section_report(req_sections[i])", ""),
        "composite",
      ),
    /dynamic `req_sections` loop/,
  );
});

test("a composite type list that drops security is reported", () => {
  const errors = mutate("gateAction", ",security", "").filter((e) =>
    e.includes("gate composite (title types"),
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing security/);
});

test("a composite type list that adds a type policy does not allow is reported", () => {
  const errors = mutate("gateAction", ",style", ",wip,style").filter((e) =>
    e.includes("gate composite (title types"),
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /unexpected wip/);
});

test("a composite that flips require-scope away from policy is reported", () => {
  const errors = mutate("gateAction", "default: 'false'", "default: 'true'").filter((e) =>
    e.includes("require-scope"),
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /require-scope is true, policy says false/);
});

test("require-scope accepts either YAML spelling and refuses a non-boolean", () => {
  const parseDefault = (value) =>
    parseCompositeRequireScope(
      GOOD_COMPOSITE_ACTION.replace("default: 'false'", `default: ${value}`),
      "composite",
    );
  for (const spelling of ["true", "'true'"]) {
    assert.equal(parseDefault(spelling), true);
  }
  for (const spelling of ["false", "'false'"]) {
    assert.equal(parseDefault(spelling), false);
  }
  for (const other of ["maybe", "1", "0", "''"]) {
    assert.throws(() => parseDefault(other), DriftError);
  }
  assert.throws(
    () => parseCompositeRequireScope("name: Check Contract\ninputs:\n  types:\n", "composite"),
    DriftError,
  );
});

test("template missing a policy heading is reported", () => {
  const errors = mutate("orgTemplate", "## Verification\n", "");
  assert.equal(errors.filter((e) => e.startsWith("org PR template:")).length, 1);
});

function templateMarkerErrors(orgTemplate) {
  return checkCopies(POLICY, { ...goodTexts(), orgTemplate }).filter((e) =>
    e.startsWith("org PR template (no-issue markers)"),
  );
}

test("a template naming one accepted no-issue marker is not drift; naming none is", () => {
  assert.deepEqual(
    templateMarkerErrors(GOOD_TEMPLATE.replace("No related issue:", "No linked issue:")),
    [],
  );
  assert.equal(
    templateMarkerErrors(
      GOOD_TEMPLATE.replace("No related issue: <reason>", "Say why there is none."),
    ).length,
    1,
  );
});

test("a template whose only markers sit in code spans or code blocks is drift", () => {
  assert.equal(templateMarkerErrors(BACKTICKED_TEMPLATE).length, 1);
  assert.match(templateMarkerErrors(BACKTICKED_TEMPLATE)[0], /outside an inline code span/);

  const outside = GOOD_TEMPLATE.replace("No related issue: <reason>", "").replace(
    "## Summary",
    "PLACEHOLDER\n\n## Summary",
  );
  const fenced = outside.replace("PLACEHOLDER", "```\nNo related issue: <reason>\n```");
  assert.equal(templateMarkerErrors(fenced).length, 1);

  const indented = outside.replace("PLACEHOLDER", "    No related issue: <reason>");
  assert.equal(templateMarkerErrors(indented).length, 1);

  assert.deepEqual(templateMarkerErrors(outside.replace("PLACEHOLDER", "No related issue: x")), []);
});

test("the masker follows the composite's code-span rules", () => {
  assert.equal(maskCode("a `b` c"), "a  c");
  assert.equal(maskCode("a ` b c"), "a ` b c");
  assert.equal(maskCode("a ``b ` c`` d"), "a  d");
  assert.equal(maskCode("\t```\nkept\n```"), "\nkept\n");
  assert.match(maskCode("<!--\nNo related issue: <reason>\n-->"), /No related issue/);
  assert.match(maskCode("<!--\n```\n-->\nNo related issue: x\n"), /No related issue/);
  assert.doesNotMatch(maskCode("<!--\n`No related issue: x`\n-->"), /No related issue/);
  assert.doesNotMatch(maskCode("a `<!--` b\n```\nNo related issue: x\n"), /No related issue/);
  assert.match(maskCode("```\n<!--\n```\nNo related issue: x\n"), /No related issue/);
  assert.doesNotMatch(
    maskCode("<!--\ntext `-->` more\n```\nNo related issue: x\n"),
    /No related issue/,
  );
  assert.match(
    maskCode("<!--\n`example` --> <!--\n```\nNo related issue: x\n"),
    /No related issue/,
  );
});

test("composite keyword/marker regressions are caught functionally, not by mention", () => {
  const noResolve = goodTexts();
  noResolve.gateRun = noResolve.gateRun
    .replace("|resolve|resolves|resolved", "")
    .concat("# resolve is still mentioned right here\n");
  assert.equal(
    checkCopies(POLICY, noResolve).filter((e) => e.includes("gate composite (enforcement")).length,
    1,
  );
  const noMarker = goodTexts();
  noMarker.gateRun = noMarker.gateRun.replace("(linked|related)", "(linked)");
  assert.equal(
    checkCopies(POLICY, noMarker).filter((e) => e.includes('marker "No related issue"')).length,
    1,
  );
});

test("a composite that stops lowercasing the line is drift, not a pass", () => {
  const errors = mutate("gateRun", "lower = tolower(line)", "lower = line").filter((e) =>
    e.includes("gate composite"),
  );
  assert.equal(errors.length, 2, errors.join("; "));
  assert.match(errors[0], /no longer lowercases the line/);
  assert.match(errors[1], /^gate composite \(behavior\): .*"Closes #12" should be closing/);
});

const COMPOSITE_DIRECTORY = ".github/actions/pr-require-checks/check-contract";
const COMPOSITE_STEP = `      - uses: melodic-software/ci-workflows/${COMPOSITE_DIRECTORY}@1234567890abcdef1234567890abcdef12345678 # v0.34.0`;

test("a consumer pinned to the check-contract composite is detected at its pin", () => {
  assert.deepEqual(detectArtifactPin(`jobs:\n  ci-status:\n${COMPOSITE_STEP}\n`), {
    kind: "composite",
    sha: "1234567890abcdef1234567890abcdef12345678",
  });
});

test("a consumer on the composite at main is detected at main, read from ci-workflows", () => {
  const step = `      - uses: melodic-software/ci-workflows/${COMPOSITE_DIRECTORY}@main`;
  assert.deepEqual(detectArtifactPin(`jobs:\n  ci-status:\n${step}\n`), {
    kind: "composite",
    sha: "main",
  });
});

test("a self-repository `$/` reference to the composite resolves to main", () => {
  assert.deepEqual(detectArtifactPin(`        uses: $/${COMPOSITE_DIRECTORY}\n`), {
    kind: "composite",
    sha: "main",
    local: true,
  });
});

test("a consumer on report-ci-status is detected at its pin", () => {
  const step = `      - uses: melodic-software/ci-workflows/${REPORT_DIRECTORY}@ebd0e3bed99ae1365fcb4ef47ce97cfa745fcf2f # v0.76.0`;
  assert.deepEqual(detectArtifactPin(`jobs:\n  ci-status:\n${step}\n`), {
    kind: "composite",
    sha: "ebd0e3bed99ae1365fcb4ef47ce97cfa745fcf2f",
  });
});

test("a self-repository `$/` reference to report-ci-status resolves to main", () => {
  assert.deepEqual(detectArtifactPin(`        uses: $/${REPORT_DIRECTORY}\n`), {
    kind: "composite",
    sha: "main",
    local: true,
  });
  assert.equal(detectArtifactPin(`      # - uses: $/${REPORT_DIRECTORY}\n`), null);
});

test("resolveConsumerArtifact skips workflows without a pin and returns none when no workflow has one", async () => {
  for (const workflowName of [
    "intake-triage.yml",
    "explore.yml",
    "implement-work-item.yml",
    "pr-review.yml",
    "tidy-code.yml",
  ]) {
    assert.equal(
      detectArtifactPin(
        `jobs:\n  run:\n    uses: melodic-software/ci-workflows/.github/workflows/${workflowName}@main\n`,
      ),
      null,
      workflowName,
    );
  }
  const pinnedSha = "1234567890abcdef1234567890abcdef12345678";
  assert.deepEqual(
    await resolveConsumerArtifact(
      "provisioning",
      async (url) => {
        if (url.includes("ci.yml")) {
          return "jobs:\n  lint:\n    runs-on: ubuntu-24.04\n";
        }
        return `jobs:\n  status:\n    steps:\n      - uses: melodic-software/ci-workflows/${COMPOSITE_DIRECTORY}@${pinnedSha}\n`;
      },
      async () => ["ci.yml", "status.yml"],
    ),
    { kind: "composite", sha: pinnedSha },
  );
  assert.deepEqual(
    await resolveConsumerArtifact(
      "provisioning",
      async () => "jobs:\n  lint:\n    runs-on: ubuntu-24.04\n",
      async () => ["ci.yml"],
    ),
    { kind: "none" },
  );
});

test("a local composite reference resolves to main, and a bare path does not", () => {
  assert.deepEqual(
    detectArtifactPin(`      - name: Contract\n        uses: ./${COMPOSITE_DIRECTORY}\n`),
    { kind: "composite", sha: "main", local: true },
  );
  assert.equal(
    detectArtifactPin(
      `          paths: ${COMPOSITE_DIRECTORY} .github/actions/ci-status\n` +
        `      - run: bash ${COMPOSITE_DIRECTORY}/run.test.sh\n`,
    ),
    null,
  );
});

test("a consumer calling check-pr-contract in pr-check-contract.yml is detected at main or pinned SHA", async () => {
  assert.deepEqual(
    detectArtifactPin(
      `      - name: Check pull-request contract\n        uses: melodic-software/ci-workflows/${PR_CONTRACT_DIRECTORY}@main\n`,
    ),
    { kind: "composite", sha: "main" },
  );
  assert.deepEqual(detectArtifactPin(`      - uses: $/${PR_CONTRACT_DIRECTORY}\n`), {
    kind: "composite",
    sha: "main",
    local: true,
  });
  const { found, reads } = await resolveWorkflows({
    "pr-require-checks.yml": "jobs:\n  test:\n    runs-on: ubuntu-24.04\n",
    "pr-check-contract.yml": `jobs:\n  pr-check-contract:\n    steps:\n      - uses: melodic-software/ci-workflows/${PR_CONTRACT_DIRECTORY}@main\n`,
    "release.yml": "jobs:\n  release:\n    runs-on: ubuntu-24.04\n",
  });
  assert.deepEqual(found, { kind: "composite", sha: "main" });
  assert.deepEqual(reads, ["pr-require-checks.yml", "pr-check-contract.yml"]);
});

test("a workflow without the composite detects nothing", () => {
  assert.equal(detectArtifactPin("jobs:\n  build:\n    runs-on: ubuntu-24.04\n"), null);
});

test("a commented-out call site is not a call site", () => {
  assert.equal(detectArtifactPin(`      # ${COMPOSITE_STEP.trim()}\n`), null);
  assert.equal(detectArtifactPin(`      # - uses: ./${COMPOSITE_DIRECTORY}\n`), null);
  assert.equal(detectArtifactPin(`      # - uses: $/${COMPOSITE_DIRECTORY}\n`), null);
});

async function resolveWorkflows(files) {
  const reads = [];
  const found = await resolveConsumerArtifact(
    "ci-workflows",
    async (url) => {
      const name = url.match(/\.github\/workflows\/([^?]+)/)[1];
      reads.push(name);
      return files[name];
    },
    async () => Object.keys(files),
  );
  return { found, reads };
}

test("a composite called from pr-require-checks.yml is found on the first read", async () => {
  const { found, reads } = await resolveWorkflows({
    "build.yml": "jobs:\n  build:\n    runs-on: ubuntu-24.04\n",
    "pr-require-checks.yml": `jobs:\n  ci-status:\n        uses: ./${COMPOSITE_DIRECTORY}\n`,
    "lint.yml": "jobs:\n  lint:\n    runs-on: ubuntu-24.04\n",
  });
  assert.deepEqual(found, { kind: "composite", sha: "main", local: true });
  assert.deepEqual(reads, ["pr-require-checks.yml"]);
});

test("pr-require-checks.yml is read before ci.yml when both exist mid-rename", async () => {
  const { found, reads } = await resolveWorkflows({
    "ci.yml": `jobs:\n  ci-status:\n        uses: ./${COMPOSITE_DIRECTORY}\n`,
    "pr-require-checks.yml": `jobs:\n  ci-status:\n        uses: ./${COMPOSITE_DIRECTORY}\n`,
  });
  assert.deepEqual(found, { kind: "composite", sha: "main", local: true });
  assert.deepEqual(reads, ["pr-require-checks.yml"]);
});

function gateReader(directory, files = ["run.sh", "action.yml"]) {
  return async (url) => {
    const file = files.find((name) => url.includes(`/${directory}/${name}?`));
    return file === undefined ? null : `${file} at ${directory}`;
  };
}

test("the gate composite is read from the check-contract path", async () => {
  assert.deepEqual(await readGateComposite(gateReader(COMPOSITE_DIRECTORY)), {
    gateRun: `run.sh at ${COMPOSITE_DIRECTORY}`,
    gateAction: `action.yml at ${COMPOSITE_DIRECTORY}`,
  });
});

test("a gate composite missing from ci-workflows main is a fetch error", async () => {
  await assert.rejects(
    readGateComposite(gateReader(".github/actions/elsewhere")),
    /fetch-error: .*check-contract\/run\.sh/,
  );
  await assert.rejects(
    readGateComposite(gateReader(COMPOSITE_DIRECTORY, ["run.sh"])),
    /fetch-error: .*check-contract\/action\.yml/,
  );
});

const compositeAt = (sha, runSh = GOOD_COMPOSITE_RUN, actionYml = GOOD_COMPOSITE_ACTION) => ({
  kind: "composite",
  sha,
  runSh,
  actionYml,
});

function fleetResolutions(overrides = {}) {
  return new Map([
    ...CONSUMER_REPOSITORIES.map((repo) => [repo, compositeAt("a".repeat(40))]),
    ["ci-workflows", compositeAt("main")],
    ...Object.entries(overrides),
  ]);
}

test("a fleet on several composite pins passes", () => {
  const errors = checkFleet(
    POLICY,
    fleetResolutions({
      "claude-code-account-rotation": compositeAt("4".repeat(40)),
      "github-iac": compositeAt("5".repeat(40)),
    }),
  );
  assert.deepEqual(errors, []);
});

test("a repository without the composite fails the fleet, whichever repository it is", () => {
  for (const repo of ["dotfiles", "claude-code-account-rotation", "songwriting"]) {
    const errors = checkFleet(POLICY, fleetResolutions({ [repo]: { kind: "none" } }));
    assert.equal(errors.length, 1, `${repo} produces exactly one finding`);
    assert.match(errors[0], new RegExp(`caller ${repo}: no check-contract composite step`));
  }
});

test("types drift at one composite consumer fails the fleet", () => {
  const drifted = compositeAt(
    "6".repeat(40),
    GOOD_COMPOSITE_RUN,
    GOOD_COMPOSITE_ACTION.replace(",security", ""),
  );
  const errors = checkFleet(POLICY, fleetResolutions({ provisioning: drifted }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /caller provisioning pin 6666666: allowed title types missing security/);
});

test("require-scope drift at one composite consumer fails the fleet", () => {
  const drifted = compositeAt(
    "a1".repeat(20),
    GOOD_COMPOSITE_RUN,
    GOOD_COMPOSITE_ACTION.replace("default: 'false'", "default: 'true'"),
  );
  const errors = checkFleet(POLICY, fleetResolutions({ dotfiles: drifted }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /caller dotfiles pin a1a1a1a: require-scope is true, policy says false/);
});

test("sections drift at one composite consumer fails the fleet", () => {
  const drifted = compositeAt(
    "7".repeat(40),
    GOOD_COMPOSITE_RUN.replace('section_report("Verification")', 'section_report("Evidence")'),
  );
  const errors = checkFleet(POLICY, fleetResolutions({ provisioning: drifted }));
  assert.equal(errors.length, 2, errors.join("; "));
  assert.match(errors[0], /caller provisioning pin 7777777: section list/);
  assert.match(errors[1], /caller provisioning pin 7777777 \(behavior\):/);
});

test("a repository whose fetch already failed is not double-reported", () => {
  const errors = checkFleet(POLICY, fleetResolutions({ standards: { kind: "unresolved" } }));
  assert.deepEqual(errors, []);
});

test("consumer roster derives dynamically from distribution/sync-manifest.yml", async () => {
  assert.ok(CONSUMER_REPOSITORIES.includes("standards"));
  for (const repo of [
    "agent-prompts",
    "automation-console",
    "azure-iac",
    "ci-workflows",
    "claude-code-account-rotation",
    "control-hub",
    "gh-preflight",
    "github-iac",
    "knowledge-corpus",
    "mcp-servers",
    "pr-pipeline-sandbox",
    "provisioning",
    "songwriting",
  ]) {
    assert.ok(CONSUMER_REPOSITORIES.includes(repo), `${repo} is in the roster`);
  }
  assert.deepEqual(
    CONSUMER_REPOSITORIES,
    [...CONSUMER_REPOSITORIES].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );

  const dir = await mkdtemp(path.join(tmpdir(), "lockstep-manifest-"));
  try {
    const manifestPath = path.join(dir, "sync-manifest.yml");
    await writeFile(
      manifestPath,
      [
        "version: 2",
        "targets:",
        "  melodic-software/alpha:",
        "    managed: [pr-check-contract-caller]",
        "  melodic-software/beta:",
        "    locally-owned:",
        "      pr-check-contract-caller:",
        "        reason: Hosts composite itself.",
        "  melodic-software/gamma:",
        "    managed: [editorconfig]",
        "  melodic-software/omega:",
        "    managed: [pr-check-contract-hosted-caller]",
        "  other-org/delta:",
        "    managed: [pr-check-contract-caller]",
      ].join("\n"),
    );
    assert.deepEqual(deriveConsumerRepositories(manifestPath), [
      "alpha",
      "beta",
      "omega",
      "standards",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the CLI takes exactly one known mode", () => {
  assert.deepEqual(MODES, ["copies", "pins"]);
  assert.equal(parseMode(["copies"]), "copies");
  assert.equal(parseMode(["pins"]), "pins");
  for (const argv of [[], ["all"], ["copies", "pins"], ["--mode=copies"]]) {
    assert.throws(
      () => parseMode(argv),
      /usage: lockstep-drift\.mjs <copies\|pins>/,
      argv.join(" "),
    );
  }
});

test("the pin scan needs a token and fails without one", async () => {
  for (const env of [{}, { LOCKSTEP_GITHUB_TOKEN: "", GITHUB_TOKEN: "" }]) {
    assert.throws(() => requirePinScanToken(env), FetchError);
    await assert.rejects(runPinScan(env), FetchError);
  }
  requirePinScanToken({ LOCKSTEP_GITHUB_TOKEN: "app-token" });
  requirePinScanToken({ GITHUB_TOKEN: "workflow-token" });
});

test("the CLI fails a missing mode and a tokenless pin scan", () => {
  const script = path.join(MODULE_DIRECTORY, "lockstep-drift.mjs");
  const run = (args) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
  const noMode = run([]);
  assert.equal(noMode.status, 1);
  assert.match(noMode.stderr, /usage: lockstep-drift\.mjs <copies\|pins>/);
  const pins = run(["pins"]);
  assert.equal(pins.status, 1);
  assert.match(pins.stderr, /needs LOCKSTEP_GITHUB_TOKEN or GITHUB_TOKEN/);
});

const COMMITTED_TEMPLATE = await readFile(
  path.join(MODULE_DIRECTORY, "PULL_REQUEST_TEMPLATE.md"),
  "utf8",
);

test("the org template must equal the branch render or a committed generated template", () => {
  assert.deepEqual(checkGeneratedTemplate(POLICY, COMMITTED_TEMPLATE, []), []);
  const edited = COMMITTED_TEMPLATE.replace("## Fix", "## Fix\n\nHand-added line.");
  assert.equal(checkGeneratedTemplate(POLICY, edited, []).length, 1);
  assert.equal(checkGeneratedTemplate(POLICY, edited, [COMMITTED_TEMPLATE]).length, 1);
  assert.equal(
    checkGeneratedTemplate(POLICY, `${COMMITTED_TEMPLATE}\n`, [COMMITTED_TEMPLATE]).length,
    1,
  );
});

test("a template change passes before its merge and while its sync is pending", () => {
  const changed = {
    ...POLICY,
    body: { ...POLICY.body, sectionGuidance: { ...POLICY.body.sectionGuidance, Fix: "Reworded." } },
  };
  assert.deepEqual(checkGeneratedTemplate(changed, COMMITTED_TEMPLATE, [COMMITTED_TEMPLATE]), []);
  assert.deepEqual(
    checkGeneratedTemplate(changed, COMMITTED_TEMPLATE, [
      renderTemplate(changed),
      COMMITTED_TEMPLATE,
    ]),
    [],
  );
  assert.equal(checkGeneratedTemplate(changed, COMMITTED_TEMPLATE, []).length, 1);
});
