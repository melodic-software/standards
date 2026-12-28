import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import { evaluateJobTimeouts } from "./lib/job-timeouts.mjs";
import { evaluateActionShaPins } from "./lib/sha-pins.mjs";
import {
  evaluateEnvScripts,
  evaluateIfFormatPacking,
  evaluateLegacyGithubJs,
  evaluateWorkflowAndActionInputs,
  evaluateWorkflowComments,
  evaluateWorkflowIfComplexity,
  evaluateWorkflowLineCount,
} from "./lib/workflow-scanners.mjs";

const workflowFiles = (name, ...lines) => [
  { path: `.github/workflows/${name}.yml`, content: lines.join("\n") },
];

test("evaluateEnvScripts flags bash scripts smuggled in env: while allowing benign CHECK_RESULTS blocks", () => {
  const smuggled = ".github/workflows/demo.yml";
  const files = [
    {
      path: smuggled,
      content: `name: Demo
jobs:
  run:
    env:
      API_BUDGET_SH: |
        set -euo pipefail
        retry_call() {
          echo hi
        }
      CHECK_RESULTS: |
        lint=success
        test=success
        build=success
    steps:
      - run: echo ok
`,
    },
  ];
  const findings = evaluateEnvScripts(files, "error");
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.rule, "ban-env-scripts");
  assert.equal(findings[0]?.name, "API_BUDGET_SH");
});

test("evaluateWorkflowIfComplexity flags high operator counts and fromJSON inside if:", () => {
  const files = [
    {
      path: ".github/workflows/gate.yml",
      content: `jobs:
  dirty:
    if: >-
      \${{ a == '1' && b == '2' && c == '3' && d == '4' && e == '5' && contains(fromJSON('["x"]'), f) }}
  clean:
    if: needs.gate.outputs.should-run == 'true'
`,
    },
  ];
  const findings = evaluateWorkflowIfComplexity(files, 4);
  assert.deepEqual(
    findings.map((f) => f.rule),
    ["max-if-operators", "ban-if-fromjson"],
  );
});

test("evaluateWorkflowAndActionInputs enforces caps on workflow_call and actions while exempting workflow_dispatch", () => {
  const files = [
    {
      path: ".github/workflows/caller.yml",
      content: `on:
  workflow_dispatch:
    inputs:
      a: { type: string }
      b: { type: string }
      c: { type: string }
      d: { type: string }
      e: { type: string }
      f: { type: string }
      g: { type: string }
      h: { type: string }
  workflow_call:
    inputs:
      i1: { type: string }
      i2: { type: string }
      i3: { type: string }
      i4: { type: string }
      i5: { type: string }
      i6: { type: string }
      i7: { type: string }
      i8: { type: string }
`,
    },
    {
      path: ".github/actions/big/action.yml",
      content: `name: Big
inputs:
  a: { description: a }
  b: { description: b }
  c: { description: c }
  d: { description: d }
  e: { description: e }
  f: { description: f }
  g: { description: g }
  h: { description: h }
runs:
  using: composite
  steps: []
`,
    },
  ];
  const findings = evaluateWorkflowAndActionInputs(files, 7, 7);
  assert.deepEqual(
    findings.map((f) => ({ rule: f.rule, actual: f.actual })),
    [
      { rule: "max-workflow-inputs", actual: 8 },
      { rule: "max-action-inputs", actual: 8 },
    ],
  );
});

test("evaluateWorkflowComments flags inline linter suppressions while allowing concise invariant comments and SHA version tags", () => {
  const files = [
    {
      path: ".github/workflows/clean-and-dirty.yml",
      content: `name: Demo
# Invariant: cancel-in-progress stays false so check-suite IDs never invert.
jobs:
  build:
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: ./.base/.github/actions/foo # zizmor: ignore[self-repository]
      # actionlint: ignore-next-line expression
      - run: echo ok
`,
    },
  ];
  const findings = evaluateWorkflowComments(files, "error");
  assert.deepEqual(
    findings.map((f) => f.line),
    [7, 8],
  );
});

