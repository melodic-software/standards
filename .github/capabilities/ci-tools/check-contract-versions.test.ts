import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { after, test } from "node:test";

import { finishTemplate } from "./check-contract-versions.ts";

const POLICY = "components/pr-convention-policy/policy.json";
const TEMPLATE = "components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md";
const CONTRACT_CHECK = ".github/actions/pr-require-checks/check-contract/run.sh";
const CALLER = ".github/workflows/pr-check-contract.yml";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "check-contract-versions-"));
after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const identity = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com"];
  const settings = [...identity, "-c", "commit.gpgsign=false"];
  return execFileSync("git", [...settings, ...args], { cwd, encoding: "utf8", stdio: "pipe" });
}

function commitFiles(directory: string, files: Readonly<Record<string, string>>): string {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(directory, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  git(directory, "init", "--quiet", "--initial-branch=main");
  git(directory, "add", "--all");
  git(directory, "commit", "--quiet", "--allow-empty", "--message=fixture");
  return git(directory, "rev-parse", "HEAD").trim();
}

const standInCheck = (listRequired: string): string => `set -euo pipefail
answer="$(gh api graphql)"
body="$(jq -r .data.repository.pullRequest.body <<<"$answer")"
linkage=pass
while IFS= read -r section; do
  content="$(awk -v heading="## $section" '/^## /{ on = ($0 == heading); next } on' <<<"$body" | sed 's/<!--.*-->//; s/^\\*\\*.*:\\*\\* *$//')"
  if [[ -z "\${content//[[:space:]]/}" ]]; then
    echo "::error::Missing a \\"## $section\\" section."
    linkage=fail
  fi
done < <(${listRequired})
echo "linkage=$linkage" >>"$GITHUB_OUTPUT"
[[ "$linkage" == pass ]]
`;
const READS_TEMPLATE = standInCheck(
  `jq -r '.data.repository.pullRequestTemplates[0].body' <<<"$answer" | sed '/^<!--$/,/^-->$/d' | sed -n 's/^## //p'`,
);
const READS_POLICY = standInCheck(
  `jq -r '.body.requiredSections[]' "$STANDARDS_DIR/$STANDARDS_REF/${POLICY}"`,
);

const callAt = (ref: string): string => `on: pull_request
jobs:
  pr-check-contract:
    runs-on: ubuntu-slim
    steps:
      - uses: melodic-software/ci-workflows/.github/actions/pr-require-checks/check-pr-contract@${ref}
`;

const remotes = path.join(work, "remotes");
const remote = (name: string): string => path.join(remotes, `melodic-software/${name}.git`);
const ciWorkflows = remote("ci-workflows");
const addVersion = (ref: string, script: string): string => {
  const commit = commitFiles(ciWorkflows, { [CONTRACT_CHECK]: script });
  git(ciWorkflows, "tag", ref);
  return commit;
};
const olderVersion = addVersion("older", READS_TEMPLATE);
const brokenVersion = addVersion("broken", "exit 1\n");
const strictVersion = addVersion(
  "strict",
  `jq -e '.schemaVersion == null' "$STANDARDS_DIR/$STANDARDS_REF/${POLICY}" >/dev/null || exit 1
${READS_POLICY}`,
);
const currentVersion = addVersion("v1", READS_POLICY);

interface Rules {
  readonly template: string;
  readonly requiredSections: readonly string[];
}

const writeRules = ({ template, requiredSections }: Rules): Record<string, string> => ({
  [TEMPLATE]: template,
  [POLICY]: JSON.stringify({ body: { requiredSections } }),
});

const RULES_BEFORE_2446: Rules = {
  template: `<!--
Closes #<issue> | Refs: #<issue> | No related issue: <reason>
-->

## Summary

<!-- What changes and why. -->

## Fix

<!-- The concrete change. Accepted alias: ## Changes. -->

## Verification

<!-- Commands and results. -->

<!--
Optional sections:
## Not verified: Include only when a check could not run.
-->
`,
  requiredSections: ["Summary", "Fix", "Verification"],
};
const RULES_OF_2446: Rules = {
  template: `<!--
Comments are instructions.
-->

## Summary

**What changed:** <!-- In a few sentences. -->
**Why:**

## Verification

<!-- One table row per acceptance criterion. -->

## Risk

**Blast radius:** <!-- What might go wrong. -->

<!-- Closes #N, for each issue that this is meant to complete. -->
`,
  requiredSections: ["Summary", "Verification"],
};

function check(
  before: Rules,
  change: Readonly<Record<string, string>>,
  caller: string = callAt("v1"),
) {
  const root = fs.mkdtempSync(path.join(work, "case-"));
  const standards = path.join(root, "standards");
  commitFiles(standards, { ...writeRules(before), [CALLER]: caller });
  git(standards, "update-ref", "refs/remotes/origin/main", "HEAD");
  commitFiles(standards, change);
  const script = path.join(import.meta.dirname, "check-contract-versions.ts");
  return spawnSync(process.execPath, [script], {
    cwd: standards,
    encoding: "utf8",
    env: {
      ...process.env,
      BASE_REF: "refs/heads/main",
      GITHUB_REPOSITORY: "melodic-software/standards",
      GITHUB_REPOSITORY_OWNER: "melodic-software",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${remotes}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
      RUNNER_TEMP: root,
    },
  });
}

test("the change of 2027-01-01 fails and names the version that breaks and who uses it", () => {
  const { status, stdout, stderr } = check(
    RULES_BEFORE_2446,
    writeRules(RULES_OF_2446),
    callAt("older"),
  );
  assert.equal(status, 1, stderr);
  const errors = stdout.split("\n").filter((line) => line.startsWith("::error"));
  assert.equal(errors.length, 1, stdout);
  const [error = ""] = errors;
  const users = "each repository with the synced caller";
  assert.ok(error.includes(`@${olderVersion}, used in ${users}, gives`), error);
  assert.match(error, /new form, before the sync of the template \(fail, expected pass\)/u);
  assert.match(error, /form before, after the sync of the template \(fail, expected pass\)/u);
  assert.match(stdout, /: :error: :Missing a "## Fix" section\./u);
  const own = `PR Check Contract ${currentVersion}, used in melodic-software/ci-workflows\n`;
  assert.ok(stdout.includes(own), stdout);
});

test("a change that every version accepts passes, and each version runs the three texts", () => {
  const template = RULES_OF_2446.template.replace("In a few sentences.", "In two sentences.");
  const { status, stdout, stderr } = check(
    RULES_OF_2446,
    { [TEMPLATE]: template },
    callAt("older"),
  );
  assert.equal(status, 0, stdout + stderr);
  assert.equal(stdout.match(/^the finished text in the new form, .*: pass,/gmu)?.length, 4);
  assert.equal(stdout.match(/^the finished text in the form before, .*: pass,/gmu)?.length, 4);
  assert.equal(stdout.match(/^the untouched template, .*: fail,/gmu)?.length, 4);
});

test("two references to one version run its texts once and name both users", () => {
  const template = RULES_OF_2446.template.replace("In a few sentences.", "In two sentences.");
  const { status, stdout, stderr } = check(RULES_OF_2446, { [TEMPLATE]: template });
  assert.equal(status, 0, stdout + stderr);
  const users = "each repository with the synced caller and melodic-software/ci-workflows";
  assert.ok(stdout.startsWith(`PR Check Contract ${currentVersion}, used in ${users}\n`), stdout);
  assert.equal(stdout.match(/^the untouched template, .*: fail,/gmu)?.length, 2);
});

test("rules that let the untouched template pass fail", () => {
  const { status, stdout, stderr } = check(
    RULES_OF_2446,
    writeRules({ ...RULES_OF_2446, requiredSections: [] }),
  );
  assert.equal(status, 1, stderr);
  assert.match(
    stdout,
    /^::error .*melodic-software\/ci-workflows, gives .* the untouched template, before and after the sync of the template \(pass, expected fail\)/mu,
  );
});

test("a version that gives no verdict with the rules before is not blamed on this change", () => {
  const { status, stdout, stderr } = check(
    RULES_BEFORE_2446,
    writeRules(RULES_OF_2446),
    callAt("broken"),
  );
  assert.equal(status, 1, stderr);
  const errors = stdout.split("\n").filter((line) => line.startsWith("::error"));
  assert.equal(errors.length, 1, stdout);
  assert.ok(
    errors[0]?.includes(
      `@${brokenVersion}, used in each repository with the synced caller, gives no verdict`,
    ),
    stdout,
  );
  assert.match(errors[0] ?? "", /says nothing about the rules\. Fix: re-run this job/u);
});

const TOO_STRICT: Rules = {
  ...RULES_OF_2446,
  requiredSections: [...RULES_OF_2446.requiredSections, "Fix"],
};

test("a change that repairs rules which refused every finished text passes", () => {
  const { status, stdout, stderr } = check(TOO_STRICT, writeRules(RULES_OF_2446));
  assert.equal(status, 0, stdout + stderr);
});

test("a text that was refused before this change is not blamed on it", () => {
  const template = RULES_OF_2446.template.replace("In a few sentences.", "In two sentences.");
  const { status, stdout, stderr } = check(TOO_STRICT, { [TEMPLATE]: template });
  assert.equal(status, 1, stderr);
  assert.match(
    stdout,
    /^::error .*It already refused a finished text with the rules before this change, so this change is not the cause\./mu,
  );
});

test("a change of the manifest that leads to the rules runs every version", () => {
  const { status, stdout, stderr } = check(RULES_OF_2446, {
    "components/preflight-providers/manifest.json": "{}",
  });
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /^the untouched template, .*: fail, expected fail$/mu);
});

