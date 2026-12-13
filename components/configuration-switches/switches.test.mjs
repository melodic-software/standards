import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  DEFAULT_SWITCHES_PATH,
  loadSwitchesManifest,
  REQUIRED_CANONICAL_SWITCHES,
  validateSwitchesManifest,
} from "./switches.mjs";

const HERE = import.meta.dirname;
const SCHEMA_PATH = path.join(HERE, "switches.schema.json");
const AJV_ENTRY = path.resolve(HERE, "../runner-policy/node_modules/ajv/dist/2020.js");

test("committed switches.json validates and declares all canonical switches and scopes", async () => {
  const manifest = await loadSwitchesManifest(DEFAULT_SWITCHES_PATH);
  const byName = new Map(manifest.switches.map((entry) => [entry.name, entry]));

  for (const name of REQUIRED_CANONICAL_SWITCHES) {
    assert.ok(byName.has(name), `missing switch ${name}`);
  }
  assert.equal(byName.get("AUTOMATION_LANES_ENABLED").scope, "organization");
  assert.equal(byName.get("AUTOMATION_LANES_REPO_ENABLED").scope, "repository");
  assert.equal(byName.get("CLAUDE_API_KEYS_ENABLED").failClosed, true);
  assert.equal(byName.get("CLAUDE_API_KEYS_ENABLED").unsetState, "disabled");
  assert.equal(byName.get("LOCAL_CODEX_RUNNER_ENABLED").scope, "repository");
  assert.equal(byName.get("LOCAL_GEMINI_RUNNER_ENABLED").scope, "repository");
  assert.equal(byName.get("PR_REVIEW_DISABLED").scope, "repository");
  assert.equal(byName.get("PR_REVIEW_DISABLED").unsetState, "enabled");
  assert.equal(byName.get("SECURITY_REVIEW_DISABLED").scope, "repository");
  assert.equal(byName.get("CLAUDE_PROVIDER_DISABLED").scope, "organization");
  assert.equal(byName.get("CODEX_PROVIDER_DISABLED").scope, "organization");
  assert.equal(byName.get("GEMINI_PROVIDER_DISABLED").scope, "organization");
});

test("committed switches.json conforms to switches.schema.json and schema rejects unknown properties", async (t) => {
  const [schemaRaw, manifestRaw] = await Promise.all([
    readFile(SCHEMA_PATH, "utf8"),
    readFile(DEFAULT_SWITCHES_PATH, "utf8"),
  ]);
  const schema = JSON.parse(schemaRaw);
  const manifest = JSON.parse(manifestRaw);

  if (existsSync(AJV_ENTRY)) {
    const { default: Ajv2020 } = await import(pathToFileURL(AJV_ENTRY).href);
    const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
    const validate = ajv.compile(schema);
    assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));

    const badSchema = structuredClone(manifest);
    badSchema.switches[0].unexpectedKey = "invalid";
    assert.equal(validate(badSchema), false);
    return;
  }

  const probe = spawnSync(
    "check-jsonschema",
    ["--schemafile", SCHEMA_PATH, DEFAULT_SWITCHES_PATH],
    {
      encoding: "utf8",
    },
  );
  if (probe.error?.code === "ENOENT") {
    t.skip("neither Ajv2020 nor check-jsonschema is installed");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr || probe.stdout);
});

test("validateSwitchesManifest rejects polarity mismatch, open default on _ENABLED, and missing switch", async () => {
  const base = JSON.parse(await readFile(DEFAULT_SWITCHES_PATH, "utf8"));

  const failOpen = structuredClone(base);
  failOpen.switches.find((item) => item.name === "CLAUDE_API_KEYS_ENABLED").failClosed = false;
  assert.throws(() => validateSwitchesManifest(failOpen), /failClosed: true/u);

  const badDefault = structuredClone(base);
  badDefault.switches.find((item) => item.name === "PR_REVIEW_DISABLED").unsetState = "disabled";
  assert.throws(() => validateSwitchesManifest(badDefault), /unsetState: "enabled"/u);

  const missingSwitch = structuredClone(base);
  missingSwitch.switches = missingSwitch.switches.filter(
    (item) => item.name !== "AUTOMATION_LANES_ENABLED",
  );
  assert.throws(() => validateSwitchesManifest(missingSwitch), /AUTOMATION_LANES_ENABLED/u);
});