test("evaluateWorkflowLineCount and evaluatePolicyRatchets enforce monotonic workflow guardrails", () => {
  const wf = ".github/workflows/huge.yml";
  const big = Array.from({ length: 12 }, (_, idx) => `k${String(idx)}: v`).join("\n");
  assert.equal(evaluateWorkflowLineCount([{ path: wf, content: big }], 10).length, 1);

  const result = evaluatePolicyRatchets({
    mode: "enforcing",
    baseFiles: [],
    files: [
      {
        path: ".github/workflows/demo.yml",
        content:
          "name: Demo\n# zizmor: ignore[unpinned-uses]\njobs:\n  a:\n    if: a && b && c && d && e && f\n    steps:\n      - run: echo ok\n",
      },
    ],
    ratchets: {
      maxIfOperators: 4,
      zeroWorkflowComments: "error",
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.blockingFindings.some((f) => f.rule === "max-if-operators"));
  assert.ok(result.blockingFindings.some((f) => f.rule === "zero-workflow-comments"));
});

test("evaluateWorkflowIfComplexity handles sequence-item - if: blocks and plain multiline scalars", () => {
  const seqIf = {
    path: ".github/workflows/seq-if.yml",
    content: `name: Seq
jobs:
  build:
    steps:
      - if: >-
          github.ref == 'refs/heads/main'
        run: echo a && echo b && echo c && fromJSON('[]')
`,
  };
  assert.deepEqual(evaluateWorkflowIfComplexity([seqIf], 1), []);

  const multilinePlain = {
    path: ".github/workflows/plain-if.yml",
    content: `name: Plain
jobs:
  build:
    if: github.ref == 'refs/heads/main'
      && github.event_name == 'push'
      && contains(fromJSON('["a"]'), 'a')
    steps:
      - run: echo ok
`,
  };
  const findings = evaluateWorkflowIfComplexity([multilinePlain], 1);
  assert.deepEqual(
    findings.map((f) => f.rule),
    ["max-if-operators", "ban-if-fromjson"],
  );
});

test("ban-if-fromjson flags all fromJSON calls including legacy labeled/unlabeled predicates", () => {
  const legacyPredicate =
    "!(github.event.pull_request.head.repo.full_name == github.repository && (contains(fromJSON('[\"labeled\",\"unlabeled\"]'), github.event.action) || (github.event.action == 'edited' && !github.event.changes.base)))";
  const files = workflowFiles(
    "pr-require-checks",
    "jobs:",
    "  run-checks:",
    `    if: \${{ ${legacyPredicate} }}`,
    "    runs-on: ubuntu-24.04",
    "  custom:",
    `    if: \${{ contains(fromJSON('["foo"]'), github.ref_name) }}`,
    "    runs-on: ubuntu-24.04",
  );
  const findings = evaluateWorkflowIfComplexity(files, 4);
  const fromJsonFindings = findings.filter((f) => f.rule === "ban-if-fromjson");
  assert.deepEqual(
    fromJsonFindings.map((f) => f.line),
    [3, 6],
  );
});

test("evaluateWorkflowIfComplexity enforces default maxIfOperators=6 on if: directives only and omits gate-job remedy", () => {
  const files = workflowFiles(
    "if-threshold",
    "name: If Threshold",
    "jobs:",
    "  at-limit:",
    `    if: \${{ a && b && c && d && e && f && g }}`,
    "    runs-on: ubuntu-slim",
    "  over-limit:",
    `    if: \${{ a && b && c && d && e && f && g && h }}`,
    "    runs-on: ubuntu-slim",
  );
  const findings = evaluateWorkflowIfComplexity(files);
  assert.deepEqual(
    findings.map((f) => ({ rule: f.rule, line: f.line, actual: f.actual, limit: f.limit })),
    [{ rule: "max-if-operators", line: 7, actual: 7, limit: 6 }],
  );
  assert.doesNotMatch(findings[0].message, /gate job/iu);
});

test("evaluateWorkflowIfComplexity skips max-if-operators on key-value expressions while keeping ban-if-fromjson outside strategy.matrix", () => {
  const files = workflowFiles(
    "wide",
    "name: Wide Expressions",
    `run-name: Run \${{ a || b || c || d || e || f || g || h }}`,
    "concurrency:",
    "  group: >-",
    "    on-review-${{",
    "      (a || b || c || d || e || f || g) && format('skip-{0}', github.run_id) || github.run_id",
    "    }}",
    "  cancel-in-progress: false",
    "jobs:",
    "  build:",
    `    runs-on: \${{ vars.A || vars.B || vars.C || vars.D || vars.E || vars.F || vars.G || 'ubuntu-slim' }}`,
    "    outputs:",
    `      label: \${{ a || b || c || d || e || f || g || 'none' }}`,
    "    strategy:",
    "      matrix:",
    `        target: \${{ fromJSON(needs.plan.outputs.targets) }}`,
    `    env: { MSG: \${{ a && b && c && d && e && f && g && h }} }`,
    "    steps:",
    "      - uses: $/.github/actions/demo",
    "        with:",
    `          items: \${{ fromJSON(steps.prev.outputs.items) }}`,
  );
  const findings = evaluateWorkflowIfComplexity(files, 6);
  assert.deepEqual(
    findings.map((f) => ({ rule: f.rule, name: f.name })),
    [{ rule: "ban-if-fromjson", name: "items" }],
  );
  assert.doesNotMatch(findings[0].message, /gate job/iu);
});

test("evaluateWorkflowComments catches inline linter suppressions inside run/script blocks and YAML comments while allowing ordinary comments, shellcheck source, heredoc bodies, and bash length expansions", () => {
  const secretAllow = `git${"leaks"}:allow`;
  const files = workflowFiles(
    "block-comments",
    "name: Block Comments",
    `# false-positive: full-line YAML prose before ${secretAllow}`,
    "jobs:",
    "  build:",
    "    steps:",
    `      - uses: actions/checkout@v4 # false-positive: trailing YAML prose before ${secretAllow}`,
    "      - run: |",
    "          # zizmor: ignore[template-injection]",
    "          # shellcheck disable=SC2086",
    `          # false-positive: prose before ${secretAllow}`,
    `          TOKEN=placeholder # ${secretAllow}`,
    "          # shellcheck source=lib.sh",
    "          # ordinary invariant comment",
    "          arr=(a b)",
    `          echo "\${#arr[@]}"`,
    "          cat <<'EOF'",
    "          # zizmor: ignore[inside-heredoc]",
    "          # shellcheck disable=SC2086",
    `          ${secretAllow} inside heredoc`,
    "          EOF",
  );
  const findings = evaluateWorkflowComments(files, "error");
  assert.deepEqual(
    findings.map((f) => f.line),
    [2, 6, 8, 9, 10, 11, 19],
  );
});

test("evaluateJobTimeouts flags regular jobs without timeout-minutes while exempting reusable workflow calls", () => {
  const files = workflowFiles(
    "timeouts",
    "name: Timeouts",
    "jobs:",
    "  reusable:",
    "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1",
    "  missing:",
    "    runs-on: ubuntu-slim",
    "    steps:",
    "      - run: echo hi",
    "  present:",
    "    runs-on: ubuntu-slim",
    "    timeout-minutes: 5",
    "    steps:",
    "      - run: echo ok",
  );
  const findings = evaluateJobTimeouts(files, "error");
  assert.deepEqual(
    findings.map((f) => ({ rule: f.rule, name: f.name, line: f.line })),
    [{ rule: "require-job-timeout", name: "missing", line: 5 }],
  );

  const fourSpaceFiles = workflowFiles(
    "four-space",
    "name: Four Space",
    "jobs:",
    "    four-missing:",
    "        runs-on: ubuntu-slim",
    "        steps:",
    "            - run: echo hi",
    "    six-present:",
    "          runs-on: ubuntu-slim",
    "          timeout-minutes: 5",
    "          steps:",
    "              - run: echo ok",
  );
  assert.deepEqual(
    evaluateJobTimeouts(fourSpaceFiles, "error").map((f) => ({ name: f.name, line: f.line })),
    [{ name: "four-missing", line: 3 }],
  );
});

test("evaluateActionShaPins allows platform major tags by default, requires SHAs for third-party, and enforces strict mode when enabled", () => {
  const files = workflowFiles(
    "pins",
    "name: Pins",
    "jobs:",
    "  reusable:",
    "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1",
    "  build:",
    "    runs-on: ubuntu-slim",
    "    timeout-minutes: 5",
    "    steps:",
    "      - uses: actions/checkout@v7",
    "      - uses: github/codeql-action/init@v3",
    "      - uses: anthropics/claude-code-action@v1",
    "      - uses: dependabot/fetch-metadata@v3.1.0",
    "      - uses: microsoft/setup-msbuild@v2",
    "      - uses: Azure/login@v2",
    "      - uses: azure/cli@v2",
    "      - uses: openai/codex-action@v1",
    "      - uses: google-github-actions/auth@v2",
    "      - uses: google/osv-scanner-action@v2",
    "      - uses: google-untrusted/action@v1",
    "      - uses: actions/checkout@main",
    "      - uses: astral-sh/setup-uv@v5",
    "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
    "      - uses: melodic-software/ci-workflows/.github/actions/setup-pinned-node@main",
    "      - uses: melodic-software/ci-workflows/.github/actions/setup-pinned-node@stable",
    "      - uses: melodic-software/standards/.github/actions/sync@main",
    "      - uses: $/.github/actions/local-helper",
    "      - uses: ./.github/actions/local-rel",
  );
  const defaultFindings = evaluateActionShaPins(files, "error");
  assert.deepEqual(
    defaultFindings.map((f) => ({ rule: f.rule, name: f.name, line: f.line })),
    [
      { rule: "require-sha-pins", name: "google-untrusted/action@v1", line: 19 },
      { rule: "require-sha-pins", name: "actions/checkout@main", line: 20 },
      { rule: "require-sha-pins", name: "astral-sh/setup-uv@v5", line: 21 },
      {
        rule: "require-sha-pins",
        name: "melodic-software/ci-workflows/.github/actions/setup-pinned-node@stable",
        line: 24,
      },
    ],
  );

  const strictFindings = evaluateActionShaPins(files, "error", { strict: true });
  assert.equal(strictFindings.length, 15);
  assert.ok(strictFindings.some((f) => f.name === "actions/checkout@v7"));
  assert.ok(
    strictFindings.some((f) => f.name === "melodic-software/standards/.github/actions/sync@main"),
  );
  assert.ok(
    !strictFindings.some(
      (f) => f.name === "melodic-software/ci-workflows/.github/actions/setup-pinned-node@main",
    ),
  );

  const ratchetResult = evaluatePolicyRatchets({
    mode: "enforcing",
    files,
    ratchets: { requireShaPins: "error", requireShaPinsStrict: true },
  });
  assert.equal(ratchetResult.ok, false);
  assert.equal(
    ratchetResult.blockingFindings.filter((f) => f.rule === "require-sha-pins").length,
    15,
  );
});

test("evaluateLegacyGithubJs blocks new legacy JS files under .github/ monotonically while honoring ratchets.mode enforcing", () => {
  const existing = { path: ".github/scripts/old.mjs", content: "export {};\n" };
  const added = { path: ".github/scripts/new.cjs", content: "module.exports = {};\n" };
  const tsFile = { path: ".github/scripts/clean.ts", content: "export const x = 1;\n" };

  assert.deepEqual(
    evaluateLegacyGithubJs([existing, tsFile], "error").map((f) => f.file),
    [".github/scripts/old.mjs"],
  );

  const autoResult = evaluatePolicyRatchets({
    files: [existing, added, tsFile],
    baseFiles: [existing],
    ratchets: { mode: "auto", banLegacyGithubJs: "error" },
  });
  assert.equal(autoResult.ok, false);
  assert.deepEqual(
    autoResult.blockingFindings.map((f) => f.file),
    [".github/scripts/new.cjs"],
  );

  const configEnforcing = evaluatePolicyRatchets({
    mode: "auto",
    files: [existing],
    ratchets: { mode: "enforcing", banLegacyGithubJs: "error" },
  });
  assert.equal(configEnforcing.mode, "enforcing");
  assert.equal(configEnforcing.ok, false);
});

test("zero-workflow-comments skips standards sync-managed caller workflows while still flagging unapproved suppressions in arbitrary workflows", () => {
  const managedLinks = {
    path: ".github/workflows/maintenance-check-links-online.yml",
    content: [
      "name: Maintenance Check Links Online",
      "# SYNC-MANAGED FILE: DO NOT EDIT IN THE CONSUMING REPOSITORY.",
      "permissions:",
      "  contents: read # zizmor: ignore[managed-note]",
    ].join("\n"),
  };
  const spoofed = {
    path: ".github/workflows/custom.yml",
    content: [
      "name: Custom",
      "# SYNC-MANAGED FILE: DO NOT EDIT IN THE CONSUMING REPOSITORY.",
      "# zizmor: ignore[unpinned-uses]",
      "jobs: {}",
    ].join("\n"),
  };
  assert.deepEqual(evaluateWorkflowComments([managedLinks], "error"), []);
  const findings = evaluateWorkflowComments([spoofed], "error");
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.rule, "zero-workflow-comments");
  assert.equal(findings[0]?.line, 3);
});

test("evaluateActionShaPins and evaluateWorkflowComments handle consecutive and sequence-item block scalars", () => {
  const files = workflowFiles(
    "seq-bypass",
    "name: Block Scalar Bypass",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-24.04",
    "    timeout-minutes: 5",
    "    steps:",
    "      - if: >-",
    "          github.ref == 'refs/heads/main'",
    "        uses: evil/action@v1",
    "        # zizmor: ignore[unpinned-uses]",
    "      -   if: |-",
    "            github.event_name == 'push'",
    "          uses: another-evil/action@main",
    "      - if: >-",
    "          github.ref == 'refs/heads/main'",
    "        name: |-",
    "          # zizmor: ignore[inside-name-block]",
  );

  const pinFindings = evaluateActionShaPins(files, "error");
  assert.deepEqual(
    pinFindings.map((f) => ({ name: f.name, line: f.line })),
    [
      { name: "evil/action@v1", line: 9 },
      { name: "another-evil/action@main", line: 13 },
    ],
  );

  const commentFindings = evaluateWorkflowComments(files, "error");
  assert.deepEqual(
    commentFindings.map((f) => f.line),
    [10],
  );
});

test("evaluateActionShaPins flags unpinned external workflows, mutable docker:// tags, and missing @ref", () => {
  const files = workflowFiles(
    "pin-gaps",
    "name: Pin Gaps",
    "jobs:",
    "  first-party-reusable:",
    "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1",
    "  external-reusable-unpinned:",
    "    uses: evil-org/repo/.github/workflows/pwn.yml@main",
    "  external-reusable-pinned:",
    "    uses: third-party/repo/.github/workflows/ok.yml@0123456789abcdef0123456789abcdef01234567",
    "  build:",
    "    runs-on: ubuntu-24.04",
    "    timeout-minutes: 5",
    "    steps:",
    "      - uses: docker://alpine:latest",
    "      - uses: docker://ghcr.io/evil/image:v1",
    "      - uses: docker://alpine@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "      - uses: evil/no-ref-action",
  );

  const findings = evaluateActionShaPins(files, "error");
  assert.deepEqual(
    findings.map((f) => ({ name: f.name, line: f.line })),
    [
      { name: "evil-org/repo/.github/workflows/pwn.yml@main", line: 6 },
      { name: "docker://alpine:latest", line: 13 },
      { name: "docker://ghcr.io/evil/image:v1", line: 14 },
      { name: "evil/no-ref-action", line: 16 },
    ],
  );
});

test("evaluateActionShaPins admits @v1 for shared ci-workflows workflows only, in strict mode too", () => {
  const files = workflowFiles(
    "canary-tag",
    "name: Canary Tag",
    "jobs:",
    "  canary:",
    "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1",
    "  main:",
    "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@main",
    "  other-tag:",
    "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v2",
    "  other-repository:",
    "    uses: melodic-software/standards/.github/workflows/run-checks.yml@v1",
    "  build:",
    "    runs-on: ubuntu-slim",
    "    timeout-minutes: 5",
    "    steps:",
    "      - uses: melodic-software/ci-workflows/.github/actions/setup-pinned-node@v1",
  );
  for (const strict of [false, true]) {
    assert.deepEqual(
      evaluateActionShaPins(files, "error", { strict }).map(({ name }) => name),
      [
        "melodic-software/ci-workflows/.github/workflows/run-checks.yml@main",
        "melodic-software/ci-workflows/.github/workflows/run-checks.yml@v2",
        "melodic-software/standards/.github/workflows/run-checks.yml@v1",
        "melodic-software/ci-workflows/.github/actions/setup-pinned-node@v1",
      ],
      `strict: ${strict}`,
    );
  }
});

test("evaluateIfFormatPacking flags multi-placeholder format() in if: while allowing single-placeholder and non-if keys", () => {
  const files = workflowFiles(
    "packing",
    "name: Format Packing",
    "jobs:",
    "  bad-job:",
    `    if: \${{ format('{0}:{1}', a == '1', b == '2') == 'true:true' }}`,
    "    steps:",
    "      - name: Nested packing",
    "        if: >-",
    `          \${{ always() && contains(format('{0}:{1}:{2}', x, y, z), 'true') }}`,
    "        run: echo bad",
    "      - name: Allowed single placeholder",
    `        if: \${{ contains(',pull_request,merge_group,', format(',{0},', github.event_name)) && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) }}`,
    "        run: echo ok",
    "      - name: Allowed escaped braces and repeated placeholder",
    `        if: \${{ format('{{0}}:{0}:{0}', x) == '{0}:a:a' }}`,
    "        run: echo ok",
    "      - name: Allowed non-if options-json",
    "        uses: $/.github/actions/demo",
    "        with:",
    `          options-json: \${{ format('{{"a":{0},"b":{1}}}', toJSON(x), toJSON(y)) }}`,
  );

  assert.deepEqual(evaluateIfFormatPacking(files, "off"), []);

  const defaultFindings = evaluateIfFormatPacking(files);
  assert.equal(defaultFindings.length, 2);
  assert.ok(defaultFindings.every((f) => f.severity === "error"));

  const errFindings = evaluateIfFormatPacking(files, "error");
  assert.deepEqual(
    errFindings.map((f) => ({
      rule: f.rule,
      severity: f.severity,
      line: f.line,
      actual: f.actual,
    })),
    [
      { rule: "ban-if-format-packing", severity: "error", line: 4, actual: 2 },
      { rule: "ban-if-format-packing", severity: "error", line: 7, actual: 3 },
    ],
  );

  const warnFindings = evaluateIfFormatPacking(files, "warn");
  assert.equal(warnFindings.length, 2);
  assert.ok(warnFindings.every((f) => f.severity === "warning"));
});

test("evaluateIfFormatPacking decodes quoted YAML if: scalars, strips trailing comments, and skips non-if block scalars", () => {
  const files = workflowFiles(
    "quoted",
    "name: Quoted And Heredocs",
    "jobs:",
    "  checks:",
    "    steps:",
    "      - name: Single-quoted YAML if",
    `        if: '\${{ format(''{0}:{1}'', true, false) == ''true:false'' }}'`,
    "        run: echo bad-single",
    "      - name: Double-quoted YAML if",
    `        if: "\${{ format('{0}:{1}', a, b) == 'x:y' }}"`,
    "        run: echo bad-double",
    "      - name: Inline comment mentioning format packing",
    `        if: \${{ a == '1' }} # previously format('{0}:{1}', a, b)`,
    "        run: echo ok-comment",
    "      - name: Embedded if line inside run block scalar",
    "        run: |",
    "          cat <<'YAML'",
    `          if: format('{0}:{1}', true, false)`,
    "          YAML",
  );

  const findings = evaluateIfFormatPacking(files, "error");
  assert.deepEqual(
    findings.map((f) => ({ rule: f.rule, line: f.line, actual: f.actual })),
    [
      { rule: "ban-if-format-packing", line: 6, actual: 2 },
      { rule: "ban-if-format-packing", line: 9, actual: 2 },
    ],
  );
});
