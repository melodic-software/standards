import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { text } from "node:stream/consumers";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import {
  commitFiles,
  GIT_ENV,
  git,
  useDirectory,
  writeFiles,
} from "../policy-ratchets/test-repository.mjs";
import { REFRESH_LIMIT_MS } from "./checkout-version-skew.mjs";
import manifest from "./manifest.json" with { type: "json" };

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../..");
const LEFTHOOK = path.join(STANDARDS_ROOT, "node_modules/lefthook/bin/index.js");
const noLefthook = existsSync(LEFTHOOK) ? false : "needs the packages of npm ci";
const FOLDERS_OF_THE_PROVIDERS = ["components", "distribution", "schemas"];
const REPOSITORIES = ["standards", "ci-workflows"];
const CHECKOUTS = ".git/info/lefthook-remotes";
const FETCHED = ".git/info/fresh-checkouts";
const SETTINGS = "components/check-defaults/check-defaults.json";
const ENGINE = ".github/actions/check-static-analysis/run.mjs";
const RESOLVER = ".github/actions/resolve-run-checks-options/resolve.ts";
const HOOKS = { "hooks.yml": "pre-push:\n  jobs:\n    - name: none\n      run: git --version\n" };

const settingsWith = (key) => JSON.stringify({ runChecks: { [key]: true } });

const resolverThatKnows = (key) => `import { appendFileSync, readFileSync } from "node:fs";
const file = process.env.STANDARDS_DIR + "/${SETTINGS}";
const unknown = Object.keys(JSON.parse(readFileSync(file, "utf8")).runChecks).filter((name) => name !== "${key}");
if (unknown.length > 0) {
  console.error("::error::" + file + ": " + unknown + " is unknown. Fix: correct standards.");
  process.exit(2);
}
appendFileSync(process.env.GITHUB_OUTPUT, 'repo-code-static-analysis-options-json={"tools":"knip"}\\n');
`;

const engineThat = (outcome, prints = "") => `import { appendFileSync } from "node:fs";
console.log(${JSON.stringify(prints)}.replace("STANDARDS", process.env.STANDARDS_DIR));
appendFileSync(process.env.GITHUB_OUTPUT, "knip-outcome=${outcome}\\n");
process.exit(${outcome === "success" ? 0 : 1});
`;

const ciWorkflowsThatKnows = (key) => ({
  [RESOLVER]: resolverThatKnows(key),
  [ENGINE]: engineThat("success"),
});

const templates = mkdtempSync(path.join(os.tmpdir(), "checkout-version-skew-"));
after(() => rmSync(templates, { recursive: true, force: true }));
for (const repository of REPOSITORIES) git(templates, "init", "-q", "-b", "main", repository);
for (const folder of FOLDERS_OF_THE_PROVIDERS) {
  cpSync(path.join(STANDARDS_ROOT, folder), path.join(templates, "standards", folder), {
    recursive: true,
    filter: (source) => path.basename(source) !== "node_modules",
  });
}
commitFiles(path.join(templates, "standards"), { ...HOOKS, [SETTINGS]: settingsWith("old") });
commitFiles(path.join(templates, "ci-workflows"), { ...HOOKS, ...ciWorkflowsThatKnows("old") });

function useSources(t) {
  const sources = path.join(useDirectory(t), "sources");
  for (const repository of REPOSITORIES) {
    git(templates, "clone", "-q", repository, path.join(sources, repository));
  }
  return sources;
}

const urlOf = (sources, repository) => pathToFileURL(path.join(sources, repository)).href;

