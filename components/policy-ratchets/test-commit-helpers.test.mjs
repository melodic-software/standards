import assert from "node:assert/strict";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { collectReachableHelpers } from "./lib/test-commit-helpers.mjs";
import { HERMETIC_TEST_COMMIT_RULE } from "./lib/test-commits.mjs";
import {
  automation,
  commitFiles,
  git,
  removeObject,
  useRepository,
  writeFiles,
} from "./test-repository.mjs";

const COMMIT = 'git(dir, "commit", "-m", "x");\n';
const ISOLATED = 'export const env = { GIT_CONFIG_GLOBAL: "/dev/null" };\n';

test("reads each file that a test reaches once and stops at one that isolates git", () => {
  const tree = new Map([
    ["src/first.mjs", 'import "./second.mjs";\nimport "./shared.mjs";\n'],
    ["src/second.mjs", 'import "./shared.mjs";\nimport "./first.mjs";\n'],
    ["src/shared.mjs", `import "./behind.mjs";\n${ISOLATED}`],
    ["src/behind.mjs", ""],
    ["src/unrelated.mjs", ""],
  ]);
  const reads = [];
  const helpers = collectReachableHelpers(
    [{ path: "src/a.test.mjs", content: `import "./first.mjs";\n${COMMIT}` }],
    tree,
    (paths) => {
      reads.push(paths);
      return paths.map((path) => ({ path, content: tree.get(path) }));
    },
  );
  assert.deepEqual(reads, [["src/first.mjs"], ["src/second.mjs", "src/shared.mjs"]]);
  assert.deepEqual(
    helpers.map(({ path }) => path),
    ["src/first.mjs", "src/second.mjs", "src/shared.mjs"],
  );
});

test("--staged finds a helper behind another one without reading unrelated files", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, {
    "automation.json": automation({ hermeticTestCommits: "error" }),
    "src/outer.mjs": 'export { env } from "./inner.mjs";\n',
    "src/inner.mjs": ISOLATED,
    "src/unrelated.mjs": "export const unrelated = 1;\n",
  });
  removeObject(rootDir, "HEAD:src/unrelated.mjs");
  writeFiles(rootDir, {
    "src/isolated.test.mjs": `import { env } from "./outer.mjs";\n${COMMIT}`,
    "src/unsigned.test.mjs": COMMIT,
  });
  git(rootDir, "add", "src/isolated.test.mjs", "src/unsigned.test.mjs");

  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.deepEqual(
    blockingFindings.map(({ rule, file }) => [rule, file]),
    [[HERMETIC_TEST_COMMIT_RULE, "src/unsigned.test.mjs"]],
  );
});

test("--staged in auto mode compares with what the helpers held in HEAD", (t) => {
  const { rootDir } = useRepository(t);
  const test = `import "./helper.mjs";\n${COMMIT}`;
  commitFiles(rootDir, {
    "automation.json": automation({ mode: "auto", hermeticTestCommits: "error" }),
    "src/helper.mjs": "export const env = {};\n",
    "src/old.test.mjs": test,
  });
  writeFiles(rootDir, { "src/old.test.mjs": `${test}\n` });
  git(rootDir, "add", "-A");
  assert.equal(runPolicyRatchets({ rootDir, staged: true }).ok, true);

  commitFiles(rootDir, { "src/helper.mjs": ISOLATED });
  writeFiles(rootDir, { "src/helper.mjs": "export const env = {};\n", "src/old.test.mjs": test });
  git(rootDir, "add", "-A");
  assert.equal(runPolicyRatchets({ rootDir, staged: true }).ok, false);
});

test("--staged in a merge looks up the helpers of each parent in its own tree", (t) => {
  const { rootDir } = useRepository(t);
  const isolatedTest = `import "./outer.mjs";\n${COMMIT}`;
  commitFiles(rootDir, {
    "automation.json": automation({ mode: "auto", hermeticTestCommits: "error" }),
    "src/outer.mjs": 'export { env } from "./inner.mjs";\n',
    "src/inner.mjs": ISOLATED,
    "src/sample.test.mjs": COMMIT,
  });
  git(rootDir, "checkout", "-q", "-b", "incoming");
  commitFiles(rootDir, { "src/sample.test.mjs": isolatedTest });
  git(rootDir, "checkout", "-q", "main");
  git(rootDir, "rm", "-q", "src/outer.mjs");
  commitFiles(rootDir, { "src/sample.test.mjs": `${ISOLATED}${COMMIT}` });
  assert.throws(() => git(rootDir, "merge", "incoming"));
  writeFiles(rootDir, { "src/sample.test.mjs": `// merged\n${COMMIT}` });
  git(rootDir, "add", "-A");

  const { blockingFindings } = runPolicyRatchets({ rootDir, staged: true });
  assert.deepEqual(
    blockingFindings.map(({ rule, file }) => [rule, file]),
    [[HERMETIC_TEST_COMMIT_RULE, "src/sample.test.mjs"]],
  );
});
