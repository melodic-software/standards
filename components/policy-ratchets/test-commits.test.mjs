import assert from "node:assert/strict";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { DEFAULT_RATCHETS, evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import {
  evaluateHermeticTestCommits,
  HERMETIC_TEST_COMMIT_RULE,
  isTestCommitScanPath,
} from "./lib/test-commits.mjs";
import { automation, commitFiles, git, useRepository, writeFiles } from "./test-repository.mjs";

const UNSIGNED_SHELL = 'git init -q "$r"\ngit -C "$r" commit -qm seed\n';
const lines = (findings) => findings.map(({ file, line }) => `${file}:${String(line)}`);
const scan = (files, repositoryFiles = files) =>
  evaluateHermeticTestCommits(files, "error", repositoryFiles);

test("hermetic-test-commit is advisory by default", () => {
  assert.equal(DEFAULT_RATCHETS.hermeticTestCommits, "warn");
  const [finding] = evaluateHermeticTestCommits([{ path: "a.test.sh", content: UNSIGNED_SHELL }]);
  assert.equal(finding.severity, "warning");
  assert.deepEqual(
    evaluateHermeticTestCommits([{ path: "a.test.sh", content: UNSIGNED_SHELL }], "off"),
    [],
  );
});

test("scans Go tests, dotted test files and probe scaffolds only", () => {
  for (const path of ["pkg/a_test.go", "src/a.test.mjs", "t/run.test.sh", "evals/p/scaffold.sh"]) {
    assert.equal(isTestCommitScanPath(path), true, path);
  }
  for (const path of ["scripts/release.sh", "src/a.mjs", "pkg/a.go", "scaffold.sh.md"]) {
    assert.equal(isTestCommitScanPath(path), false, path);
  }
});

test("flags each unsigned commit call in shell, JS and Go tests", () => {
  const findings = scan([
    { path: "t/run.test.sh", content: UNSIGNED_SHELL },
    {
      path: "evals/p/scaffold.sh",
      content: 'cd "$r" && git --no-pager commit --allow-empty -m x\n',
    },
    { path: "src/a.test.mjs", content: 'git(dir, "add", ".");\ngit(dir, "commit", "-m", "x");\n' },
    { path: "pkg/a_test.go", content: 'cmd := exec.Command("git", "commit", "-m", "x")\n' },
  ]);
  assert.deepEqual(lines(findings), [
    "t/run.test.sh:2",
    "evals/p/scaffold.sh:1",
    "src/a.test.mjs:2",
    "pkg/a_test.go:1",
  ]);
  assert.ok(findings.every(({ rule }) => rule === HERMETIC_TEST_COMMIT_RULE));
});

test("signing off or an isolated global config anywhere in the file passes", () => {
  const hermetic = [
    'git -C "$r" -c commit.gpgsign=false commit -qm seed\n',
    'git -C "$r" commit --no-gpg-sign -qm seed\n',
    'export GIT_CONFIG_GLOBAL="$tmp/gitconfig"\ngit -C "$r" commit -qm seed\n',
    'git config commit.gpgsign false\ngit -C "$r" commit -qm seed\n',
  ];
  for (const content of hermetic) {
    assert.deepEqual(scan([{ path: "t/run.test.sh", content }]), [], content);
  }
  const jsConfig =
    'git(dir, "config", "commit.gpgsign", "false");\ngit(dir, "commit", "-m", "x");\n';
  assert.deepEqual(scan([{ path: "src/a.test.mjs", content: jsConfig }]), []);
});

test("a helper the test imports, sources or shares a Go package with can make it hermetic", () => {
  const helper = {
    path: "src/repo.mjs",
    content: 'export const env = { GIT_CONFIG_GLOBAL: "/dev/null" };\n',
  };
  const importing = {
    path: "src/a.test.mjs",
    content: 'import { env } from "./repo.mjs";\ngit(dir, "commit", "-m", "x");\n',
  };
  assert.deepEqual(scan([importing], [importing, helper]), []);

  const shellHelper = { path: "lib/helpers.sh", content: "export GIT_CONFIG_GLOBAL=/dev/null\n" };
  const sourcing = {
    path: "t/run.test.sh",
    content: `# shellcheck source=../lib/helpers.sh\nsource "$here/../lib/helpers.sh"\n${UNSIGNED_SHELL}`,
  };
  assert.deepEqual(scan([sourcing], [sourcing, shellHelper]), []);
  const sourcingFromRoot = {
    ...sourcing,
    content: sourcing.content.replace("source=../lib/", "source=lib/"),
  };
  assert.deepEqual(scan([sourcingFromRoot], [sourcingFromRoot, shellHelper]), []);

  const goHelper = {
    path: "pkg/helpers_test.go",
    content: 'os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)\n',
  };
  const goTest = { path: "pkg/a_test.go", content: 'exec.Command("git", "commit", "-m", "x")\n' };
  assert.deepEqual(scan([goTest], [goTest, goHelper]), []);
  assert.deepEqual(lines(scan([goTest], [goTest, { ...goHelper, path: "other/h_test.go" }])), [
    "pkg/a_test.go:1",
  ]);

  const plainHelper = { path: "src/repo.mjs", content: "export const env = {};\n" };
  assert.deepEqual(lines(scan([importing], [importing, plainHelper])), ["src/a.test.mjs:2"]);
});

test("commit text that runs no git commit is not flagged", () => {
  const content = [
    "const script = `git commit -m 'awk'`;",
    "const ref = 'refs/remotes/origin/HEAD^{commit}';",
    'git(dir, "commit-tree", tree);',
    "assert.match(out, /commits/);",
  ].join("\n");
  assert.deepEqual(scan([{ path: "src/a.test.mjs", content }]), []);
  assert.deepEqual(
    scan([{ path: "t/run.test.sh", content: 'git commit-tree "$tree"\necho commit\n' }]),
    [],
  );
  assert.deepEqual(scan([{ path: "scripts/release.sh", content: UNSIGNED_SHELL }]), []);
});

test("evaluatePolicyRatchets blocks an unsigned test commit only when the rule is an error", () => {
  const files = [{ path: "evals/p/scaffold.sh", content: UNSIGNED_SHELL }];
  const rules = (findings) => findings.map(({ rule }) => rule);
  const advisory = evaluatePolicyRatchets({ files, baseFiles: [] });
  assert.deepEqual(rules(advisory.blockingFindings), []);
  assert.deepEqual(rules(advisory.advisoryFindings), [HERMETIC_TEST_COMMIT_RULE]);
  const blocking = evaluatePolicyRatchets({
    files,
    baseFiles: [],
    ratchets: { hermeticTestCommits: "error" },
  });
  assert.deepEqual(rules(blocking.blockingFindings), [HERMETIC_TEST_COMMIT_RULE]);

  const autoBlocking = evaluatePolicyRatchets({
    files,
    baseFiles: [],
    mode: "auto",
    ratchets: { mode: "auto", hermeticTestCommits: "error" },
  });
  assert.deepEqual(rules(autoBlocking.blockingFindings), [HERMETIC_TEST_COMMIT_RULE]);
  assert.equal(evaluateHermeticTestCommits(files, "error")[0].actual, 1);
});

test("detects shell git commit after global options with quoted spaces", () => {
  const findings = scan([
    {
      path: "evals/p/scaffold.sh",
      content: [
        'git -C "$tmp/my repo" -c user.name="Test User" commit -qm seed',
        "git -c 'user.email=a b@example.com' commit -m ok",
        'git -C "$tmp/my repo" status # git commit',
      ].join("\n"),
    },
  ]);
  assert.deepEqual(lines(findings), ["evals/p/scaffold.sh:1", "evals/p/scaffold.sh:2"]);
});

test("import cycles do not cause order-dependent false negatives", () => {
  const hermeticLeaf = {
    path: "src/leaf.mjs",
    content: 'export const env = { GIT_CONFIG_GLOBAL: "/dev/null" };\n',
  };
  const a = {
    path: "src/a.test.mjs",
    content: 'import "./b.test.mjs";\ngit(dir, "commit", "-m", "a");\n',
  };
  const b = {
    path: "src/b.test.mjs",
    content: 'import "./a.test.mjs";\nimport "./leaf.mjs";\ngit(dir, "commit", "-m", "b");\n',
  };
  assert.deepEqual(scan([a, b], [a, b, hermeticLeaf]), []);
  assert.deepEqual(scan([b, a], [a, b, hermeticLeaf]), []);
});

test("staged scans resolve imported hermetic helpers from both staged and committed index entries", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, {
    "automation.json": automation({ hermeticTestCommits: "error" }),
    "src/committed-helper.mjs": 'export const env = { GIT_CONFIG_GLOBAL: "/dev/null" };\n',
  });
  writeFiles(rootDir, {
    "src/staged-helper.mjs": 'export const env = { GIT_CONFIG_GLOBAL: "/dev/null" };\n',
    "src/uses-staged.test.mjs":
      'import { env } from "./staged-helper.mjs";\ngit(dir, "commit", "-m", "x", env);\n',
    "src/uses-committed.test.mjs":
      'import { env } from "./committed-helper.mjs";\ngit(dir, "commit", "-m", "x", env);\n',
    "src/unhermetic.test.mjs": 'git(dir, "commit", "-m", "x");\n',
  });
  git(rootDir, "add", "-A");

  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.deepEqual(
    blockingFindings.map(({ rule, file }) => [rule, file]),
    [[HERMETIC_TEST_COMMIT_RULE, "src/unhermetic.test.mjs"]],
  );
});
