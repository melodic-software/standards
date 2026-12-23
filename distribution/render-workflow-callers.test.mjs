import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  CALLER_SPECS,
  CANARY_CI_WORKFLOWS_REF,
  DEFAULT_CI_WORKFLOWS_REF,
  diffCallers,
  ROOT,
  renderAllCallers,
} from "./render-workflow-callers.mjs";

const FLEET_RUNNER = `\${{ vars.PRIVATE_CI_RUNNER || 'melodic-ubuntu-24.04-x64' }}`;
const FLEET_CONTROL_RUNNER = `\${{ vars.PRIVATE_CI_CONTROL_RUNNER || 'melodic-ubuntu-24.04-x64' }}`;
const FLEET_REVIEW_RUNNER = `\${{ vars.PRIVATE_CI_REVIEW_RUNNER || 'melodic-review-ubuntu-24.04-x64' }}`;

test("nine parameterized templates cover all twenty-seven caller files", () => {
  const templates = new Set(CALLER_SPECS.map((spec) => spec.template));
  assert.deepEqual(
    [...templates].sort((a, b) => a.localeCompare(b)),
    [
      "codeql-scan",
      "dependabot-automerge",
      "pr-check-contract",
      "pr-review",
      "pr-unblock",
      "red-main-recovery",
      "security-scan",
      "silent-revert-canary",
      "telemetry-schedule",
    ],
  );
  assert.equal(CALLER_SPECS.length, 27);
  assert.equal(DEFAULT_CI_WORKFLOWS_REF, "main");
  assert.equal(CANARY_CI_WORKFLOWS_REF, "main");
});

test("committed caller files match their parameterized templates", async () => {
  assert.deepEqual(await diffCallers(renderAllCallers()), []);
});

