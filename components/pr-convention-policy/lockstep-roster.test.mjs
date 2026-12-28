import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { CONSUMER_REPOSITORIES } from "./lockstep-constants.mjs";

test("the roster is one step output that names every audited repository", () => {
  const script = path.join(import.meta.dirname, "lockstep-roster.mjs");
  const [, names] = /^repositories=(.+)\n$/u.exec(
    execFileSync(process.execPath, [script], { encoding: "utf8" }),
  );
  assert.deepEqual(names.split(","), CONSUMER_REPOSITORIES);
});
