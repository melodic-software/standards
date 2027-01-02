import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

import {
  commitFiles,
  git,
  useDirectory,
  useRepository,
} from "../components/policy-ratchets/test-repository.mjs";
import { copiedFilesProblems } from "./copied-files.mjs";
import { buildDestPathsIndex, formatDestPathsIndex, parseDestPathsArgs } from "./dest-paths.mjs";
import {
  INDEX_RELATIVE_PATH,
  lookupDestPaths,
  lookupSourcePath,
  ROOT,
  readDestPathsIndex,
} from "./dest-paths-index.mjs";
import { loadValidatedManifest, managedDestPaths, SyncManifestError } from "./sync-manifest.mjs";

test("committed dest-paths.json matches sync-manifest.yml byte for byte", async () => {
  const expected = await buildDestPathsIndex(ROOT);
  const committed = readDestPathsIndex(ROOT);
  assert.deepEqual(committed, expected);
  assert.equal(formatDestPathsIndex(committed), formatDestPathsIndex(expected));
});

const sharedManifest = ({ alpha, beta = "managed: [base, rules]", rules = true }) =>
  `version: 2
components:
  base: { files: { base.txt: base.txt } }
${rules ? "  rules: { files: { rules.txt: config/rules.txt } }\n" : ""}targets:
  owner/alpha: { ${alpha} }
  owner/beta: { ${beta} }
`;

test("a copy that leaves the manifest is retired with every version it had, unless the repository owns it", async (t) => {
  const { rootDir: root } = useRepository(t);
  const manifest = "distribution/sync-manifest.yml";
  const all = sharedManifest({ alpha: "managed: [base, rules]" });
  commitFiles(root, { "base.txt": "base\n", "rules.txt": "v1\n", [manifest]: all });
  commitFiles(root, { "rules.txt": "v2\n" });
  const blobs = new Set(
    ["HEAD", "HEAD~1"].map((rev) => git(root, "rev-parse", `${rev}:rules.txt`)),
  );
  const before = await buildDestPathsIndex(root, { schemaVersion: 1, targets: {} });
  assert.deepEqual(before.retired, {});

  commitFiles(root, { [manifest]: sharedManifest({ alpha: "managed: [base]" }) });
  const oneLeft = await buildDestPathsIndex(root, before);
  assert.deepEqual(oneLeft.retired, { "owner/alpha": { "config/rules.txt": "rules.txt" } });
  assert.deepEqual(new Set(oneLeft.retiredVersions["rules.txt"]), blobs);

  const shallow = path.join(useDirectory(t), "shallow");
  git(root, "clone", "-q", "--depth=1", pathToFileURL(root).href, shallow);
  await assert.rejects(
    buildDestPathsIndex(shallow, before),
    /lacks the full history of rules\.txt/u,
  );
  assert.deepEqual(await buildDestPathsIndex(shallow, oneLeft), oneLeft);

  const owned = "managed: [base], locally-owned: { rules: { reason: Own rules. } }";
  commitFiles(root, { [manifest]: sharedManifest({ alpha: owned }) });
  for (const previous of [before, oneLeft]) {
    assert.deepEqual((await buildDestPathsIndex(root, previous)).retired, {});
  }

  rmSync(path.join(root, "rules.txt"));
  commitFiles(root, {
    [manifest]: sharedManifest({ alpha: "managed: [base]", beta: "managed: [base]", rules: false }),
  });
  const allLeft = await buildDestPathsIndex(root, oneLeft);
  assert.deepEqual(Object.keys(allLeft.retired), ["owner/alpha", "owner/beta"]);
  assert.deepEqual(new Set(allLeft.retiredVersions["rules.txt"]), blobs);
  assert.deepEqual(await buildDestPathsIndex(root, allLeft), allLeft);

  commitFiles(root, { "rules.txt": "v3\n", [manifest]: all });
  assert.deepEqual((await buildDestPathsIndex(root, allLeft)).retired, {});
});

