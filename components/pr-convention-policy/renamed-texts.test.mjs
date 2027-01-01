import assert from "node:assert/strict";
import { test } from "node:test";

import { renderFleetAuditIssueBody } from "../../.github/capabilities/fleet-audit/report-format.ts";
import { renderIssueBody } from "../../.github/capabilities/scheduled-workflows/report-format.ts";
import { validateContract } from "../issue-body-contract/issue-body.mts";
import { renderAll as renderIssueTemplates } from "../issue-body-contract/issue-templates.mjs";
import { loadInputs, renderAll, validateInputs } from "./contract-docs.mjs";

const { policy, contract, issueFields } = await loadInputs();

test("a renamed heading, label and state reach every text without a change in code", () => {
  const renames = {
    "Actual behavior": "Observed result",
    "Decision log": "Record of choices",
    "Alternatives considered": "Options we rejected",
    "Root cause": "Proven origin",
    "Blast radius": "Reach of a failure",
    Unknown: "Not available",
    "None known": "Nothing found",
  };
  const rename = (rules) =>
    JSON.parse(
      Object.entries(renames).reduce(
        (text, [from, to]) => text.replaceAll(from, to),
        JSON.stringify(rules),
      ),
    );
  const render = (rules, types) => {
    const { states } = rules;
    const audit = { contract: types, states, runUrl: "https://example.com/run" };
    return {
      ...renderAll(rules, types, issueFields),
      ...renderIssueTemplates(types),
      fleetAudit: renderFleetAuditIssueBody({
        ...audit,
        visibility: "public",
        repository: "acme/widget",
        failedChecks: ["Check action pins"],
      }),
      scheduledAudit: renderIssueBody({ ...audit, visibility: "public", rows: [] }),
    };
  };
  const renamedPolicy = rename(policy);
  const renamedContract = rename(contract);
  assert.deepEqual(validateInputs(renamedPolicy, renamedContract), []);
  assert.deepEqual(validateContract(renamedContract, renamedPolicy.states), []);
  const before = render(policy, contract);
  const after = render(renamedPolicy, renamedContract);
  for (const [name, text] of Object.entries(before)) {
    for (const [from, to] of Object.entries(renames)) {
      assert.ok(!after[name].includes(from), `${name} still says ${from}`);
      assert.equal(after[name].split(to).length, text.split(from).length, `${name}: ${to}`);
    }
  }
  for (const audit of ["fleetAudit", "scheduledAudit"]) {
    assert.ok(after[audit].includes("## Observed result\n"), audit);
    assert.ok(after[audit].includes("**Proven origin:** Not available"), audit);
  }
});