test("codeql-scan caller is generic, config-driven, least-privilege, and matches standards local workflow", async () => {
  const codeqlSpecs = CALLER_SPECS.filter((spec) => spec.template === "codeql-scan");
  assert.equal(codeqlSpecs.length, 1);
  const [spec] = codeqlSpecs;

  const outputs = renderAllCallers();
  const rendered = outputs[spec.sourcePath];
  assert.ok(rendered.includes("name: Maintenance Scan CodeQL\n"));
  assert.ok(rendered.includes('    - cron: "17 7 * * *"\n'));
  assert.ok(rendered.includes("permissions: {}\n"));
  assert.ok(rendered.includes(`  group: \${{ github.workflow }}\n`));
  assert.ok(rendered.includes("  cancel-in-progress: false\n"));
  assert.ok(
    rendered.includes(
      "    uses: melodic-software/ci-workflows/.github/workflows/maintenance-scan-codeql.yml@main\n",
    ),
  );
  assert.ok(rendered.includes("      runner: ubuntu-24.04\n"));
  assert.ok(rendered.includes(`      force: \${{ inputs.force || false }}\n`));
  assert.ok(!rendered.includes("languages:"), "codeql-scan caller must omit hardcoded languages");
  assert.doesNotMatch(rendered, /^\s*#/mu, "codeql-scan caller carries zero workflow comments");

  const standardsLocal = await readFile(
    path.join(ROOT, ".github/workflows/maintenance-scan-codeql.yml"),
    "utf8",
  );
  assert.equal(standardsLocal, outputs["components/codeql-scan/maintenance-scan-codeql.yml"]);
});

test("the security-scan caller scans weekly with read-only access on the private runner", () => {
  const rendered =
    renderAllCallers()["components/security-scan/maintenance-scan-secrets-and-code-fleet.yml"];
  assert.match(rendered, /^ {4}- cron: "\d+ \d+ \* \* 0"$/mu);
  assert.match(rendered, /^permissions: \{\}$/mu);
  assert.match(rendered, /^ {4}permissions:\n {6}contents: read\n {4}uses: /mu);
  assert.ok(
    rendered.includes(
      "    uses: melodic-software/ci-workflows/.github/workflows/maintenance-scan-secrets-and-code.yml@main\n",
    ),
  );
  assert.ok(rendered.includes(`      runner: ${FLEET_RUNNER}\n`));
});

test("dependabot-automerge callers guard on dependabot[bot] and route hosted callers to ubuntu-slim", () => {
  const outputs = renderAllCallers();
  const hosted = outputs["components/dependabot-automerge/dependabot-automerge.yml"];
  const fleet = outputs["components/dependabot-automerge/dependabot-automerge-fleet.yml"];
  const guard = "if: github.event.pull_request.user.login == 'dependabot[bot]'";
  assert.ok(
    hosted.includes(guard),
    "hosted dependabot-automerge caller must guard on dependabot[bot]",
  );
  assert.ok(
    fleet.includes(guard),
    "fleet dependabot-automerge caller must guard on dependabot[bot]",
  );
  assert.ok(
    hosted.includes("runner: ubuntu-slim"),
    "hosted dependabot-automerge caller must use ubuntu-slim",
  );
  assert.ok(
    fleet.includes(`runner: ${FLEET_CONTROL_RUNNER}\n`),
    "fleet dependabot-automerge caller must use the control runner variable",
  );
});

test("pr-check-contract callers cover hosted, canary, fleet, and standards local cleanly", async () => {
  const outputs = renderAllCallers();
  const hosted = outputs["components/pr-check-contract/pr-check-contract.yml"];
  const canary = outputs["components/pr-check-contract/pr-check-contract-canary.yml"];
  const fleet = outputs["components/pr-check-contract/pr-check-contract-fleet.yml"];
  const standards = outputs[".github/workflows/pr-check-contract.yml"];

  for (const [label, rendered, ref] of [
    ["hosted", hosted, "main"],
    ["canary", canary, "main"],
    ["fleet", fleet, "main"],
    ["standards", standards, "main"],
  ]) {
    assert.ok(rendered.includes("name: PR Check Contract\n"), label);
    assert.ok(rendered.includes("permissions: {}\n"), label);
    assert.ok(rendered.includes("  cancel-in-progress: false\n"), label);
    assert.ok(rendered.includes("timeout-minutes: 5\n"), label);
    assert.ok(
      rendered.includes(
        `uses: melodic-software/ci-workflows/.github/actions/pr-require-checks/check-pr-contract@${ref}\n`,
      ),
      `${label} must track @${ref}`,
    );
    assert.ok(!rendered.includes("draft:"), `${label} pr-check-contract must omit draft input`);
    assert.ok(
      !rendered.includes("options-json:"),
      `${label} pr-check-contract must omit options-json input`,
    );
    assert.doesNotMatch(rendered, /^\s*#/mu, `${label} pr-check-contract carries zero comments`);
  }

  for (const rendered of [hosted, canary, standards]) {
    assert.ok(rendered.includes("    runs-on: ubuntu-slim\n"));
    assert.ok(rendered.includes("    cache-mode: none\n"));
  }
  assert.ok(fleet.includes(`    runs-on: ${FLEET_CONTROL_RUNNER}\n`));
  assert.ok(!fleet.includes("cache-mode:"), "fleet pr-check-contract must omit cache-mode");

  const standardsLocal = await readFile(
    path.join(ROOT, ".github/workflows/pr-check-contract.yml"),
    "utf8",
  );
  assert.equal(standardsLocal, standards);
  assert.equal(standardsLocal, canary);
});

test("pr-review callers cover hosted, canary, fleet, version-bump, and standards local variants cleanly", async () => {
  const outputs = renderAllCallers();
  const hosted = outputs["components/pr-review/on-pull-request-review.yml"];
  const canary = outputs["components/pr-review/on-pull-request-review-canary.yml"];
  const hostedVersionBump = outputs["components/pr-review/on-pull-request-review-version-bump.yml"];
  const fleet = outputs["components/pr-review/on-pull-request-review-fleet.yml"];
  const fleetVersionBump =
    outputs["components/pr-review/on-pull-request-review-fleet-version-bump.yml"];
  const standards = outputs[".github/workflows/on-pull-request-review.yml"];

  for (const [label, rendered, ref] of [
    ["hosted", hosted, "main"],
    ["canary", canary, "main"],
    ["hosted-version-bump", hostedVersionBump, "main"],
    ["fleet", fleet, "main"],
    ["fleet-version-bump", fleetVersionBump, "main"],
    ["standards", standards, "main"],
  ]) {
    assert.ok(rendered.includes("name: On Pull Request Review\n"), label);
    assert.ok(rendered.includes('        default: ""\n'), label);
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@${ref}\n`,
      ),
      `${label} verify-trigger ref`,
    );
    assert.ok(
      rendered.includes(
        `        uses: melodic-software/ci-workflows/.github/actions/resolve-pr-review-trigger@${ref}\n`,
      ),
      `${label} resolve action ref`,
    );
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@${ref}\n`,
      ),
      `${label} review-pull-request ref`,
    );
    assert.ok(rendered.includes("toJSON(vars.LANES_BROKER_URL || '')"));
    assert.ok(rendered.includes("toJSON(vars.LANES_BROKER_AUDIENCE || '')"));
    assert.ok(rendered.includes("toJSON(needs.verify-trigger.outputs.traceparent || '')"));
    assert.ok(
      rendered.includes(`CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}`),
    );
    assert.ok(rendered.includes(`OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}`));
    assert.ok(!rendered.includes("workflow_run"), `${label} pr-review must never use workflow_run`);
    assert.doesNotMatch(rendered, /^\s*#/mu, `${label} pr-review carries zero workflow comments`);
  }

  for (const [label, rendered] of [
    ["hosted", hosted],
    ["canary", canary],
    ["hosted-version-bump", hostedVersionBump],
    ["standards", standards],
  ]) {
    assert.ok(rendered.includes("      runner: ubuntu-slim\n"), `${label} runner`);
    assert.ok(rendered.includes("    runs-on: ubuntu-slim\n"), `${label} runs-on`);
    assert.ok(rendered.includes("      agent-runner: ubuntu-24.04\n"), `${label} agent-runner`);
    assert.ok(rendered.includes("      control-runner: ubuntu-slim\n"), `${label} control-runner`);
    assert.ok(rendered.includes("    cache-mode: none\n"), `${label} cache-mode`);
  }

  for (const [label, rendered] of [
    ["fleet", fleet],
    ["fleet-version-bump", fleetVersionBump],
  ]) {
    assert.ok(rendered.includes(`      runner: ${FLEET_CONTROL_RUNNER}\n`), `${label} runner`);
    assert.ok(rendered.includes(`    runs-on: ${FLEET_CONTROL_RUNNER}\n`), `${label} runs-on`);
    assert.ok(
      rendered.includes(`      agent-runner: ${FLEET_REVIEW_RUNNER}\n`),
      `${label} agent-runner`,
    );
    assert.ok(
      rendered.includes(`      control-runner: ${FLEET_CONTROL_RUNNER}\n`),
      `${label} control-runner`,
    );
    assert.ok(!rendered.includes("cache-mode:"), `${label} pr-review must omit cache-mode`);
  }

  assert.ok(!hosted.includes("pr-automerge-version-bump"));
  assert.ok(!canary.includes("pr-automerge-version-bump"));
  assert.ok(!fleet.includes("pr-automerge-version-bump"));

  for (const [label, rendered, runner, appSlug, ref] of [
    ["hosted-version-bump", hostedVersionBump, "ubuntu-slim", "melodic-ai", "main"],
    ["fleet-version-bump", fleetVersionBump, FLEET_CONTROL_RUNNER, "melodic-ai", "main"],
    ["standards", standards, "ubuntu-slim", "melodic-standards-sync", "main"],
  ]) {
    assert.ok(rendered.includes("  pr-automerge-version-bump:\n"), `${label} automerge job`);
    assert.ok(
      rendered.includes("    needs: [resolve-review-trigger, review-pull-request]\n"),
      `${label} automerge needs`,
    );
    assert.ok(
      rendered.includes("      && needs.review-pull-request.outputs.pipeline-outcome == 'pass'\n"),
      `${label} automerge outcome guard`,
    );
    assert.ok(
      rendered.includes(`      && github.event.pull_request.user.login == '${appSlug}[bot]'\n`),
      `${label} automerge author guard`,
    );
    assert.ok(
      rendered.includes("      && startsWith(github.event.pull_request.head.ref, 'version-bump/')"),
      `${label} automerge ref guard`,
    );
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/pr-automerge-version-bump.yml@${ref}\n`,
      ),
      `${label} automerge reusable`,
    );
    assert.ok(rendered.includes(`      runner: ${runner}\n`), `${label} automerge runner`);
    assert.ok(
      rendered.includes(
        `      pr-number: \${{ needs.resolve-review-trigger.outputs.pr-number }}\n`,
      ),
      `${label} automerge pr-number`,
    );
    assert.ok(rendered.includes(`      app-slug: ${appSlug}\n`), `${label} automerge app-slug`);
  }

  const standardsLocal = await readFile(
    path.join(ROOT, ".github/workflows/on-pull-request-review.yml"),
    "utf8",
  );
  assert.equal(standardsLocal, standards);
});

test("pr-unblock callers cover hosted, canary, fleet, and standards local variants cleanly", async () => {
  const outputs = renderAllCallers();
  const hosted = outputs["components/pr-unblock/on-pull-request-unblock.yml"];
  const canary = outputs["components/pr-unblock/on-pull-request-unblock-canary.yml"];
  const fleet = outputs["components/pr-unblock/on-pull-request-unblock-fleet.yml"];
  const standards = outputs[".github/workflows/on-pull-request-unblock.yml"];

  for (const [label, rendered, ref] of [
    ["hosted", hosted, "main"],
    ["canary", canary, "main"],
    ["fleet", fleet, "main"],
    ["standards", standards, "main"],
  ]) {
    assert.ok(rendered.includes("name: On Pull Request Unblock\n"), label);
    assert.ok(rendered.includes("    workflows: [On Pull Request Review, PR Require Checks]\n"));
    assert.ok(rendered.includes("    types: [completed]\n"));
    assert.ok(rendered.includes("  workflow_dispatch:\n"));
    assert.ok(rendered.includes("permissions: {}\n"));
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@${ref}\n`,
      ),
      `${label} verify-trigger ref`,
    );
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/unblock-pull-request.yml@${ref}\n`,
      ),
      `${label} unblock ref`,
    );
    assert.ok(
      rendered.includes("      && github.event.workflow_run.pull_requests[0].number != null"),
    );
    assert.ok(rendered.includes("      cancel-in-progress: false\n"));
    assert.ok(rendered.includes("      actions: read\n"));
    assert.ok(rendered.includes("      checks: read\n"));
    assert.ok(rendered.includes("      contents: read\n"));
    assert.ok(rendered.includes("      id-token: write\n"));
    assert.ok(
      rendered.includes(
        `CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
      ),
    );
    assert.ok(!rendered.includes("CLAUDE_API_KEY"), `${label} must not forward metered API keys`);
    assert.doesNotMatch(rendered, /^\s*#/mu, `${label} carries zero workflow comments`);
  }

  for (const rendered of [hosted, canary, fleet, standards]) {
    assert.equal(rendered.match(/^ {4}cache-mode: none$/gmu)?.length, 2);
  }
  for (const rendered of [hosted, canary, standards]) {
    assert.ok(rendered.includes("      agent-runner: ubuntu-24.04\n"));
    assert.ok(rendered.includes("      control-runner: ubuntu-slim\n"));
  }
  assert.ok(fleet.includes(`      runner: ${FLEET_CONTROL_RUNNER}\n`));
  assert.ok(fleet.includes(`      agent-runner: ${FLEET_RUNNER}\n`));
  assert.ok(fleet.includes(`      control-runner: ${FLEET_CONTROL_RUNNER}\n`));

  const standardsLocal = await readFile(
    path.join(ROOT, ".github/workflows/on-pull-request-unblock.yml"),
    "utf8",
  );
  assert.equal(standardsLocal, standards);
  assert.equal(standardsLocal, canary);
});

