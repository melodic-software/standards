import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { loadManifest } from "./provider.mjs";

const README = "components/preflight-providers/README.md";
const CHECK_TABLE = {
  heading: "Registered checks",
  pattern: /^\| `(?<id>[^`\r\n]+)` \|/gmu,
  label: "table",
  entry: "row",
  prefix: (id) => `| \`${id}\` |`,
  falseFix: "registering a check that has no engine",
};
const POLICY_LIST = {
  heading: "Policies for the built-in checks",
  pattern: /^- `(?<id>[^`\r\n]+)`:/gmu,
  label: "policy list",
  entry: "bullet",
  prefix: (id) => `- \`${id}\`:`,
  falseFix: "registering a policy that has no file",
};
const POLICY_HEADING = new RegExp(`^## ${POLICY_LIST.heading}$`, "mu");
const NEXT_HEADING = /^## /mu;

const readme = readFileSync(path.join(import.meta.dirname, "README.md"), "utf8");
const { providers, checkPolicies } = await loadManifest();

function policySection(text) {
  const [, body = ""] = text.split(POLICY_HEADING);
  const [section] = body.split(NEXT_HEADING);
  return section;
}

function findParityProblems(ids, text, { pattern, heading, label, entry, prefix, falseFix }) {
  const documented = [...text.matchAll(pattern)].map(({ groups }) => groups.id);
  const missing = ids
    .filter((id) => !documented.includes(id))
    .map(
      (id) =>
        `${README}: manifest.json registers ${id}, but no ${entry} names it. Fix: add a "${heading}" ${entry} that starts with "${prefix(id)}". Not a fix: removing ${id} from manifest.json.`,
    );
  const unregistered = documented
    .filter((id) => !ids.includes(id))
    .map(
      (id) =>
        `${README}: the ${label} names ${id}, but manifest.json does not register it. Fix: delete the ${entry}, or correct its ID to the one in manifest.json. Not a fix: ${falseFix}.`,
    );
  const repeated = documented
    .filter((id, index) => documented.indexOf(id) !== index)
    .map(
      (id) =>
        `${README}: the ${label} names ${id} more than once. Fix: keep one ${entry} for it. Not a fix: deleting every ${entry} for ${id}.`,
    );
  return [...missing, ...unregistered, ...repeated];
}

test("the README names every check that manifest.json registers, and no other", () => {
  const registered = providers.map(({ id }) => id);
  const problems = findParityProblems(registered, readme, CHECK_TABLE);
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("the README names every built-in policy in manifest.json checkPolicies, and no other", () => {
  const policies = Object.keys(checkPolicies);
  const problems = findParityProblems(policies, policySection(readme), POLICY_LIST);
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("only bullets under the built-in policies heading count toward parity", () => {
  const text = [
    "- `before`: unrelated",
    "## Policies for the built-in checks",
    "- `alpha`: shared policy",
    "## Usage",
    "- `after`: unrelated",
  ].join("\n");
  assert.deepEqual(findParityProblems(["alpha"], policySection(text), POLICY_LIST), []);
});

const FIXTURE_IDS = ["alpha", "beta"];
for (const format of [CHECK_TABLE, POLICY_LIST]) {
  const { label, entry, prefix } = format;
  for (const { name, ids, problem } of [
    {
      name: `a missing ${entry}`,
      ids: ["alpha"],
      problem: `manifest.json registers beta, but no ${entry} names it. Fix: `,
    },
    {
      name: `a ${entry} with an unregistered ID`,
      ids: [...FIXTURE_IDS, "retired"],
      problem: `the ${label} names retired, but manifest.json does not register it. Fix: `,
    },
    {
      name: `a repeated ${entry}`,
      ids: [...FIXTURE_IDS, "beta"],
      problem: `the ${label} names beta more than once. Fix: `,
    },
  ]) {
    test(`rejects ${name}`, () => {
      const text = ids.map((id) => `${prefix(id)} description`).join("\n");
      const problems = findParityProblems(FIXTURE_IDS, text, format);
      assert.equal(problems.length, 1, problems.join("\n"));
      assert.ok(problems[0].includes(problem), problems[0]);
      assert.match(problems[0], /Not a fix: /u);
    });
  }
}
