import assert from "node:assert/strict";
import { test } from "node:test";

import {
  auditPlanted,
  CALLED_SCRIPT,
  compositeCalling,
  needsZizmor,
  workflowCalling,
} from "./planted-audit.ts";

const SHA = "56afc609e74202658d3ffba0e8f6dda462b719fa";
const NESTED_SHA = "ea165f8d65b6e75b540449e92b4886f43607fa02";

test(
  "a called action is reported when its nested action uses a tag, not when it uses a full SHA",
  needsZizmor,
  (t) => {
    const workflow = workflowCalling(`acme/called/sub@${SHA} # v1.0.0`);
    const tagged = auditPlanted(t, workflow, {
      called: { [`${SHA}:sub/action.yml`]: compositeCalling("acme/nested@v4") },
    });
    assert.deepEqual(tagged.result?.failedChecks, ["Check nested actions"], tagged.log);
    const line = `UNPINNED: sample: acme/called@${SHA}/sub/action.yml:6: acme/nested@v4`;
    assert.ok(tagged.log.includes(`::error::${line}`), tagged.log);

    const pinned = auditPlanted(t, workflow, {
      called: {
        [`${SHA}:sub/action.yaml`]: compositeCalling(`acme/nested@${NESTED_SHA} # v4.6.2`),
      },
    });
    assert.equal(pinned.result?.passed, true, pinned.log);
  },
);

test(
  "our own actions and workflows may use the tag v1, and are read one level down",
  needsZizmor,
  (t) => {
    const own = "melodic-software/ci-workflows/.github";
    const action = workflowCalling(`${own}/actions/own@v1`);
    const clean = auditPlanted(t, action, {
      called: { "v1:.github/actions/own/action.yml": compositeCalling(`${own}/actions/other@v1`) },
    });
    assert.equal(clean.result?.passed, true, clean.log);

    const tagged = auditPlanted(t, action, {
      called: { "v1:.github/actions/own/action.yml": compositeCalling("acme/nested@v4") },
    });
    assert.deepEqual(tagged.result?.failedChecks, ["Check nested actions"], tagged.log);

    const reusable = auditPlanted(
      t,
      `on: push\njobs:\n  a:\n    uses: ${own}/workflows/own.yml@v1\n`,
      { called: { "v1:.github/workflows/own.yml": workflowCalling("acme/nested@v4") } },
    );
    assert.deepEqual(reusable.result?.failedChecks, ["Check nested actions"], reusable.log);
  },
);

test(
  "a called action that has no file at its ref fails the run without flagging the repository",
  needsZizmor,
  (t) => {
    const run = auditPlanted(t, workflowCalling(`acme/called@${SHA}`), {});
    assert.equal(run.result?.passed, false);
    assert.deepEqual(run.result?.failedChecks, [], run.log);
    assert.match(run.log, /::error::called action not read, .+acme\/called@56afc609/u);
  },
);

test(
  "a called action with an invalid file fails the run, also beside a valid one",
  needsZizmor,
  (t) => {
    const workflow = `${workflowCalling(`acme/called@${SHA}`)}      - uses: acme/broken@${NESTED_SHA}\n`;
    const run = auditPlanted(t, workflow, {
      called: {
        [`${SHA}:action.yml`]: CALLED_SCRIPT,
        [`${NESTED_SHA}:action.yml`]: "name: broken\n",
      },
    });
    assert.equal(run.result?.passed, false);
    assert.deepEqual(run.result?.failedChecks, [], run.log);
    assert.match(run.log, /failed to load \S+acme\/broken@/u);
    assert.match(run.log, /::error::pin sweep exited 2/u);
  },
);

test("an input named uses is not read as a called action", needsZizmor, (t) => {
  const workflow = `${workflowCalling(`acme/called@${SHA}`)}        with: { uses: plain text }\n`;
  const run = auditPlanted(t, workflow, { called: { [`${SHA}:action.yml`]: CALLED_SCRIPT } });
  assert.equal(run.result?.passed, true, run.log);
});
