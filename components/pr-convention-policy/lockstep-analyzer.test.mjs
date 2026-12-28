import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { analyzeBodies } from "./lockstep-analyzer.mjs";
import { DriftError } from "./lockstep-constants.mjs";

const LOCATION = "composite";
const BODIES = ["first body\nsecond line\n", "", "\n", "third: body", "first body\n"];

const STATEFUL_PROGRAM = `
function remember(items, key) { items[key]; return length(items) }
BEGIN { limit++; print "begin", limit, ENVIRON["MARKER"] }
{ lines[NR] = $0; total += NF; if (match($0, /body/)) last = RSTART }
END {
  print "end", NR, NF, total, last, length(lines), remember(late, total), $0
  RS = "i"; FS = ":"; OFS = "|"; SUBSEP = "-"; CONVFMT = "%d"; IGNORECASE = 1
  pair[1, 2]; for (key in pair) print key, RLENGTH, 1.5 ""
}
`;

function analyzeInOwnProcess(body) {
  const { stdout } = spawnSync("gawk", ["--sandbox", "--", STATEFUL_PROGRAM], {
    input: body,
    encoding: "utf8",
    env: { PATH: process.env.PATH, LC_ALL: "C.UTF-8", MARKER: "seen" },
  });
  return stdout.trimEnd();
}

test("one run over all bodies reports what a new process reports for each body", () => {
  const reports = analyzeBodies(STATEFUL_PROGRAM, BODIES, { MARKER: "seen" }, LOCATION);
  assert.deepEqual(
    reports.map((report) => report.join("\n").trimEnd()),
    BODIES.map(analyzeInOwnProcess),
  );
});

test("an analyzer that skips a body is drift, never a pass", () => {
  for (const program of ['{ print "closing"; exit }', "END { exit 0 }"]) {
    assert.throws(
      () => analyzeBodies(program, BODIES, {}, LOCATION),
      (error) => error instanceof DriftError && /of 5 sample bodies/u.test(error.message),
    );
  }
});