test("telemetry-schedule, red-main-recovery, and silent-revert-canary callers cover hosted, canary, and fleet variants cleanly", () => {
  const outputs = renderAllCallers();

  for (const [label, rendered, ref, runner, hasCacheMode] of [
    [
      "telemetry-hosted",
      outputs["components/telemetry-schedule/on-telemetry-schedule.yml"],
      "main",
      "ubuntu-slim",
      true,
    ],
    [
      "telemetry-canary",
      outputs["components/telemetry-schedule/on-telemetry-schedule-canary.yml"],
      "main",
      "ubuntu-slim",
      true,
    ],
    [
      "telemetry-fleet",
      outputs["components/telemetry-schedule/on-telemetry-schedule-fleet.yml"],
      "main",
      FLEET_CONTROL_RUNNER,
      false,
    ],
  ]) {
    assert.ok(rendered.includes("name: On Telemetry Schedule\n"), label);
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/analyze-telemetry.yml@${ref}\n`,
      ),
      label,
    );
    assert.ok(rendered.includes(`      runner: ${runner}\n`), label);
    assert.equal(rendered.includes("cache-mode: none"), hasCacheMode, label);
    assert.ok(!rendered.includes("secrets:"), `${label} must be zero-LLM / zero-secret`);
    assert.doesNotMatch(rendered, /^\s*#/mu, `${label} carries zero comments`);
  }

  for (const [label, rendered, ref, verifyRunner, runner] of [
    [
      "red-main-hosted",
      outputs["components/red-main-recovery/on-red-main-recovery.yml"],
      "main",
      "ubuntu-slim",
      "ubuntu-24.04",
    ],
    [
      "red-main-canary",
      outputs["components/red-main-recovery/on-red-main-recovery-canary.yml"],
      "main",
      "ubuntu-slim",
      "ubuntu-24.04",
    ],
    [
      "red-main-fleet",
      outputs["components/red-main-recovery/on-red-main-recovery-fleet.yml"],
      "main",
      FLEET_CONTROL_RUNNER,
      FLEET_RUNNER,
    ],
  ]) {
    assert.ok(rendered.includes("name: On Red Main Recovery\n"), label);
    assert.ok(rendered.includes("    branches: [main]\n"), `${label} branches filter`);
    assert.ok(
      rendered.includes("          && github.event.workflow_run.event == 'push')) }}"),
      `${label} push-only workflow_run guard`,
    );
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/recover-red-main.yml@${ref}\n`,
      ),
      label,
    );
    assert.ok(rendered.includes(`      runner: ${verifyRunner}\n`), label);
    assert.ok(rendered.includes(`      runner: ${runner}\n`), label);
    assert.ok(rendered.includes("      id-token: write\n"), label);
    assert.ok(rendered.includes("      issues: write\n"), label);
    assert.ok(rendered.includes("      pull-requests: write\n"), label);
    assert.equal(rendered.match(/^ {4}cache-mode: none$/gmu)?.length, 2, label);
    assert.ok(!rendered.includes("secrets:"), `${label} must be zero-LLM / zero-secret`);
    assert.doesNotMatch(rendered, /^\s*#/mu, `${label} carries zero comments`);
  }

  for (const [label, rendered, ref, runner, hasCacheMode] of [
    [
      "silent-revert-hosted",
      outputs["components/silent-revert-canary/post-merge-detect-silent-revert.yml"],
      "main",
      "ubuntu-24.04",
      true,
    ],
    [
      "silent-revert-canary",
      outputs["components/silent-revert-canary/post-merge-detect-silent-revert-canary.yml"],
      "main",
      "ubuntu-24.04",
      true,
    ],
    [
      "silent-revert-fleet",
      outputs["components/silent-revert-canary/post-merge-detect-silent-revert-fleet.yml"],
      "main",
      FLEET_RUNNER,
      false,
    ],
  ]) {
    assert.ok(rendered.includes("name: Post Merge Detect Silent Revert\n"), label);
    assert.ok(
      rendered.includes(
        `    uses: melodic-software/ci-workflows/.github/workflows/post-merge-detect-silent-revert.yml@${ref}\n`,
      ),
      label,
    );
    assert.ok(rendered.includes(`      runner: ${runner}\n`), label);
    assert.ok(rendered.includes("      contents: read\n"), label);
    assert.equal(rendered.includes("cache-mode: none"), hasCacheMode, label);
    assert.ok(!rendered.includes("secrets:"), `${label} must be zero-secret`);
    assert.doesNotMatch(rendered, /^\s*#/mu, `${label} carries zero comments`);
  }
});

