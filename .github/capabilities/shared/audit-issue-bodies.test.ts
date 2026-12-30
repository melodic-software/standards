import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  type IssueBodyContract,
  loadIssueBodyContract,
  parseBodySections,
  type RequirementStage,
  validateIssueBody,
} from "#components/issue-body-contract/issue-body.mts";

import {
  FLEET_AUDIT_ISSUE_MARKER,
  renderFleetAuditIssueBody,
} from "../fleet-audit/report-format.ts";
import {
  describeFailure,
  MARKER,
  PRIVATE_MARKER,
  type RepositoryVisibility,
  renderIssueBody,
} from "../scheduled-workflows/report-format.ts";

const COMMITTED_CONTRACT = loadIssueBodyContract();
const SAMPLE_RUN_URL = "https://github.com/melodic-software/standards/actions/runs/42";
const SAMPLE_ROW = describeFailure(
  {
    repository: "standards",
    file: "maintenance-audit.yml",
    event: "schedule",
    triggers: { schedule: [{ cron: "17 7 * * *" }] },
    registration: undefined,
  },
  "[`failure`](https://github.com/melodic-software/standards/actions/runs/41) 2026-12-30",
  {
    created_at: "2026-12-28T07:17:00Z",
    status: "completed",
    conclusion: "success",
    html_url: "https://github.com/melodic-software/standards/actions/runs/40",
  },
);

const SAMPLE_FINDINGS = [
  "error[unpinned-uses]: action is not pinned to a hash (.github/workflows/ci.yml:14)",
  "## Severity",
  "## Fix",
  "_No response_",
].join("\n");

interface AuditVariant {
  readonly name: string;
  readonly marker: string;
  readonly render: (contract?: IssueBodyContract) => string;
  readonly expectedFacts: readonly RegExp[];
}

const AUDIT_VARIANTS: readonly AuditVariant[] = [
  {
    name: "scheduled-workflows (public)",
    marker: MARKER,
    render: (contract) =>
      renderIssueBody({
        visibility: "public",
        rows: [SAMPLE_ROW],
        runUrl: SAMPLE_RUN_URL,
        ...(contract === undefined ? {} : { contract }),
      }),
    expectedFacts: [
      /scheduled workflows with no successful scheduled run in two cycles/u,
      /maintenance-audit\.yml/u,
      /Open the newest run of each workflow listed under Actual behavior/u,
      /Correct what made each listed workflow or Dependabot job fail or run out of time/u,
      /Disabling the workflow, removing its schedule, ignoring the failed step, or only raising `timeout-minutes` is not a fix/u,
      /closes this issue once every listed workflow and Dependabot job has recovered/u,
    ],
  },
  {
    name: "scheduled-workflows (private)",
    marker: PRIVATE_MARKER,
    render: (contract) =>
      renderIssueBody({
        visibility: "private",
        rows: [SAMPLE_ROW],
        runUrl: SAMPLE_RUN_URL,
        ...(contract === undefined ? {} : { contract }),
      }),
    expectedFacts: [
      /newest scheduled run failed, or whose newest 2 scheduled runs were cancelled/u,
      /maintenance-audit\.yml/u,
      /Open the newest run of each workflow listed under Actual behavior/u,
      /Correct what made each listed workflow or Dependabot job fail or run out of time/u,
      /Disabling the workflow, removing its schedule, ignoring the failed step, or only raising `timeout-minutes` is not a fix/u,
      /closes this issue once every listed workflow and Dependabot job has recovered/u,
    ],
  },
  {
    name: "fleet-audit (public)",
    marker: FLEET_AUDIT_ISSUE_MARKER,
    render: (contract) =>
      renderFleetAuditIssueBody({
        visibility: "public",
        repository: "melodic-software/example-repo",
        failedChecks: ["Audit with zizmor", "Check Dependabot policy"],
        runUrl: SAMPLE_RUN_URL,
        ...(contract === undefined ? {} : { contract }),
      }),
    expectedFacts: [
      /Audit with zizmor and Check Dependabot policy/u,
      /melodic-software\/example-repo/u,
      /expand the group `Audit example-repo`/u,
      /Every finding of the checks named under Actual behavior in `melodic-software\/example-repo` is resolved on the default branch/u,
      /Not a fix: a `# zizmor: ignore` comment/u,
      /close this issue once it passes \(the audit does not close it\)/u,
    ],
  },
  {
    name: "fleet-audit (private)",
    marker: FLEET_AUDIT_ISSUE_MARKER,
    render: (contract) =>
      renderFleetAuditIssueBody({
        visibility: "private",
        repository: "secret-app",
        failedChecks: ["Audit with zizmor", "Check action pins"],
        findings: SAMPLE_FINDINGS,
        runUrl: SAMPLE_RUN_URL,
        ...(contract === undefined ? {} : { contract }),
      }),
    expectedFacts: [
      /found findings in: Audit with zizmor, Check action pins/u,
      /unpinned-uses/u,
      /BATCH_REPOSITORIES='\{"repository":"secret-app"\}'|BATCH_REPOSITORIES='\[\{"repository":"secret-app"\}\]'/u,
      /Every finding listed under Actual behavior is resolved on the default branch/u,
      /Not a fix: a `# zizmor: ignore` comment/u,
      /closes this issue once the default branch passes/u,
    ],
  },
];

