import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CALLER_SPECS, diffCallers, ROOT, renderAllCallers } from "./render-workflow-callers.mjs";

test("three parameterized templates cover all twelve caller files", () => {
  const templates = new Set(CALLER_SPECS.map((spec) => spec.template));
  assert.deepEqual(
    [...templates].sort((a, b) => a.localeCompare(b)),
    ["codeql-scan", "dependabot-automerge", "managed-files-guard"],
  );
  assert.equal(CALLER_SPECS.length, 12);
});

test("committed caller files match their parameterized templates", async () => {
  assert.deepEqual(await diffCallers(renderAllCallers()), []);
});

test("codeql-scan callers stagger nightly schedules, lock least privilege, and match standards local workflow", async () => {
  const codeqlSpecs = CALLER_SPECS.filter((spec) => spec.template === "codeql-scan");
  assert.equal(codeqlSpecs.length, 8);
  const crons = new Set(codeqlSpecs.map((spec) => spec.cron));
  assert.equal(crons.size, 8, "each codeql-scan caller must hold a unique staggered cron slot");

  const outputs = renderAllCallers();
  for (const spec of codeqlSpecs) {
    const rendered = outputs[spec.sourcePath];
    assert.ok(rendered.includes("name: Maintenance Scan CodeQL\n"));
    assert.ok(rendered.includes(`- cron: "${spec.cron}"\n`));
    assert.ok(rendered.includes("permissions: {}\n"));
    assert.ok(rendered.includes(`  group: \${{ github.workflow }}\n`));
    assert.ok(rendered.includes("  cancel-in-progress: false\n"));
    assert.ok(
      rendered.includes(
        "    uses: melodic-software/ci-workflows/.github/workflows/maintenance-scan-codeql.yml@main\n",
      ),
    );
    assert.ok(rendered.includes("      runner: ubuntu-24.04\n"));
    assert.ok(rendered.includes(`      languages: '${JSON.stringify(spec.languages)}'\n`));
    assert.ok(rendered.includes(`      force: \${{ inputs.force || false }}\n`));
    assert.doesNotMatch(rendered, /^\s*#/mu, "codeql-scan callers carry zero workflow comments");
  }

  const standardsLocal = await readFile(
    path.join(ROOT, ".github/workflows/maintenance-scan-codeql.yml"),
    "utf8",
  );
  assert.equal(standardsLocal, outputs["components/codeql-scan/targets/standards.yml"]);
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