test("rules that a version cannot read fail as a fault of this change", () => {
  const policy = { schemaVersion: 3, body: { requiredSections: RULES_OF_2446.requiredSections } };
  const { status, stdout, stderr } = check(
    RULES_OF_2446,
    { [POLICY]: JSON.stringify(policy) },
    callAt("strict"),
  );
  assert.equal(status, 1, stderr);
  assert.ok(stdout.includes(`@${strictVersion}, used in each repository`), stdout);
  assert.match(
    stdout,
    /^::error title=Callers::With the rules of this change, .*the untouched template, .* \(no result, expected fail\)/mu,
  );
});

test("a failed read of a version is not reported as a refused text", () => {
  const { status, stdout, stderr } = check(
    RULES_BEFORE_2446,
    writeRules(RULES_OF_2446),
    callAt("deleted-branch"),
  );
  assert.equal(status, 1, stderr);
  assert.ok(stdout.includes("deleted-branch"), stdout);
  const errors = stdout.split("\n").filter((line) => line.startsWith("::error"));
  assert.equal(errors.length, 1, stdout);
  assert.match(errors[0] ?? "", /Could not read the versions .* Fix: re-run this job/u);
  assert.doesNotMatch(stdout, /expected (?:pass|fail)/u);
});

test("a finished text holds no comment, not even one that the removal would put together", () => {
  const finished = finishTemplate("## Summary\n\n<!-<!-- a -->- b -->\n\n## Risk\n\n<!-- open");
  assert.doesNotMatch(finished, /<!--/u);
  assert.match(finished, /^## Summary\n\nDone\.$/mu);
});

test("no caller of the check is an error, because the check would prove nothing", () => {
  const { status, stdout, stderr } = check(
    RULES_BEFORE_2446,
    writeRules(RULES_OF_2446),
    "on: pull_request\njobs: {}\n",
  );
  assert.equal(status, 1, stderr);
  assert.match(stdout, /^::error title=Callers::No workflow of this repository calls PR Check/mu);
});

test("a change that touches neither the rules nor the template runs nothing", () => {
  const { status, stdout, stderr } = check(RULES_OF_2446, { "README.md": "new" });
  assert.equal(status, 0, stderr);
  assert.equal(stdout, "");
});