const LEGACY_HEADINGS = new Set(["severity", "severity justification", "fix"]);

test("all four audit issue texts satisfy the live bug contract, keep line-1 markers, omit legacy headings, and keep all key facts", () => {
  const bugType = COMMITTED_CONTRACT.types.bug;
  assert.ok(bugType !== undefined);
  const requiredHeadings = bugType.sections
    .map((key) => COMMITTED_CONTRACT.sections[key])
    .filter(
      (section): section is NonNullable<typeof section> =>
        section !== undefined &&
        (section.requiredFrom === "filing" || section.requiredFrom === "ready"),
    )
    .map((section) => section.heading);

  for (const variant of AUDIT_VARIANTS) {
    const body = variant.render();
    assert.equal(body.split("\n")[0], variant.marker, `${variant.name} line-1 marker`);
    assert.ok(body.endsWith("\n") && !body.endsWith("\n\n"), `${variant.name} trailing newline`);
    assert.deepEqual(
      validateIssueBody(body, { type: "bug", contract: COMMITTED_CONTRACT }),
      [],
      variant.name,
    );

    const parsed = parseBodySections(body, COMMITTED_CONTRACT.headingLevels);
    const headings = parsed.map((section) => section.heading);
    for (const requiredHeading of requiredHeadings) {
      const section = parsed.find((item) => item.heading === requiredHeading);
      assert.ok(
        section !== undefined && section.content.length > 0,
        `${variant.name}: ${requiredHeading}`,
      );
    }
    for (const heading of headings) {
      assert.ok(
        !LEGACY_HEADINGS.has(heading.toLowerCase()),
        `${variant.name} emitted legacy heading "${heading}"`,
      );
    }
    for (const fact of variant.expectedFacts) {
      assert.match(body, fact, `${variant.name} missing fact ${String(fact)}`);
    }
  }
});

