import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = ".github/workflows/maintenance-repin-actions-lock.yml";
const { steps } = parse(fs.readFileSync(path.join(ROOT, WORKFLOW), "utf8")).jobs[
  "repin-actions-lock"
];
const publishing = steps.find(({ uses }) => uses?.includes("/publish-sync-pr@"));
const options = JSON.parse(publishing.with["options-json"]);

test("the relock pull request is built from the folder of the checkout", () => {
  const checkout = steps.find(({ uses }) => uses?.startsWith("actions/checkout@"));
  assert.equal(
    options.path,
    checkout.with.path ?? ".",
    `publish-sync-pr reads the prepared tree from .target when options-json has no path, and stops. Fix: set path in ${WORKFLOW} to the folder of the checkout.`,
  );
});

test("the text of the relock pull request passes the pull request convention", () => {
  assert.ok(
    options["body-path"],
    `publish-sync-pr reads .standards-sync-pr-body.md when options-json has no body-path, and stops. Fix: set body-path in ${WORKFLOW}.`,
  );
  const body = fs.readFileSync(path.join(ROOT, options["body-path"]), "utf8");
  const { title, body: rules } = JSON.parse(
    fs.readFileSync(path.join(ROOT, "components/pr-convention-policy/policy.json"), "utf8"),
  );
  assert.ok(title.allowedTypes.includes(options.title.split(/[(!:]/u)[0]), options.title);
  const sections = [...rules.requiredSections, ...rules.optionalSections];
  for (const [, heading] of body.matchAll(/^## (.+)$/gmu)) {
    assert.ok(sections.includes(heading), heading);
  }
  for (const section of rules.requiredSections) {
    assert.match(body, new RegExp(`^## ${section}\n\n[^#\\s]`, "mu"));
  }
});
