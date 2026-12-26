import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  CANONICAL_FIELDS,
  CANONICAL_ISSUE_TYPES,
  DEFAULT_ISSUE_FIELDS_PATH,
  loadIssueFieldsManifest,
  validateIssueFieldsManifest,
} from "./fields.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const SCHEMA_PATH = path.join(HERE, "fields.schema.json");
const DOMAIN_ENUMS_PATH = path.join(ROOT, "schemas/v1/domain-enums.schema.json");
const BODY_CONTRACT_PATH = path.join(ROOT, "components/issue-body-contract/contract.json");
const CLI_PATH = path.join(HERE, "fields.mjs");

async function loadSchemaValidator() {
  const [domainEnumsRaw, schemaRaw] = await Promise.all([
    readFile(DOMAIN_ENUMS_PATH, "utf8"),
    readFile(SCHEMA_PATH, "utf8"),
  ]);
  const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
  ajv.addSchema(JSON.parse(domainEnumsRaw));
  return {
    ajv,
    validate: ajv.compile(JSON.parse(schemaRaw)),
  };
}

function withField(manifest, fieldName, edit) {
  const copy = structuredClone(manifest);
  edit(copy.fields.find((item) => item.name === fieldName));
  return copy;
}

function runCli(...args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: "utf8" });
}

test("committed fields.json declares all canonical issue types, fields, options, and split rule", async () => {
  const manifest = await loadIssueFieldsManifest(DEFAULT_ISSUE_FIELDS_PATH);
  const typeNames = manifest.issueTypes.map((entry) => entry.name);
  assert.deepEqual(new Set(typeNames), new Set(CANONICAL_ISSUE_TYPES));

  const byField = new Map(manifest.fields.map((entry) => [entry.name, entry]));
  assert.equal(byField.size, Object.keys(CANONICAL_FIELDS).length);

  for (const [fieldName, expectedOptions] of Object.entries(CANONICAL_FIELDS)) {
    const field = byField.get(fieldName);
    assert.ok(field, `missing field ${fieldName}`);
    assert.equal(field.dataType, "single_select");
    assert.deepEqual(
      new Set(field.options.map((opt) => opt.name)),
      new Set(expectedOptions),
      `option set mismatch for ${fieldName}`,
    );
  }

  const workStatus = byField.get("Work status");
  assert.equal(workStatus.options.length, 10);
  assert.equal(workStatus.unsetMeaning, "triage-floor");
  assert.ok(workStatus.transitions["needs-triage"].includes("ready"));
  assert.ok(workStatus.transitions.ready.includes("agent-ready"));
  assert.ok(workStatus.transitions.unset.includes("agent-ready"));

  const size = byField.get("Size");
  const largeOption = size.options.find((opt) => opt.name === "large");
  assert.equal(largeOption.requiresSplit, true);
  assert.match(largeOption.description, /sub-issues/iu);
});

test("committed fields.json aligns with issue-body-contract nativeType values", async () => {
  const [manifest, bodyContract] = await Promise.all([
    loadIssueFieldsManifest(DEFAULT_ISSUE_FIELDS_PATH),
    readFile(BODY_CONTRACT_PATH, "utf8").then((raw) => JSON.parse(raw)),
  ]);
  const declaredTypes = new Set(manifest.issueTypes.map((entry) => entry.name));
  const contractNativeTypes = new Set(
    Object.values(bodyContract.types)
      .map((entry) => entry.nativeType)
      .filter((value) => value !== null),
  );
  assert.deepEqual(contractNativeTypes, declaredTypes);
});

test("committed fields.json conforms to fields.schema.json and schema rejects invariant violations", async () => {
  const [{ ajv, validate }, manifest] = await Promise.all([
    loadSchemaValidator(),
    loadIssueFieldsManifest(DEFAULT_ISSUE_FIELDS_PATH),
  ]);
  assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));

  const extraProp = structuredClone(manifest);
  extraProp.fields[0].id = 101;
  assert.equal(validate(extraProp), false);

  const nonKebabOption = withField(manifest, "Size", (field) => {
    field.options[0].name = "Extra_Small";
  });
  assert.equal(validate(nonKebabOption), false);

  const missingTransitions = withField(manifest, "Work status", (field) => {
    delete field.transitions;
  });
  assert.equal(validate(missingTransitions), false);

  const extraTransitions = withField(manifest, "Priority", (field) => {
    field.transitions = { high: ["low"] };
  });
  assert.equal(validate(extraTransitions), false);
});

test("validateIssueFieldsManifest enforces completeness, hygiene, split rule, and transition invariants", async () => {
  const base = JSON.parse(await readFile(DEFAULT_ISSUE_FIELDS_PATH, "utf8"));

  const missingType = structuredClone(base);
  missingType.issueTypes = missingType.issueTypes.filter((item) => item.name !== "Feature");
  assert.throws(
    () => validateIssueFieldsManifest(missingType),
    /missing canonical issue type Feature/u,
  );

  const leakedFieldId = withField(base, "Size", (field) => {
    field.id = 102;
  });
  assert.throws(() => validateIssueFieldsManifest(leakedFieldId), /private numeric org id/u);

  const leakedOptionId = withField(base, "Size", (field) => {
    field.options[0].id = 103;
  });
  assert.throws(() => validateIssueFieldsManifest(leakedOptionId), /private numeric org id/u);

  const missingOption = withField(base, "Work status", (field) => {
    field.options = field.options.filter((opt) => opt.name !== "needs-prototype");
  });
  assert.throws(
    () => validateIssueFieldsManifest(missingOption),
    /missing canonical option "needs-prototype"/u,
  );

  const largeWithoutSplit = withField(base, "Size", (field) => {
    const large = field.options.find((opt) => opt.name === "large");
    delete large.requiresSplit;
  });
  assert.throws(() => validateIssueFieldsManifest(largeWithoutSplit), /requiresSplit: true/u);

  const selfLoop = withField(base, "Work status", (field) => {
    field.transitions.ready.push("ready");
  });
  assert.throws(() => validateIssueFieldsManifest(selfLoop), /must not self-loop/u);

  const unknownTransitionTarget = withField(base, "Work status", (field) => {
    field.transitions.ready.push("nonexistent");
  });
  assert.throws(
    () => validateIssueFieldsManifest(unknownTransitionTarget),
    /unknown target "nonexistent"/u,
  );

  const brokenFunnel = withField(base, "Work status", (field) => {
    field.transitions.ready = field.transitions.ready.filter((target) => target !== "agent-ready");
  });
  assert.throws(() => validateIssueFieldsManifest(brokenFunnel), /Stage 2 admission/u);
});

test("fields.mjs CLI supports --root and fails cleanly on invalid arguments", () => {
  const rootRun = runCli("--root", ROOT);
  assert.equal(rootRun.status, 0, rootRun.stderr || rootRun.stdout);
  assert.match(rootRun.stdout, /3 issue type\(s\), 5 field\(s\) \(23 options\) valid/u);

  const missingArg = runCli("--manifest");
  assert.notEqual(missingArg.status, 0);

  const emptyRoot = runCli("--root", "", "--manifest", DEFAULT_ISSUE_FIELDS_PATH);
  assert.notEqual(emptyRoot.status, 0);

  const unknownArg = runCli("--unknown");
  assert.notEqual(unknownArg.status, 0);
});