test("every fleet caller reaches the fleet only through an approved runner expression", async () => {
  const policy = JSON.parse(
    await readFile(path.join(ROOT, "components/runner-policy/policy.json"), "utf8"),
  );
  const approved = new Set(policy.approvedManagedRunnerExpressions);
  let fleetCallers = 0;
  for (const [source, rendered] of Object.entries(renderAllCallers())) {
    const targets = rendered.split("\n").filter((line) => line.includes("-ubuntu-24.04-x64"));
    assert.equal(targets.length > 0, source.includes("-fleet"), source);
    for (const line of targets) {
      const [, target] = /^ +(?:runs-on|(?:[a-z]+-)?runner): (.*)$/u.exec(line);
      assert.ok(approved.has(target), `${source}: ${line}`);
    }
    fleetCallers += targets.length > 0 ? 1 : 0;
  }
  assert.equal(fleetCallers, 9);
});

test("diffCallers reports edited and missing caller files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-callers-"));
  try {
    const outputs = renderAllCallers();
    const [first, second, ...rest] = Object.entries(outputs);
    await mkdir(path.join(root, path.dirname(first[0])), { recursive: true });
    await writeFile(path.join(root, first[0]), `${first[1]}# drift\n`);
    for (const [relative, text] of rest) {
      await mkdir(path.join(root, path.dirname(relative)), { recursive: true });
      await writeFile(path.join(root, relative), text);
    }
    const drift = await diffCallers(outputs, root);
    assert.deepEqual(drift, [
      `${first[0]}: differs from parameterized template`,
      `${second[0]}: missing`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