test("a component for every target reaches a target without entries, and only a reason keeps it out", (t) => {
  const { rootDir: root } = useRepository(t);
  const load = (target) => {
    commitFiles(root, {
      "base.txt": "base\n",
      "lane.txt": "lane\n",
      "review.txt": "review\n",
      "distribution/sync-manifest.yml": `version: 2
components:
  base: { files: { base.txt: base.txt } }
  lane: { every-target: true, files: { lane.txt: lane.txt } }
  review: { every-target: true, files: { review.txt: review.txt } }
targets:
  owner/listed: { managed: [base] }
  owner/new: ${target}
`,
    });
    return loadValidatedManifest({ sourceRoot: root });
  };
  const fullSet = load("{}");
  assert.deepEqual(managedDestPaths(fullSet, "owner/new"), ["lane.txt", "review.txt"]);
  assert.deepEqual(managedDestPaths(fullSet, "owner/listed"), [
    "base.txt",
    "lane.txt",
    "review.txt",
  ]);

  const withReason = load("{ locally-owned: { lane: { reason: Hosts it itself. } } }");
  assert.deepEqual(managedDestPaths(withReason, "owner/new"), ["review.txt"]);

  for (const [target, problem] of Object.entries({
    "{ locally-owned: { lane: {} } }": /'owner\/new' .*'lane' is missing required key 'reason'/u,
    "{ locally-owned: { lane: { reason: '' } } }": /'owner\/new' .*'lane' needs a reason in words/u,
    "{ managed: [lane] }": /'owner\/new' lists 'lane' in managed, but every target gets it/u,
  })) {
    assert.throws(() => load(target), problem);
  }
});

test("the version 1 index records each source's Git mode once", () => {
  const index = readDestPathsIndex(ROOT);
  const { sourceModes } = loadValidatedManifest({ sourceRoot: ROOT });
  assert.equal(index.schemaVersion, 1);
  assert.deepEqual(index.sourceModes, Object.fromEntries(sourceModes));
});

test("the same destination resolves to the source selected for each target", () => {
  const index = readDestPathsIndex(ROOT);
  const file = ".github/workflows/pr-check-contract.yml";
  assert.equal(
    lookupSourcePath(index, "melodic-software/.github", file),
    "components/pr-check-contract/pr-check-contract.yml",
  );
  assert.equal(
    lookupSourcePath(index, "melodic-software/provisioning", file),
    "components/pr-check-contract/pr-check-contract-hosted.yml",
  );
});

test("only named files are copied, and every named file still is", () => {
  const index = readDestPathsIndex(ROOT);
  assert.deepEqual(copiedFilesProblems(index), []);

  const files = Object.values(index.targets).flat();
  const withCode = { targets: { "owner/all": [...files, "scripts/lib/helper.sh"] } };
  const [added, ...others] = copiedFilesProblems(withCode);
  assert.match(added, /^owner\/all would get a copy of scripts\/lib\/helper\.sh\./u);
  assert.deepEqual(others, []);

  const withoutLint = { targets: { "owner/all": files.filter((file) => file !== ".npmrc") } };
  assert.deepEqual(copiedFilesProblems(withoutLint), [
    ".npmrc is no longer copied. Remove it from distribution/copied-files.mjs.",
  ]);
});

