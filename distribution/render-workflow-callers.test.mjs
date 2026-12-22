import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CALLER_SPECS, diffCallers, ROOT, renderAllCallers } from "./render-workflow-callers.mjs";

test("five parameterized templates cover all eleven caller files", () => {
  const templates = new Set(CALLER_SPECS.map((spec) => spec.template));
  assert.deepEqual(
    [...templates].sort((a, b) => a.localeCompare(b)),
    ["codeql-scan", "dependabot-automerge", "pr-check-contract", "pr-review", "pr-unblock"],
  );
  assert.equal(CALLER_SPECS.length, 11);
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
    fleet.includes("runner: melodic-ubuntu-24.04-x64"),
    "fleet dependabot-automerge caller must keep managed fleet runner",
  );
});

test("pr-check-contract callers are config-driven, comment-free, and match standards local workflow", async () => {
  const outputs = renderAllCallers();
  const hosted = outputs["components/pr-check-contract/pr-check-contract.yml"];
  const fleet = outputs["components/pr-check-contract/pr-check-contract-fleet.yml"];

  for (const [label, rendered] of [
    ["hosted", hosted],
    ["fleet", fleet],
  ]) {
    assert.ok(rendered.includes("name: PR Check Contract\n"));
    assert.ok(rendered.includes("permissions: {}\n"));
    assert.ok(rendered.includes("  cancel-in-progress: false\n"));
    assert.ok(rendered.includes("timeout-minutes: 5\n"));
    assert.ok(
      rendered.includes(
        "uses: melodic-software/ci-workflows/.github/actions/pr-require-checks/check-pr-contract@main\n",
      ),
    );
    assert.ok(!rendered.includes("draft:"), `${label} pr-check-contract must omit draft input`);
    assert.ok(
      !rendered.includes("options-json:"),
      `${label} pr-check-contract must omit options-json input`,
    );
    assert.doesNotMatch(rendered, /^\s*#/mu, `${label} pr-check-contract carries zero comments`);
  }

  assert.ok(hosted.includes("    runs-on: ubuntu-slim\n"));
  assert.ok(hosted.includes("    cache-mode: none\n"));
  assert.ok(fleet.includes("    runs-on: melodic-ubuntu-24.04-x64\n"));
  assert.ok(!fleet.includes("cache-mode:"), "fleet pr-check-contract must omit cache-mode");

  const standardsLocal = await readFile(
    path.join(ROOT, ".github/workflows/pr-check-contract.yml"),
    "utf8",
  );
  assert.equal(standardsLocal, hosted);
});

test("pr-review callers cover hosted, fleet, and version-bump automerge variants cleanly", async () => {
  const outputs = renderAllCallers();
  const hosted = outputs["components/pr-review/on-pull-request-review.yml"];
  const hostedVersionBump = outputs["components/pr-review/on-pull-request-review-version-bump.yml"];
  const fleet = outputs["components/pr-review/on-pull-request-review-fleet.yml"];
  const fleetVersionBump =
    outputs["components/pr-review/on-pull-request-review-fleet-version-bump.yml"];
  const standards = outputs[".github/workflows/on-pull-request-review.yml"];

  for (const [label, rendered] of [
    ["hosted", hosted],
    ["hosted-version-bump", hostedVersionBump],
    ["fleet", fleet],
    ["fleet-version-bump", fleetVersionBump],
    ["standards", standards],
  ]) {
    assert.ok(rendered.includes("name: On Pull Request Review\n"));
    assert.ok(
      rendered.includes("    types: [opened, ready_for_review, reopened]\n"),
      `${label} pr-review must gate pull_request triggers to readiness/open/reopen`,
    );
    assert.ok(
      !rendered.includes("synchronize"),
      `${label} pr-review must not re-run LLM review on every synchronize push`,
    );
    assert.ok(
      !rendered.includes("unlabeled"),
      `${label} pr-review must not trigger on unlabeled churn`,
    );
    assert.ok(rendered.includes('        default: ""\n'));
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
    assert.ok(rendered.includes("      runner: melodic-ubuntu-24.04-x64\n"), `${label} runner`);
    assert.ok(rendered.includes("    runs-on: melodic-ubuntu-24.04-x64\n"), `${label} runs-on`);
    assert.ok(
      rendered.includes("      agent-runner: melodic-review-ubuntu-24.04-x64\n"),
      `${label} agent-runner`,
    );
    assert.ok(rendered.includes("      control-runner: ubuntu-slim\n"), `${label} control-runner`);
    assert.ok(!rendered.includes("cache-mode:"), `${label} pr-review must omit cache-mode`);
  }

  assert.ok(!hosted.includes("pr-automerge-version-bump"));
  assert.ok(!fleet.includes("pr-automerge-version-bump"));

  for (const [label, rendered, runner, appSlug] of [
    ["hosted-version-bump", hostedVersionBump, "ubuntu-slim", "melodic-ai"],
    ["fleet-version-bump", fleetVersionBump, "melodic-ubuntu-24.04-x64", "melodic-ai"],
    ["standards", standards, "ubuntu-slim", "melodic-standards-sync"],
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
        "    uses: melodic-software/ci-workflows/.github/workflows/pr-automerge-version-bump.yml@main\n",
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

test("pr-unblock caller is hosted-only, comment-free, least-privilege, guards non-PR workflow_run events, and matches standards local workflow", async () => {
  const outputs = renderAllCallers();
  const rendered = outputs["components/pr-unblock/on-pull-request-unblock.yml"];
  assert.ok(rendered.includes("name: On Pull Request Unblock\n"));
  assert.ok(rendered.includes("    workflows: [On Pull Request Review, PR Require Checks]\n"));
  assert.ok(rendered.includes("    types: [completed]\n"));
  assert.ok(rendered.includes("  workflow_dispatch:\n"));
  assert.ok(rendered.includes("permissions: {}\n"));
  assert.ok(
    rendered.includes(
      "    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main\n",
    ),
  );
  assert.ok(
    rendered.includes(
      "    uses: melodic-software/ci-workflows/.github/workflows/unblock-pull-request.yml@main\n",
    ),
  );
  assert.ok(
    rendered.includes("      && github.event.workflow_run.pull_requests[0].number != null"),
  );
  assert.ok(rendered.includes("      cancel-in-progress: false\n"));
  assert.ok(rendered.includes("    cache-mode: none\n"));
  assert.ok(rendered.includes("      agent-runner: ubuntu-24.04\n"));
  assert.ok(rendered.includes("      control-runner: ubuntu-slim\n"));
  assert.ok(rendered.includes("      actions: read\n"));
  assert.ok(rendered.includes("      checks: read\n"));
  assert.ok(rendered.includes("      contents: read\n"));
  assert.ok(rendered.includes("      id-token: write\n"));
  assert.ok(
    rendered.includes(
      `CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
    ),
  );
  assert.ok(!rendered.includes("CLAUDE_API_KEY"), "pr-unblock must not forward metered API keys");
  assert.doesNotMatch(rendered, /^\s*#/mu, "pr-unblock carries zero workflow comments");

  const standardsLocal = await readFile(
    path.join(ROOT, ".github/workflows/on-pull-request-unblock.yml"),
    "utf8",
  );
  assert.equal(standardsLocal, rendered);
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
