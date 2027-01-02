import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { parse as parseYaml } from "yaml";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join(import.meta.dirname, "audit-fleet.ts");
const FINDING = "planted finding text";
const FINDING_FILE = "planted-path.yml";
const PRIVATE_TEXT = /planted|secret-app/u;
const FINDING_STUB = `printf '[{"ident":"artipacked","desc":"${FINDING}","determinations":{"severity":"High"},"locations":[{"symbolic":{"kind":"Primary","annotation":"${FINDING}","key":{"Local":{"verbatim_path":"${FINDING_FILE}"}}},"concrete":{"location":{"start_point":{"row":0,"column":0}},"feature":"${FINDING}"}}]}]'; exit 13`;
const DEPENDABOT = `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule: { interval: weekly }
    cooldown: { default-days: 7, semver-major-days: 7 }
    groups: { all: { patterns: ["*"] } }
`;

function runAudit(
  t: TestContext,
  command: string,
  stubs: { gh?: string[]; zizmor?: string; pins?: string },
  env: NodeJS.ProcessEnv,
) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "private-audit-test-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const inScratch = (name: string) => path.join(scratch, name);
  const writeStub = (name: string, lines: readonly string[]) => {
    fs.mkdirSync(inScratch("bin"), { recursive: true });
    fs.writeFileSync(inScratch(`bin/${name}`), ["#!/bin/sh", ...lines, ""].join("\n"), {
      mode: 0o755,
    });
  };
  writeStub("gh", [
    ...(stubs.gh ?? []),
    'if [ "$1" = repo ]; then',
    `  mkdir -p "$4/.github/workflows" && printf "%s" "$WORKFLOW_TEXT" >"$4/.github/workflows/${FINDING_FILE}"`,
    '  printf "%s" "$DEPENDABOT_TEXT" >"$4/.github/dependabot.yml"; exit',
    "fi",
    'case "$*" in',
    `  *graphql*) echo '{"data":{"repository":{"object":{"oid":"1"}}}}' ;;`,
    '  *"--method POST"*) cat >"$SCRATCH/issue"; echo "{}" ;;',
    "  *) echo '[[]]' ;;",
    "esac",
  ]);
  writeStub("zizmor", [
    'if [ -z "$GH_TOKEN" ] && env | grep -q "^GH_TOKEN="; then echo "empty token" >&2; exit 2; fi',
    'case " $* " in *" --offline "*)',
    stubs.pins ?? "echo '[]'",
    "exit 0 ;; esac",
    stubs.zizmor ?? "echo '[]'",
  ]);
  const temp = inScratch("runner-temp");
  fs.mkdirSync(temp);
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, command], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${inScratch("bin")}:${process.env.PATH ?? ""}`,
      SCRATCH: scratch,
      DEPENDABOT_TEXT: DEPENDABOT,
      WORKFLOW_TEXT: "",
      GH_TOKEN: "token",
      GITHUB_OUTPUT: inScratch("output"),
      GITHUB_STEP_SUMMARY: inScratch("summary"),
      ISSUE_AUTHOR: "app[bot]",
      PRIVATE_REPOSITORIES: "secret-app",
      RUNNER_TEMP: temp,
      ZIZMOR: inScratch("bin/zizmor"),
      ...env,
    },
  });
  const read = (name: string) =>
    fs.existsSync(inScratch(name)) ? fs.readFileSync(inScratch(name), "utf8") : "";
  const publicText = [stdout, stderr, read("output"), read("summary"), ...fs.readdirSync(temp)];
  return { status, stdout, publicText: publicText.join("\n"), issue: read("issue") };
}

test("a finding in a private repository reaches its issue, and neither the log, an output nor a file", (t) => {
  const run = runAudit(t, "private", { zizmor: FINDING_STUB }, {});
  assert.equal(run.status, 1, run.publicText);
  assert.match(run.publicText, /with findings: 1\n/u);
  assert.doesNotMatch(run.publicText, PRIVATE_TEXT);
  const { body } = JSON.parse(run.issue) as { body: string };
  assert.ok(body.includes(FINDING), body);
  assert.ok(body.includes(`(${FINDING_FILE}:1)`), body);
  assert.match(body, /found findings in: Audit with zizmor\./u);
});

test("a private repository that cannot be audited fails the run without its name or the error text", (t) => {
  for (const stubs of [
    { gh: ['if [ "$1" = repo ]; then echo "planted: cannot clone $3" >&2; exit 1; fi'] },
    { zizmor: 'echo "planted tool error in secret-app" >&2; exit 1' },
  ]) {
    const run = runAudit(t, "private", stubs, {});
    assert.equal(run.status, 1, run.publicText);
    assert.match(run.stdout, /::error::.+ is incomplete\. not audited: 1 .+Fix: /u);
    assert.doesNotMatch(run.publicText, PRIVATE_TEXT);
    assert.equal(run.issue, "");
  }
});

test("the issue says why the Dependabot settings of a private repository cannot be read", (t) => {
  const run = runAudit(t, "private", {}, { DEPENDABOT_TEXT: "planted: [" });
  assert.equal(run.status, 1, run.publicText);
  assert.doesNotMatch(run.publicText, PRIVATE_TEXT);
  assert.match(run.issue, /unreadable-settings: .+not valid YAML/u);
});

const PRIVATE_CALLER = `jobs: { a: { steps: [{ uses: "melodic-software/secret-app/planted-action@v1" }] } }`;
const NESTED_FILE = "melodic-software/secret-app@v1/planted-action/action.yml";

test("an unpinned nested action of a private repository reaches only its issue, read with the private token", (t) => {
  const answer = JSON.stringify({ data: { repository: { object: { text: "name: planted" } } } });
  const run = runAudit(
    t,
    "private",
    {
      gh: [
        'case "$GH_TOKEN $*" in',
        `  "token "*expression=v1:planted-action/action.yml*) echo '${answer}'; exit ;;`,
        '  *expression=v1:*) echo "planted: secret-app not found" >&2; exit 1 ;;',
        "esac",
      ],
      pins: `for last in "$@"; do :; done; case "$*" in *called-actions*) printf '[{"ident":"unpinned-uses","locations":[{"symbolic":{"kind":"Primary","key":{"Local":{"verbatim_path":"%s"}}},"concrete":{"location":{"start_point":{"row":0}},"feature":"planted/nested@v1"}}]}]' "$(find "$last" -name action.yml)"; exit 14 ;; *) echo "[]" ;; esac`,
    },
    { PUBLIC_TOKEN: "public", WORKFLOW_TEXT: PRIVATE_CALLER },
  );
  assert.equal(run.status, 1, run.publicText);
  assert.match(run.publicText, /with findings: 1\n/u);
  assert.doesNotMatch(run.publicText, PRIVATE_TEXT);
  const { body } = JSON.parse(run.issue) as { body: string };
  assert.match(body, /found findings in: Check nested actions\./u);
  assert.ok(body.includes(`UNPINNED: secret-app: ${NESTED_FILE}:1: planted/nested@v1`), body);
});

test("a nested action with a published advisory is reported, whatever else zizmor finds in the called action", (t) => {
  const answer = JSON.stringify({ data: { repository: { object: { text: "name: planted" } } } });
  const finding = (ident: string) =>
    `{"ident":"${ident}","locations":[{"symbolic":{"kind":"Primary","annotation":"GHSA-planted","key":{"Local":{"verbatim_path":"%s"}}},"concrete":{"location":{"start_point":{"row":5}},"feature":"uses: planted/nested@v1"}}]}`;
  const auditNested = (...idents: string[]) =>
    runAudit(
      t,
      "private",
      {
        gh: [
          `case "$*" in *expression=v1:planted-action/action.yml*) echo '${answer}'; exit ;; esac`,
        ],
        zizmor: `for last in "$@"; do :; done; case "$last" in *called-actions*) file=$(find "$last" -name action.yml); printf '[${idents.map(finding).join(",")}]' ${idents.map(() => '"$file"').join(" ")}; exit 14 ;; *) echo "[]" ;; esac`,
      },
      { PUBLIC_TOKEN: "public", WORKFLOW_TEXT: PRIVATE_CALLER },
    );
  const run = auditNested("template-injection", "known-vulnerable-actions");
  assert.equal(run.status, 1, run.publicText);
  assert.doesNotMatch(run.publicText, PRIVATE_TEXT);
  const { body } = JSON.parse(run.issue) as { body: string };
  assert.match(body, /found findings in: Check nested actions\./u);
  const line = `VULNERABLE: secret-app: ${NESTED_FILE}:6: uses: planted/nested@v1 (GHSA-planted)`;
  assert.equal(body.split("GHSA-planted").length, 2, body);
  assert.ok(body.includes(line), body);

  const other = auditNested("template-injection");
  assert.equal(other.status, 0, other.publicText);
});

test("a called action that cannot be read fails the private audit without its name", (t) => {
  const gh = ['case "$*" in *expression=v1:*) echo "planted: HTTP 502" >&2; exit 1 ;; esac'];
  const run = runAudit(t, "private", { gh }, { WORKFLOW_TEXT: PRIVATE_CALLER });
  assert.equal(run.status, 1, run.publicText);
  assert.match(run.stdout, /is incomplete\. not audited: 1 \(HTTP 502\)/u);
  assert.doesNotMatch(run.publicText, PRIVATE_TEXT);
  assert.equal(run.issue, "");
});

test("a private repository without findings passes and gets no issue", (t) => {
  const run = runAudit(t, "private", {}, {});
  assert.equal(run.status, 0, run.publicText);
  assert.match(run.stdout, /audited: 1 of 1\n- with findings: 0\n/u);
  assert.equal(run.issue, "");
});

test("collect keeps private repositories out of its outputs and counts those that are no sync target", (t) => {
  const run = runAudit(
    t,
    "collect",
    {
      gh: [
        'case "$*" in',
        `  *type=public*) echo '{"name":"standards","defaultBranch":"main","sandbox":false}'; exit ;;`,
        `  *installation*) echo '{"name":"standards","private":false}'; echo '{"name":"secret-app","private":true}'; exit ;;`,
        "esac",
      ],
    },
    { APP_TOKEN: "token", PUBLIC_TOKEN: "token" },
  );
  assert.equal(run.status, 0, run.publicText);
  assert.match(run.publicText, /^batch-count=1$/mu);
  assert.match(run.publicText, /^unlisted-private=1$/mu);
  assert.doesNotMatch(run.publicText, PRIVATE_TEXT);
});

test("the private job of maintenance-audit-fleet.yml keeps no output, artifact or cache", () => {
  const file = ".github/workflows/maintenance-audit-fleet.yml";
  const { jobs } = parseYaml(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
  const job = jobs["audit-private-repositories"];
  const uses = (job.steps as { uses?: string }[]).map((step) => step.uses ?? "");
  assert.equal(job.outputs, undefined);
  assert.deepEqual(
    uses.filter((action) => /^actions\/(?:upload-artifact|cache)/u.test(action)),
    [],
  );
});
