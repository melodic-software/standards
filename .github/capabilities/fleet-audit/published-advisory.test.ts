import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";

import { auditPlanted, CALLED_SCRIPT, needsZizmor, workflowCalling } from "./planted-audit.ts";

test("an action version with a published advisory is reported", {
  skip: needsZizmor.skip || (!process.env.PUBLIC_TOKEN && "PUBLIC_TOKEN is not set"),
}, (t) => {
  const pin = "4edd678ac3f81e2dc578756871e4d00c19191daf";
  const run = auditPlanted(t, workflowCalling(`tj-actions/changed-files@${pin} # v45.0.4`), {
    online: true,
    called: { [`${pin}:action.yml`]: CALLED_SCRIPT },
  });
  assert.deepEqual(run.result?.failedChecks, ["Audit with zizmor"], run.log);
  assert.match(run.log, /::error::zizmor: known-vulnerable-actions: /u);
});