function useConsumer(t, sources) {
  const consumer = path.join(useDirectory(t), "consumer");
  git(path.dirname(consumer), "init", "-q", "-b", "main", consumer);
  const remotes = REPOSITORIES.map(
    (repository) =>
      `  - git_url: ${urlOf(sources, repository)}\n    ref: main\n    refetch_frequency: 24h\n    configs: [hooks.yml]\n`,
  );
  commitFiles(consumer, { "a.ts": "", "lefthook.yml": `remotes:\n${remotes.join("")}` });
  git(consumer, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(consumer, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  for (const repository of REPOSITORIES) {
    const checkout = path.join(consumer, CHECKOUTS, `${repository}-main`);
    git(consumer, "clone", "-q", "--depth", "1", urlOf(sources, repository), checkout);
    refresh(consumer, repository);
  }
  return consumer;
}

function refresh(consumer, repository) {
  const checkout = path.join(consumer, CHECKOUTS, `${repository}-main`);
  git(checkout, "fetch", "-q", "--depth", "1", "origin", "--", "main");
  git(checkout, "checkout", "-q", "FETCH_HEAD");
}

const headsIn = (folder, suffix = "") =>
  REPOSITORIES.map((repository) =>
    git(path.join(folder, `${repository}${suffix}`), "rev-parse", "HEAD"),
  );

function renameTheKey(sources) {
  commitFiles(path.join(sources, "ci-workflows"), ciWorkflowsThatKnows("new"));
  commitFiles(path.join(sources, "standards"), { [SETTINGS]: settingsWith("new") });
}

function useStaleCheckout(t, { old }) {
  const sources = useSources(t);
  const consumer = useConsumer(t, sources);
  renameTheKey(sources);
  for (const repository of REPOSITORIES) if (repository !== old) refresh(consumer, repository);
  return { sources, consumer };
}

const ENVIRONMENT = {
  ...GIT_ENV,
  CI_WORKFLOWS_DIR: "",
  PREFLIGHT_CI_WORKFLOWS_DIR: "",
  GH_PREFLIGHT_CONFIGURED_PROVIDER_DIR: "",
};

async function check(t, consumer, { worktree = consumer, env = {} } = {}) {
  const trace = path.join(useDirectory(t), "trace");
  const provider = `${CHECKOUTS}/standards-main/components/preflight-providers/provider.mjs`;
  const options = ["--repo", worktree, "--check", "static-analysis", "--file", "a.ts"];
  const child = spawn(process.execPath, [path.join(consumer, provider), "check", ...options], {
    env: { ...ENVIRONMENT, GIT_TRACE: trace, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [stdout, stderr, status] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close").then(([code]) => code),
  ]);
  const commands = readFileSync(trace, "utf8").matchAll(/built-in: git (?:clone|fetch) .*/gu);
  const fetched = [...commands].map(([command]) =>
    REPOSITORIES.find((repository) => command.includes(`/sources/${repository}`)),
  );
  return { status, fetched, stderr, diagnostics: stdout && JSON.parse(stdout).diagnostics };
}

const PASSED = { status: 0, fetched: [], stderr: "", diagnostics: [] };

test("checkouts that match are judged without any fetch", async (t) => {
  const consumer = useConsumer(t, useSources(t));
  assert.deepEqual(await check(t, consumer), PASSED);
});

for (const old of REPOSITORIES) {
  test(`an old checkout of ${old} is refreshed once with the other one, then the check passes`, async (t) => {
    const { sources, consumer } = useStaleCheckout(t, { old });
    const env = { GIT_DIR: path.join(consumer, ".git") };
    assert.deepEqual(await check(t, consumer, { env }), { ...PASSED, fetched: REPOSITORIES });

    const home = path.join(consumer, FETCHED);
    const [fetched, ...others] = readdirSync(home);
    assert.deepEqual(others, []);
    assert.deepEqual(headsIn(path.join(home, fetched)), headsIn(sources));
    assert.deepEqual(await check(t, consumer), PASSED);
  });
}

test("Lefthook refreshes both checkouts at the next hook", { skip: noLefthook }, async (t) => {
  const { sources, consumer } = useStaleCheckout(t, { old: "ci-workflows" });
  const hook = () => {
    const run = spawnSync(process.execPath, [LEFTHOOK, "run", "pre-push"], {
      cwd: consumer,
      encoding: "utf8",
      env: ENVIRONMENT,
    });
    assert.equal(run.status, 0, run.stderr);
    return headsIn(path.join(consumer, CHECKOUTS), "-main");
  };
  assert.notDeepEqual(hook(), headsIn(sources));
  await check(t, consumer);
  assert.deepEqual(hook(), headsIn(sources));
  rmSync(path.join(consumer, FETCHED), { recursive: true });
  assert.deepEqual(await check(t, consumer), PASSED);
});

test("without a network the check refuses and names both checkouts, their dates and the command", async (t) => {
  const { sources, consumer } = useStaleCheckout(t, { old: "ci-workflows" });
  const heads = headsIn(path.join(consumer, CHECKOUTS), "-main");
  renameSync(sources, `${sources}-gone`);
  const { status, diagnostics } = await check(t, consumer);
  assert.equal(status, 1);
  const [{ severity, rule, message, remediation }, ...others] = diagnostics;
  assert.deepEqual([severity, rule, others], ["error", "version-skew", []]);
  for (const [index, repository] of REPOSITORIES.entries()) {
    const checkout = `${repository}-main is at ${heads[index].slice(0, 7)}[0-9a-f]* of \\d{4}-\\d\\d-\\d\\dT`;
    assert.match(message, new RegExp(checkout, "u"));
  }
  assert.match(message, /^Version skew: .*Fetching both again failed: fatal: .*new is unknown/su);
  assert.match(remediation, /lefthook install/u);
  assert.deepEqual(readdirSync(path.join(consumer, FETCHED)), ["failure"]);
});

test("checks share one failed fetch, and a later check fetches again", async (t) => {
  const { sources, consumer } = useStaleCheckout(t, { old: "ci-workflows" });
  renameSync(sources, `${sources}-gone`);
  const results = await Promise.all([1, 2, 3, 4].map(() => check(t, consumer)));
  assert.deepEqual(
    results.flatMap(({ fetched }) => fetched),
    ["standards"],
  );
  const messages = new Set(results.map(({ diagnostics }) => diagnostics[0].message));
  assert.equal(messages.size, 1);

  renameSync(`${sources}-gone`, sources);
  utimesSync(path.join(consumer, FETCHED, "failure"), 0, 0);
  assert.deepEqual(await check(t, consumer), { ...PASSED, fetched: REPOSITORIES });
});

test("a refresh without an answer ends before gh-preflight stops the check", () => {
  for (const { id, timeoutSeconds } of manifest.providers) {
    assert.ok(REFRESH_LIMIT_MS < timeoutSeconds * 1000, id);
  }
});

test("newest versions that do not match either are refused as before, after one refresh", async (t) => {
  const sources = useSources(t);
  const consumer = useConsumer(t, sources);
  commitFiles(path.join(sources, "standards"), { [SETTINGS]: settingsWith("new") });
  refresh(consumer, "standards");
  const { status, fetched, stderr } = await check(t, consumer);
  assert.equal(status, 2);
  assert.deepEqual(fetched, REPOSITORIES);
  assert.match(stderr, /new is unknown\. Fix: correct standards\./u);
});

test("checks of two worktrees at the same time share one refresh and change no checkout", async (t) => {
  const { consumer } = useStaleCheckout(t, { old: "ci-workflows" });
  const other = path.join(path.dirname(consumer), "other");
  git(consumer, "worktree", "add", "--quiet", other);
  const checkouts = path.join(consumer, CHECKOUTS);
  const before = headsIn(checkouts, "-main");
  const results = await Promise.all(
    [consumer, other, consumer, other].map((worktree) => check(t, consumer, { worktree })),
  );
  for (const result of results) assert.deepEqual({ ...result, fetched: [] }, PASSED);
  assert.deepEqual(
    results.flatMap(({ fetched }) => fetched),
    REPOSITORIES,
  );
  assert.deepEqual(headsIn(checkouts, "-main"), before);
  for (const repository of REPOSITORIES) {
    assert.equal(git(path.join(checkouts, `${repository}-main`), "status", "--porcelain"), "");
  }
});

test("the lock of a stopped check does not block the next one", async (t) => {
  const { consumer } = useStaleCheckout(t, { old: "ci-workflows" });
  const lock = path.join(consumer, FETCHED, "lock");
  mkdirSync(lock, { recursive: true });
  utimesSync(lock, 0, 0);
  assert.deepEqual(await check(t, consumer), { ...PASSED, fetched: REPOSITORIES });
});

test("a checkout that PREFLIGHT_CI_WORKFLOWS_DIR names is never refreshed", async (t) => {
  const { consumer } = useStaleCheckout(t, { old: "ci-workflows" });
  const named = path.join(useDirectory(t), "ci-workflows");
  writeFiles(named, ciWorkflowsThatKnows("old"));
  const { status, fetched, stderr } = await check(t, consumer, {
    env: { PREFLIGHT_CI_WORKFLOWS_DIR: named },
  });
  assert.equal(status, 2);
  assert.deepEqual(fetched, []);
  assert.match(stderr, /new is unknown/u);
  assert.equal(existsSync(path.join(consumer, FETCHED)), false);
});

const STOPS = 'throw new Error("ENOENT: " + process.env.STANDARDS_DIR + "/gone.json");';
const OLD_VERSIONS = {
  "holds no engine yet": { [ENGINE]: undefined },
  "has a resolver that stops at a file of standards": { [RESOLVER]: STOPS },
  "has a tool that misses a file of standards": {
    [ENGINE]: engineThat("not-judged", "[error] knip: needs STANDARDS/gone.json"),
  },
  "has an engine that stops at a file of standards": { [ENGINE]: STOPS },
};

for (const [problem, files] of Object.entries(OLD_VERSIONS)) {
  test(`a checkout of ci-workflows that ${problem} is refreshed`, async (t) => {
    const sources = useSources(t);
    const source = path.join(sources, "ci-workflows");
    const isPresent = ([, content]) => content !== undefined;
    for (const file of Object.keys(files)) rmSync(path.join(source, file));
    commitFiles(source, Object.fromEntries(Object.entries(files).filter(isPresent)));
    const consumer = useConsumer(t, sources);
    commitFiles(source, ciWorkflowsThatKnows("old"));
    assert.deepEqual(await check(t, consumer), { ...PASSED, fetched: REPOSITORIES });
  });
}

test("a tool that fails for another reason causes no fetch", async (t) => {
  const sources = useSources(t);
  commitFiles(path.join(sources, "ci-workflows"), {
    [ENGINE]: engineThat("not-judged", "[error] knip: uv is missing"),
  });
  const { status, fetched } = await check(t, useConsumer(t, sources));
  assert.equal(status, 1);
  assert.deepEqual(fetched, []);
});
