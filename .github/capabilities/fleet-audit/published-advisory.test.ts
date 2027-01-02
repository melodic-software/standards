import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";

import {
  auditPlanted,
  CALLED_SCRIPT,
  compositeCalling,
  needsZizmor,
  workflowCalling,
} from "./planted-audit.ts";

const VULNERABLE = "tj-actions/changed-files@4edd678ac3f81e2dc578756871e4d00c19191daf";
const needsAdvisories = {
  skip: needsZizmor.skip || (!process.env.PUBLIC_TOKEN && "PUBLIC_TOKEN is not set"),
};

test("an action version with a published advisory is reported", needsAdvisories, (t) => {
  const [, pin] = VULNERABLE.split("@");
  const run = auditPlanted(t, workflowCalling(`${VULNERABLE} # v45.0.4`), {
    online: true,
    called: { [`${pin}:action.yml`]: CALLED_SCRIPT },
  });
  assert.deepEqual(run.result?.failedChecks, ["Audit with zizmor"], run.log);
  assert.match(run.log, /::error::zizmor: known-vulnerable-actions: /u);
});

test("a nested action version with a published advisory is reported", needsAdvisories, (t) => {
  const pin = "3d3c42e5aac5ba805825da76410c181273ba90b1";
  const run = auditPlanted(t, workflowCalling(`actions/checkout/sub@${pin} # v7.0.1`), {
    online: true,
    called: { [`${pin}:sub/action.yml`]: compositeCalling(`${VULNERABLE} # v45.0.4`) },
  });
  assert.ok(run.result?.failedChecks.includes("Check nested actions"), run.log);
  assert.match(run.log, /::error::VULNERABLE: sample: .+ uses: tj-actions\/.+ \(GHSA-/u);
});
