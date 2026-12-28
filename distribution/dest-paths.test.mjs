import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import { copiedFilesProblems } from "./copied-files.mjs";
import {
  buildDestPathsIndex,
  formatDestPathsIndex,
  INDEX_RELATIVE_PATH,
  lookupDestPaths,
  parseDestPathsArgs,
  ROOT,
  readDestPathsIndex,
} from "./dest-paths.mjs";
import { loadValidatedManifest, managedDestPaths, SyncManifestError } from "./sync-manifest.mjs";

test("committed dest-paths.json matches sync-manifest.yml byte for byte", async () => {
  const expected = await buildDestPathsIndex(ROOT);
  const committed = readDestPathsIndex(ROOT);
  assert.deepEqual(committed, expected);
  assert.equal(formatDestPathsIndex(committed), formatDestPathsIndex(expected));
});

test("only named files are copied, and every named file still is", () => {
  const index = readDestPathsIndex(ROOT);
  assert.deepEqual(copiedFilesProblems(index), []);

  const files = Object.values(index.targets).flat();
  const withCode = { targets: { "owner/all": [...files, "scripts/lib/helper.sh"] } };
  const [added, ...others] = copiedFilesProblems(withCode);
  assert.match(added, /^owner\/all would get a copy of scripts\/lib\/helper\.sh\./u);
  assert.deepEqual(others, []);

  const withoutLint = { targets: { "owner/all": files.filter((file) => file !== "ruff.toml") } };
  assert.deepEqual(copiedFilesProblems(withoutLint), [
    "ruff.toml is no longer copied. Remove it from distribution/copied-files.mjs.",
  ]);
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

test("dest-paths.mjs reads committed index without requiring third-party packages", () => {
  const destPathsSource = readFileSync(path.join(ROOT, "distribution/dest-paths.mjs"), "utf8");
  assert.doesNotMatch(
    destPathsSource,
    /^import\b.*sync-manifest\.mjs/mu,
    "dest-paths.mjs must lazy-load sync-manifest.mjs so index reads work without node_modules",
  );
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

const UNENROLLED = "melodic-software/mcp-servers";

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
  assert.equal(merge.length, 11);
  assert.equal(new Set(merge).size, merge.length);
  assert.ok(merge.includes(UNENROLLED));
  assert.ok(merge.includes("melodic-software/gh-preflight"));
  assert.ok(!merge.includes("melodic-software/automation-console"));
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
    "claude-code-plugins",
    "games",
    "pr-pipeline-sandbox",
    "standards",
  ];
  assert.deepEqual(
    new Set(watched),
    new Set([...merge, ...others.map((name) => `melodic-software/${name}`)]),
  );
  assert.deepEqual(fleetWorkflow.on.schedule, [
    { cron: "37 0-13,15-23 * * *" },
    { cron: "37 14 * * *" },
  ]);
  assert.equal(
    job.if,
    `\${{ vars.DEPENDABOT_REVIEW_ENABLED == 'true' && (github.event.schedule == '37 14 * * *' || (github.event_name == 'workflow_dispatch' && !inputs.dry-run)) }}`,
  );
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

test("pr-automerge-dependabot-fleet.yml stays in parity with distribution/sync-manifest.yml", () => {
  const validated = loadValidatedManifest({ sourceRoot: ROOT });
  const selectStep = fleetWorkflow.jobs["select-repositories"].steps.find(
    ({ id }) => id === "select",
  );
  const mergeRepos = selectStep.env.MERGE_REPOSITORIES.trim().split(/\s+/u).filter(Boolean);
  const watchedNames = fleetWorkflow.jobs["report-waiting-updates"].env.REPOSITORIES.split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const watchedSlugs = watchedNames.map((name) => `melodic-software/${name}`);

  assert.deepEqual(
    mergeRepos,
    [...new Set(mergeRepos)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    "MERGE_REPOSITORIES must be sorted and unique",
  );
  assert.deepEqual(
    watchedNames,
    [...new Set(watchedNames)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    "report-waiting-updates REPOSITORIES must be sorted and unique",
  );

  for (const slug of mergeRepos) {
    assert.ok(
      validated.targetExists.has(slug),
      `MERGE_REPOSITORIES entry ${slug} must exist in distribution/sync-manifest.yml`,
    );
    assert.ok(
      !validated.managedByTarget.get(slug).includes("pr-merge-caller"),
      `MERGE_REPOSITORIES entry ${slug} manages pr-merge-caller and must not also fleet-automerge`,
    );
    assert.ok(
      watchedSlugs.includes(slug),
      `MERGE_REPOSITORIES entry ${slug} must also be in report-waiting-updates REPOSITORIES`,
    );
  }

  const unenrolledFromDependabotFleet = new Set(["melodic-software/game-studio"]);
  const expectedWatched = new Set([
    ...validated.targetNames.filter((slug) => !unenrolledFromDependabotFleet.has(slug)),
    "melodic-software/standards",
  ]);
  assert.deepEqual(new Set(watchedSlugs), expectedWatched);
});

test("loadValidatedManifest is pure across calls and throws SyncManifestError on invalid paths", () => {
  const first = loadValidatedManifest({ sourceRoot: ROOT });
  const second = loadValidatedManifest({ sourceRoot: ROOT });
  assert.notEqual(first, second);
  assert.deepEqual(first.targetNames, second.targetNames);
  assert.deepEqual(first.componentNames, second.componentNames);
  assert.deepEqual(
    managedDestPaths(first, "melodic-software/gh-preflight"),
    lookupDestPaths(readDestPathsIndex(ROOT), "melodic-software/gh-preflight"),
  );
  assert.deepEqual(managedDestPaths(first, "unknown/repo"), []);
  assert.throws(
    () => loadValidatedManifest({ sourceRoot: ROOT, manifest: "../escape.yml" }),
    (error) => error instanceof SyncManifestError && /unsafe manifest path/u.test(error.message),
  );
});

test("ci-workflows declares ad-hoc-agent-caller as locally-owned and excludes it from managed dest-paths", () => {
  const validated = loadValidatedManifest({ sourceRoot: ROOT });
  const slug = "melodic-software/ci-workflows";
  assert.ok(validated.localByTarget.get(slug).includes("ad-hoc-agent-caller"));
  assert.ok(!validated.managedByTarget.get(slug).includes("ad-hoc-agent-caller"));
  assert.ok(
    !lookupDestPaths(readDestPathsIndex(ROOT), slug).includes(
      ".github/workflows/on-ad-hoc-agent.yml",
    ),
  );
});

test("cloud-orchestration.md documents verify mode and separates transient capacity refusals from permanent policy refusals", () => {
  const doc = readFileSync(path.join(ROOT, "standards/process/cloud-orchestration.md"), "utf8");
  for (const required of [
    "runTests: true",
    "mode: verify",
    "RUN_LIMIT_REACHED",
    "activeRunIds",
    "await_cloud_event",
    "API_RESERVE_REACHED",
    "retryAt",
    "CHANGES_NOT_ALLOWED",
  ]) {
    assert.ok(doc.includes(required), `cloud-orchestration.md must document ${required}`);
  }
});
