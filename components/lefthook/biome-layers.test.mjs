import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import { RULE_GROUPS } from "./lib/biome-layers.mjs";

const NOT_GROUPS = new Set(["preset", "recommended"]);

test("the list of rule groups holds each group of the pinned Biome", () => {
  const schemaFile = createRequire(import.meta.url).resolve(
    "@biomejs/biome/configuration_schema.json",
  );
  const schema = JSON.parse(fs.readFileSync(schemaFile, "utf8"));
  const groups = Object.keys(schema.$defs.Rules.properties).filter((key) => !NOT_GROUPS.has(key));

  assert.deepEqual(new Set(RULE_GROUPS), new Set(groups));
});
