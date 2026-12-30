import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import contract from "../../../components/issue-body-contract/contract.json" with { type: "json" };
import { renderIssueBody as renderPrivateFleetBody } from "../fleet-audit/private-audit.ts";
import {
  renderPrivateIssueBody as renderPrivateScheduledBody,
  renderIssueBody as renderScheduledBody,
} from "../scheduled-workflows/report-format.ts";

const RUN = "https://github.com/melodic-software/standards/actions/runs/1";
const PUBLIC_PROGRAM = path.join(import.meta.dirname, "../fleet-audit/public-issue-body.ts");

const BODIES = {
  "scheduled workflows": renderScheduledBody(["| row |"], RUN),
  "scheduled workflows, private": renderPrivateScheduledBody(["| row |"], RUN),
  // A heading inside the findings is quoted text, not a section.
  "fleet audit, private": renderPrivateFleetBody("app", ["Check action pins"], "## quoted", RUN),
  "fleet audit, public": execFileSync(
    process.execPath,
    [PUBLIC_PROGRAM, "<!-- marker -->", "melodic-software/app", "Check action pins", RUN],
    { encoding: "utf8" },
  ),
};

function sectionsOf(body: string): Map<string, string> {
  const unquoted = body.replaceAll(/^```.*\n[\s\S]*?^```$/gmu, "(code)");
  const levels = contract.headingLevels.map((level) => "#".repeat(level)).join("|");
  const parts = unquoted.split(/^(#{1,6} .*)$/mu).slice(1);
  const sections = new Map<string, string>();
  for (let index = 0; index < parts.length; index += 2) {
    const match = new RegExp(`^(?:${levels}) (.+)$`, "u").exec(parts[index] ?? "");
    assert.ok(match, `heading level outside the contract: ${parts[index] ?? ""}`);
    const title = (match[1] ?? "").trim();
    assert.ok(!sections.has(title), `repeated section: ${title}`);
    sections.set(title, (parts[index + 1] ?? "").trim());
  }
  return sections;
}

function assertBugBody(body: string): void {
  const bug = contract.types.bug.sections.map(
    (key) => contract.sections[key as keyof typeof contract.sections],
  );
  const sections = sectionsOf(body);
  for (const { heading, requiredFrom } of bug) {
    if (requiredFrom === "filing" || requiredFrom === "ready") {
      assert.ok(sections.get(heading), `required section missing or empty: ${heading}`);
    }
  }
  const defined = new Set(bug.map(({ heading }) => heading));
  for (const [title, text] of sections) {
    assert.ok(defined.has(title), `section not in the contract: ${title}`);
    assert.ok(text, `empty section: ${title}`);
  }
}

for (const [name, body] of Object.entries(BODIES)) {
  test(`the ${name} issue follows the issue-body contract for a bug`, () => {
    assertBugBody(body);
  });
}
