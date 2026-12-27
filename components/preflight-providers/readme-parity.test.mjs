import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { loadManifest } from "./provider.mjs";

const README = "components/preflight-providers/README.md";
const CHECK_ROW = /^\| `(?<id>[^`]+)` \|/gmu;

const readme = readFileSync(path.join(import.meta.dirname, "README.md"), "utf8");
const { providers } = await loadManifest();
const registered = providers.map(({ id }) => id);

function findParityProblems(ids, text) {
  const documented = [...text.matchAll(CHECK_ROW)].map(({ groups }) => groups.id);
  const missing = ids
    .filter((id) => !documented.includes(id))
    .map(
      (id) =>
        `${README}: manifest.json registers ${id}, but no table row names it. Fix: add a "Registered checks" row that starts with "| \`${id}\` |". Not a fix: removing the check from manifest.json.`,
    );
  const unregistered = documented
    .filter((id) => !ids.includes(id))
    .map(
      (id) =>
        `${README}: the table names ${id}, but manifest.json does not register it. Fix: delete the row, or correct its ID to the one in manifest.json. Not a fix: registering a check that has no engine.`,
    );
  const repeated = documented
    .filter((id, index) => documented.indexOf(id) !== index)
    .map((id) => `${README}: the table names ${id} more than once. Fix: keep one row for it.`);
  return [...missing, ...unregistered, ...repeated];
}

test("the README names every check that manifest.json registers, and no other", () => {
  const problems = findParityProblems(registered, readme);
  assert.deepEqual(problems, [], problems.join("\n"));
});

for (const { name, ids, problem } of [
  {
    name: "a registered check with no row",
    ids: ["alpha"],
    problem: "manifest.json registers beta, but no table row names it. Fix: ",
  },
  {
    name: "a row whose check is not registered",
    ids: ["alpha", "beta", "retired"],
    problem: "the table names retired, but manifest.json does not register it. Fix: ",
  },
  {
    name: "a repeated row",
    ids: ["alpha", "beta", "beta"],
    problem: "the table names beta more than once. Fix: ",
  },
]) {
  test(`rejects ${name}`, () => {
    const table = ids.map((id) => `| \`${id}\` | engine |`).join("\n");
    const problems = findParityProblems(["alpha", "beta"], table);
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.ok(problems[0].includes(problem), problems[0]);
  });
}