test("azure-iac includes dotnet-analysis destinations", () => {
  const paths = lookupDestPaths(readDestPathsIndex(ROOT), "melodic-software/azure-iac");
  assert.ok(paths.includes("eng/dotnet-analysis/Directory.Build.props"));
  assert.ok(paths.includes("eng/dotnet-analysis/dotnet.globalconfig"));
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

const selector = fleetWorkflow.jobs["select-repositories"].steps.find(({ id }) => id === "select");
const source = "melodic-software/standards";
const localMerge = "melodic-software/merges-itself";
const outside = "melodic-software/retired";

function activeRepositories() {
  const { targetNames } = loadValidatedManifest({ sourceRoot: ROOT });
  return [...targetNames, source].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function selectRepositories({
  input = "",
  reportOnly = false,
  publicRepositories = activeRepositories(),
  gh = `printf '%s\\n' ${publicRepositories.join(" ")}`,
  env = {},
} = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "dependabot-fleet-"));
  try {
    const stub = path.join(directory, "gh");
    await writeFile(stub, `#!/usr/bin/env bash\n${gh}\n`);
    await chmod(stub, 0o755);
    const output = path.join(directory, "output");
    const { status, stderr } = spawnSync("bash", ["-c", selector.run], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        ...selector.env,
        PATH: `${directory}${path.delimiter}${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        INPUT_REPOSITORIES: input,
        REPORT_ONLY: String(reportOnly),
        ...env,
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

test("every sync target receives the ad hoc agent, review and unblock or owns a caller with a reason", () => {
  const manifest = loadValidatedManifest({ sourceRoot: ROOT });
  const callers = {
    "ad-hoc-agent-caller": ".github/workflows/on-ad-hoc-agent.yml",
    "pr-review-caller": ".github/workflows/on-pull-request-review.yml",
    "pr-unblock-caller": ".github/workflows/on-pull-request-unblock.yml",
  };
  const missing = [];
  for (const slug of manifest.targetNames) {
    const paths = managedDestPaths(manifest, slug);
    for (const [caller, destination] of Object.entries(callers)) {
      if (manifest.localByTarget.get(slug).includes(caller)) continue;
      if (!paths.includes(destination)) missing.push(`${slug} needs ${caller}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("the fleet merges in every public active repository except those that name a reason", async () => {
  const active = activeRepositories();
  const { merge, report } = await selectRepositories();
  const exceptions = Object.keys(JSON.parse(selector.env.LOCAL_MERGE_AUTHORITIES));
  assert.deepEqual(exceptions, []);
  assert.deepEqual(merge, active);
  assert.deepEqual(report, []);
});

test("a new sync target joins both lists without changing the workflow", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "fleet-index-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const index = path.join(directory, "dest-paths.json");
  const env = {
    DEST_PATHS_FILE: index,
    LOCAL_MERGE_AUTHORITIES: JSON.stringify({ [localMerge]: "Merges by itself." }),
  };
  const added = "melodic-software/new-target";
  const targets = { [added]: ["README.md"], [localMerge]: ["README.md"] };
  await writeFile(index, JSON.stringify({ schemaVersion: 1, targets }));
  assert.deepEqual(
    await selectRepositories({ env, publicRepositories: [added, localMerge, source] }),
    { merge: [added, source], report: [], waiting: ["merges-itself", "new-target", "standards"] },
  );
  await writeFile(index, JSON.stringify({ schemaVersion: 1, targets: { "other/repo": [] } }));
  await assert.rejects(selectRepositories({ env }), /invalid repository/u);
  await writeFile(index, "{}");
  await assert.rejects(selectRepositories({ env }), /invalid destination index/u);
});

const privateTarget = "melodic-software/dotfiles";
const publicTarget = "melodic-software/tools";
const publicRepositories = [source, publicTarget];

test("the schedule selects public repositories and never a private one", async () => {
  assert.ok(activeRepositories().includes(privateTarget));
  assert.deepEqual(await selectRepositories({ publicRepositories }), {
    merge: publicRepositories,
    report: [],
    waiting: ["standards", "tools"],
  });
});

test("a manual run that names a private repository only reports on it", async () => {
  const env = { INCLUDE_PRIVATE_REPOSITORIES: "false" };
  const input = `${privateTarget},${publicTarget}`;
  const { merge, report } = await selectRepositories({ input, publicRepositories, env });
  assert.deepEqual([merge, report], [[publicTarget], [privateTarget]]);
});

test("one setting covers the private repositories again", async () => {
  const env = { INCLUDE_PRIVATE_REPOSITORIES: "true" };
  const { merge, waiting } = await selectRepositories({ publicRepositories, env });
  assert.ok(merge.includes(privateTarget));
  assert.ok(waiting.includes(path.basename(privateTarget)));
});

test("nothing is selected when GitHub does not list the public repositories", async () => {
  await assert.rejects(selectRepositories({ gh: "echo 'HTTP 502' >&2; exit 1" }), /HTTP 502/u);
  await assert.rejects(selectRepositories({ publicRepositories: [publicTarget] }), /incomplete/u);
  await assert.rejects(selectRepositories({ gh: "exit 0" }), /incomplete/u);
});

test("manual selection can narrow the merge list but cannot extend it", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "fleet-manual-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const index = path.join(directory, "dest-paths.json");
  await writeFile(
    index,
    JSON.stringify({ schemaVersion: 1, targets: { [localMerge]: ["README.md"] } }),
  );
  const env = {
    DEST_PATHS_FILE: index,
    LOCAL_MERGE_AUTHORITIES: JSON.stringify({ [localMerge]: "Merges by itself." }),
  };
  const publicRepositories = [localMerge, source];
  const { merge, report, waiting } = await selectRepositories({
    input: `${localMerge}, ${source},${outside},${source}`,
    publicRepositories,
    env,
  });
  assert.deepEqual(merge, [source]);
  assert.deepEqual(report, [localMerge, outside]);
  assert.deepEqual(waiting, (await selectRepositories({ publicRepositories, env })).waiting);
});

test("invalid inputs cannot broaden the App token or inject workflow outputs", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "fleet-invalid-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const index = path.join(directory, "dest-paths.json");
  await writeFile(
    index,
    JSON.stringify({ schemaVersion: 1, targets: { [localMerge]: ["README.md"] } }),
  );
  for (const input of [`${source}\nwaiting=other`, `merge=other\n${source}`]) {
    await assert.rejects(selectRepositories({ input }), /invalid repository/u);
  }
  await assert.rejects(
    selectRepositories({
      env: {
        DEST_PATHS_FILE: index,
        LOCAL_MERGE_AUTHORITIES: JSON.stringify({ [localMerge]: " " }),
      },
    }),
    /reason/u,
  );
  const misspelled = JSON.stringify({ [`${localMerge}s`]: "Merges by itself." });
  await assert.rejects(
    selectRepositories({ env: { DEST_PATHS_FILE: index, LOCAL_MERGE_AUTHORITIES: misspelled } }),
    /unknown repository/u,
  );
});

test("a manual run only reports unless dry-run is turned off", async () => {
  const { merge, report } = await selectRepositories({ reportOnly: true });
  assert.deepEqual(merge, []);
  assert.deepEqual(report, (await selectRepositories()).merge);
  assert.equal(fleetWorkflow.on.workflow_dispatch.inputs["dry-run"].default, true);
  assert.match(selector.env.REPORT_ONLY, /github\.event_name != 'schedule' && inputs\.dry-run/u);
});

test("waiting updates cover every active repository, including local merge authorities", async () => {
  const { waiting } = await selectRepositories();
  assert.deepEqual(
    waiting,
    activeRepositories().map((slug) => path.basename(slug)),
  );
  const job = fleetWorkflow.jobs["report-waiting-updates"];
  assert.equal(job.needs, "select-repositories");
  assert.equal(
    fleetWorkflow.jobs[job.needs].outputs.waiting,
    `\${{ steps.select.outputs.waiting }}`,
  );
  assert.equal(job.env.REPOSITORIES, `\${{ needs.select-repositories.outputs.waiting }}`);
  assert.deepEqual(fleetWorkflow.on.schedule, [
    { cron: "37 0-13,15-23 * * *" },
    { cron: "37 14 * * *" },
  ]);
  assert.equal(
    job.if,
    `\${{ needs.select-repositories.outputs.waiting != '' && vars.DEPENDABOT_REVIEW_ENABLED == 'true' && (github.event.schedule == '37 14 * * *' || (github.event_name == 'workflow_dispatch' && !inputs.dry-run)) }}`,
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
  const { outputs } = fleetWorkflow.jobs["select-repositories"];
  assert.equal(outputs.merge, `\${{ steps.select.outputs.merge }}`);
  assert.equal(outputs.report, `\${{ steps.select.outputs.report }}`);
  assert.equal(merge.with["dry-run"], false);
  assert.equal(merge.with["session-pull-requests"], true);
  assert.equal(merge.with.repositories, `\${{ needs.select-repositories.outputs.merge }}`);
  assert.equal(report.with["dry-run"], true);
  assert.equal(report.with.repositories, `\${{ needs.select-repositories.outputs.report }}`);
  assert.equal(report.with["session-pull-requests"], true);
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