function findRepoRoot(startDir: string): string {
  let current = startDir;
  while (true) {
    if (existsSync(path.join(current, "components", "issue-body-contract", "contract.json"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate repository root from ${startDir}`);
    }
    current = parent;
  }
}

test("components/zizmor/file-issues.mjs delegates public fleet-audit rendering to renderFleetAuditIssueBody", () => {
  const scriptPath = path.join(
    findRepoRoot(import.meta.dirname),
    "components",
    "zizmor",
    "file-issues.mjs",
  );
  const source = readFileSync(scriptPath, "utf8");
  assert.match(source, /renderFleetAuditIssueBody/u);
  assert.match(source, /\.\.\/\.\.\/\.github\/capabilities\/fleet-audit\/report-format\.ts/u);
});

test("contract evolution: adding a required section rejects all four rendered texts", () => {
  for (const stage of ["filing", "ready"] as const satisfies readonly RequirementStage[]) {
    const mutated = structuredClone(COMMITTED_CONTRACT) as {
      schemaVersion: number;
      headingLevels: number[];
      sections: Record<string, IssueBodyContract["sections"][string]>;
      types: Record<
        string,
        { name: string; about: string; template: string; nativeType: string; sections: string[] }
      >;
    };
    mutated.sections["verification-log"] = {
      heading: "Verification log",
      requiredFrom: stage,
      description: "Evidence collected before filing or triage.",
    };
    mutated.types.bug?.sections.push("verification-log");

    for (const variant of AUDIT_VARIANTS) {
      const body = variant.render();
      const errors = validateIssueBody(body, { type: "bug", contract: mutated });
      assert.ok(
        errors.some((error) => error.includes('Missing required section "Verification log"')),
        `${variant.name} (${stage}): ${errors.join("; ")}`,
      );
    }
  }
});

test("contract evolution: removing an optional used section rejects all four rendered texts", () => {
  for (const removedKey of ["constraints", "steps-to-reproduce"] as const) {
    const mutated = structuredClone(COMMITTED_CONTRACT) as {
      schemaVersion: number;
      headingLevels: number[];
      sections: Record<string, IssueBodyContract["sections"][string]>;
      types: Record<
        string,
        { name: string; about: string; template: string; nativeType: string; sections: string[] }
      >;
    };
    const bugType = mutated.types.bug;
    assert.ok(bugType !== undefined);
    bugType.sections = bugType.sections.filter((key) => key !== removedKey);
    const removedHeading = COMMITTED_CONTRACT.sections[removedKey]?.heading ?? "";

    for (const variant of AUDIT_VARIANTS) {
      const body = variant.render();
      const errors = validateIssueBody(body, { type: "bug", contract: mutated });
      assert.ok(
        errors.some((error) => error.includes(`Unknown heading "${removedHeading}"`)),
        `${variant.name} (removed ${removedKey}): ${errors.join("; ")}`,
      );
    }
  }
});

test("contract evolution: renaming headings propagates dynamically to all four renderers without code changes", () => {
  const renamed = structuredClone(COMMITTED_CONTRACT) as {
    schemaVersion: number;
    headingLevels: number[];
    sections: Record<
      string,
      { heading: string; requiredFrom: RequirementStage; description: string; folded?: boolean }
    >;
    types: IssueBodyContract["types"];
  };
  const goalDef = renamed.sections.goal;
  const actualDef = renamed.sections["actual-behavior"];
  assert.ok(goalDef !== undefined && actualDef !== undefined);
  goalDef.heading = "Objective";
  actualDef.heading = "Observed failure";
  renamed.headingLevels = [3, 4];

  for (const variant of AUDIT_VARIANTS) {
    const body = variant.render(renamed);
    assert.ok(body.includes("### Objective\n\n"), variant.name);
    assert.ok(body.includes("### Observed failure\n\n"), variant.name);
    assert.ok(!body.includes("## Goal\n"), variant.name);
    assert.ok(!body.includes("under Actual behavior"), variant.name);
    assert.deepEqual(validateIssueBody(body, { type: "bug", contract: renamed }), [], variant.name);
  }
});

function createPrng(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int(min: number, max: number): number {
      return min + Math.floor(next() * (max - min + 1));
    },
    pick<T>(items: readonly T[]): T {
      const item = items[Math.floor(next() * items.length)];
      if (item === undefined) {
        throw new Error("Cannot pick from empty array");
      }
      return item;
    },
    subset<T>(items: readonly T[], minCount = 1): T[] {
      const picked = items.filter(() => next() < 0.65);
      return picked.length >= minCount ? picked : [this.pick(items)];
    },
  };
}

test("property: all four audit renderers stay contract-compliant across randomized inputs and untrusted findings", () => {
  const rng = createPrng(0x2225cafe);
  const repos = ["standards", "ci-workflows", "secret-app", "plugin-hub", "ops-tools"] as const;
  const workflows = ["daily.yml", "release-check.yml", "audit_v2.yml", "sync.yml"] as const;
  const checks = ["Audit with zizmor", "Check action pins", "Check Dependabot policy"] as const;
  const untrustedLines = [
    "## Severity",
    "### Severity justification",
    "## Fix",
    "### Goal",
    "_No response_",
    "~~~sh",
    "'''text",
    "inline `code` with ## heading",
    "error[artipacked]: persist-credentials not disabled",
  ] as const;
  const expectedBugOrder = (COMMITTED_CONTRACT.types.bug?.sections ?? [])
    .filter((key) =>
      [
        "goal",
        "acceptance-criteria",
        "constraints",
        "expected-behavior",
        "actual-behavior",
        "steps-to-reproduce",
      ].includes(key),
    )
    .map((key) => COMMITTED_CONTRACT.sections[key]?.heading);

  const scheduledVisibilities: readonly RepositoryVisibility[] = ["public", "private"];
  for (let iteration = 0; iteration < 50; iteration += 1) {
    const repo = rng.pick(repos);
    const workflow = rng.pick(workflows);
    const runId = String(rng.int(100, 999999));
    const runUrl = `https://github.com/melodic-software/${repo}/actions/runs/${runId}`;
    const failedChecks = rng.subset(checks, 1);
    const rowCount = rng.int(1, 3);
    const rows = Array.from({ length: rowCount }, (_, idx) =>
      describeFailure(
        {
          repository: repo,
          file: workflow,
          event: "schedule",
          triggers: { schedule: [{ cron: `${String(idx * 10)} 6 * * *` }] },
          registration: undefined,
        },
        `[\`failure\`](${runUrl}) 2026-12-30`,
        undefined,
      ),
    );
    const findingsCount = rng.int(1, 5);
    const findings = Array.from({ length: findingsCount }, () => rng.pick(untrustedLines)).join(
      "\n",
    );

    const renderedCases: readonly {
      readonly name: string;
      readonly marker: string;
      readonly body: string;
    }[] = [
      ...scheduledVisibilities.map((visibility) => ({
        name: `scheduled-${visibility}`,
        marker: visibility === "public" ? MARKER : PRIVATE_MARKER,
        body: renderIssueBody({ visibility, rows, runUrl }),
      })),
      {
        name: "fleet-public",
        marker: FLEET_AUDIT_ISSUE_MARKER,
        body: renderFleetAuditIssueBody({
          visibility: "public",
          repository: `melodic-software/${repo}`,
          failedChecks,
          runUrl,
        }),
      },
      {
        name: "fleet-private",
        marker: FLEET_AUDIT_ISSUE_MARKER,
        body: renderFleetAuditIssueBody({
          visibility: "private",
          repository: repo,
          failedChecks,
          findings,
          runUrl,
        }),
      },
    ];

    for (const item of renderedCases) {
      assert.equal(item.body.split("\n")[0], item.marker, `${item.name} #${String(iteration)}`);
      assert.deepEqual(
        validateIssueBody(item.body, { type: "bug", contract: COMMITTED_CONTRACT }),
        [],
        `${item.name} #${String(iteration)}`,
      );
      assert.deepEqual(
        parseBodySections(item.body, COMMITTED_CONTRACT.headingLevels).map((s) => s.heading),
        expectedBugOrder,
        `${item.name} order #${String(iteration)}`,
      );
    }
  }
});
