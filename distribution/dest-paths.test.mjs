import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import {
  buildDestPathsIndex,
  formatDestPathsIndex,
  INDEX_RELATIVE_PATH,
  lookupDestPaths,
  parseDestPathsArgs,
  ROOT,
  readDestPathsIndex,
} from "./dest-paths.mjs";

test("committed dest-paths.json matches sync-manifest.yml byte for byte", async () => {
  const expected = buildDestPathsIndex(ROOT);
  const committed = readDestPathsIndex(ROOT);
  assert.deepEqual(committed, expected);
  assert.equal(formatDestPathsIndex(committed), formatDestPathsIndex(expected));
});

test("azure-iac includes dotnet-analysis and node-runtime destinations", () => {
  const paths = lookupDestPaths(readDestPathsIndex(ROOT), "melodic-software/azure-iac");
  assert.ok(paths.includes("eng/dotnet-analysis/Directory.Build.props"));
  assert.ok(paths.includes("eng/dotnet-analysis/dotnet.globalconfig"));
  assert.ok(paths.includes(".node-version"));
});

test("unknown target returns an empty list (no-op)", () => {
  assert.deepEqual(lookupDestPaths(readDestPathsIndex(ROOT), "unknown/repo"), []);
});

test("parseDestPathsArgs validates flags and fails closed on missing target", () => {
  assert.deepEqual(parseDestPathsArgs(["--source-root", "/tmp/std", "--target", "org/repo"]), {
    sourceRoot: "/tmp/std",
    target: "org/repo",
  });
  assert.throws(() => parseDestPathsArgs(["--source-root", "/tmp/std"]), /--target/);
  assert.throws(() => parseDestPathsArgs(["--manifest", "custom.yml"]), /unexpected argument/);
});

test("malformed dest-paths.json fails closed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "dest-paths-"));
  try {
    await mkdir(path.join(root, "distribution"), { recursive: true });
    await writeFile(path.join(root, INDEX_RELATIVE_PATH), '{"schemaVersion":99,"targets":{}}\n');
    assert.throws(() => readDestPathsIndex(root), /invalid dest-paths index/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const readRepoYaml = (file) => parseYaml(readFileSync(path.join(ROOT, file), "utf8"));
const fleetWorkflow = readRepoYaml(".github/workflows/pr-automerge-dependabot-fleet.yml");

const UNENROLLED = "melodic-software/agent-prompts";

async function selectRepositories({ input = "", reportOnly = false, mergeList } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "dependabot-fleet-"));
  try {
    const output = path.join(directory, "output");
    const step = fleetWorkflow.jobs["select-repositories"].steps.find(({ id }) => id === "select");
    const { status, stderr } = spawnSync("bash", ["-c", step.run], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        INPUT_REPOSITORIES: input,
        MERGE_REPOSITORIES: mergeList ?? step.env.MERGE_REPOSITORIES,
        REPORT_ONLY: String(reportOnly),
      },
    });
    assert.equal(status, 0, stderr);
    const lines = readFileSync(output, "utf8").trim().split("\n");
    return Object.fromEntries(
      lines.map((line) => {
        const [name, value] = line.split("=");
        return [name, value.split(",").filter(Boolean)];
      }),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("the Dependabot fleet run merges in every listed unenrolled repository", async () => {
  const { merge, report } = await selectRepositories();
  assert.equal(merge.length, 9);
  assert.equal(new Set(merge).size, merge.length);
  assert.ok(merge.includes(UNENROLLED));
  assert.ok(!merge.includes("melodic-software/automation-console"));
  assert.ok(!merge.includes("melodic-software/claude-code-account-rotation"));
  assert.ok(!merge.includes("melodic-software/mcp-servers"));
  assert.ok(!merge.includes("melodic-software/pr-pipeline-sandbox"));
  assert.deepEqual(report, []);
});

test("a repository enrolled in per-repo pr-merge-caller never merges via fleet even if listed", async () => {
  const enrolled = "melodic-software/automation-console";
  assert.deepEqual(
    await selectRepositories({
      input: `${enrolled}, ${UNENROLLED}`,
      mergeList: `${enrolled} ${UNENROLLED}`,
    }),
    {
      merge: [UNENROLLED],
      report: [enrolled],
    },
  );
});

test("a repository outside the list never merges for real", async () => {
  const outside = "melodic-software/azure-iac";
  assert.deepEqual(await selectRepositories({ input: `${outside}, ${UNENROLLED}` }), {
    merge: [UNENROLLED],
    report: [outside],
  });
});

test("an empty merge list stops every real merge without failing the run", async () => {
  assert.deepEqual(await selectRepositories({ mergeList: "" }), { merge: [], report: [] });
  assert.deepEqual(await selectRepositories({ mergeList: "", input: UNENROLLED }), {
    merge: [],
    report: [UNENROLLED],
  });
});

test("a manual Dependabot fleet run only reports unless dry-run is turned off", async () => {
  assert.deepEqual(await selectRepositories({ input: UNENROLLED, reportOnly: true }), {
    merge: [],
    report: [UNENROLLED],
  });
  assert.equal(fleetWorkflow.on.workflow_dispatch.inputs["dry-run"].default, true);
  const step = fleetWorkflow.jobs["select-repositories"].steps.find(({ id }) => id === "select");
  assert.match(step.env.REPORT_ONLY, /github\.event_name != 'schedule' && inputs\.dry-run/u);
});

test("each repository of the merge list, and those that merge otherwise, get the message about a waiting update", async () => {
  const { merge } = await selectRepositories();
  const job = fleetWorkflow.jobs["report-waiting-updates"];
  const watched = job.env.REPOSITORIES.split(",").map((name) => `melodic-software/${name}`);
  const others = [
    "automation-console",
    "azure-iac",
    "ci-workflows",
    "claude-code-account-rotation",
    "claude-code-plugins",
    "games",
    "mcp-servers",
    "pr-pipeline-sandbox",
    "standards",
  ];
  assert.deepEqual(
    new Set(watched),
    new Set([...merge, ...others.map((name) => `melodic-software/${name}`)]),
  );
  assert.match(job.if, /^\$\{\{ vars\.DEPENDABOT_REVIEW_ENABLED == 'true' && \(/u);
  const token = job.steps.find(({ id }) => id === "app-token").with;
  assert.equal(token.repositories, `\${{ env.REPOSITORIES }}`);
  assert.deepEqual(
    Object.entries(token).filter(([name]) => name.startsWith("permission-")),
    [["permission-pull-requests", "write"]],
  );
});

test("the Dependabot fleet jobs merge one list and report the other", () => {
  const { "automerge-dependabot-prs": merge, "report-dependabot-prs": report } = fleetWorkflow.jobs;
  assert.equal(merge.with["dry-run"], false);
  assert.match(merge.with.repositories, /outputs\.merge /u);
  assert.equal(report.with["dry-run"], true);
  assert.match(report.with.repositories, /outputs\.report /u);
  assert.equal(report.with["session-pull-requests"], true);
});
