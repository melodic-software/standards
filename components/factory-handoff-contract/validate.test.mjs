import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_SCHEMA_PATH,
  extractHandoffEnvelope,
  HANDOFF_MARKER,
  HandoffContractCliError,
  isValidSpecRef,
  parseAndValidateHandoffMarkdown,
  parseCliArgs,
  validateHandoffEnvelope,
} from "./validate.mjs";

const VALID_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const CLI_PATH = path.join(import.meta.dirname, "validate.mjs");
const GOOD_FIXTURE_PATH = path.join(import.meta.dirname, "fixtures", "good", "handoff.md");

function makeValidEnvelope(overrides = {}) {
  return {
    schemaVersion: 1,
    headSha: VALID_SHA,
    specRef: "melodic-software/control-hub#104",
    dossierBranch: "dossier/pr-42",
    verifiedCommands: ["npm run test:factory-handoff-contract"],
    holdReason: null,
    ...overrides,
  };
}

function wrapInMarkdown(payload, prefix = "## Summary\n\nReady for lane handoff.\n\n") {
  const json = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return `${prefix}${HANDOFF_MARKER}\n\`\`\`json\n${json}\n\`\`\`\n`;
}

function compileSchemaValidator() {
  const schema = JSON.parse(readFileSync(DEFAULT_SCHEMA_PATH, "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: false });
  return { ajv, validateSchema: ajv.compile(schema) };
}

test("schema.json compiles cleanly under Ajv Draft 2020-12 strict mode and matches validator parity", () => {
  const { ajv, validateSchema } = compileSchemaValidator();

  const validCases = [
    makeValidEnvelope(),
    makeValidEnvelope({
      specRef: "docs/specs/hybrid-handoff.md",
      dossierBranch: null,
      verifiedCommands: [],
      holdReason: "Waiting for owner approval on trust-root change",
    }),
    makeValidEnvelope({
      specRef: "README.md",
      dossierBranch: "dossier/pr-1",
      verifiedCommands: ["dotnet test --nologo", "npm run lint:repo-contracts"],
      holdReason: `${"a".repeat(400)}${"😀".repeat(60)}`,
    }),
  ];

  for (const envelope of validCases) {
    assert.equal(validateSchema(envelope), true, ajv.errorsText(validateSchema.errors));
    const result = validateHandoffEnvelope(envelope);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
  }

  const invalidCases = [
    ["unknown schema version", makeValidEnvelope({ schemaVersion: 2 })],
    ["string schema version", makeValidEnvelope({ schemaVersion: "1" })],
    [
      "missing required field",
      (() => {
        const { holdReason: _dropped, ...rest } = makeValidEnvelope();
        return rest;
      })(),
    ],
    ["extra unknown field", { ...makeValidEnvelope(), extra: true }],
    ["short headSha", makeValidEnvelope({ headSha: "01234567" })],
    ["uppercase headSha", makeValidEnvelope({ headSha: VALID_SHA.toUpperCase() })],
    ["non-hex headSha", makeValidEnvelope({ headSha: `${"g".repeat(40)}` })],
    ["empty specRef", makeValidEnvelope({ specRef: "" })],
    ["absolute POSIX specRef", makeValidEnvelope({ specRef: "/etc/passwd" })],
    ["parent traversal specRef", makeValidEnvelope({ specRef: "../secret.md" })],
    ["nested traversal specRef", makeValidEnvelope({ specRef: "docs/../secret.md" })],
    ["dot segment specRef", makeValidEnvelope({ specRef: "./docs/spec.md" })],
    ["Windows drive specRef", makeValidEnvelope({ specRef: "C:\\specs\\handoff.md" })],
    ["zero issue number specRef", makeValidEnvelope({ specRef: "melodic-software/standards#0" })],
    ["invalid dossierBranch prefix", makeValidEnvelope({ dossierBranch: "main" })],
    ["zero PR dossierBranch", makeValidEnvelope({ dossierBranch: "dossier/pr-0" })],
    ["empty dossierBranch", makeValidEnvelope({ dossierBranch: "" })],
    ["non-array verifiedCommands", makeValidEnvelope({ verifiedCommands: "npm test" })],
    ["blank verifiedCommands entry", makeValidEnvelope({ verifiedCommands: ["   "] })],
    ["non-string verifiedCommands entry", makeValidEnvelope({ verifiedCommands: [42] })],
    ["empty holdReason", makeValidEnvelope({ holdReason: "" })],
    ["whitespace holdReason", makeValidEnvelope({ holdReason: "   \t" })],
    ["overlong holdReason", makeValidEnvelope({ holdReason: "x".repeat(501) })],
    [
      "overlong supplementary-Unicode holdReason",
      makeValidEnvelope({ holdReason: `${"a".repeat(400)}${"😀".repeat(101)}` }),
    ],
    ["numeric holdReason", makeValidEnvelope({ holdReason: 123 })],
  ];

  for (const [label, envelope] of invalidCases) {
    assert.equal(validateSchema(envelope), false, `schema.json should reject: ${label}`);
    const result = validateHandoffEnvelope(envelope);
    assert.equal(result.ok, false, `validateHandoffEnvelope should reject: ${label}`);
    assert.ok(result.errors.length > 0, `expected errors for: ${label}`);
  }
});

test("validateHandoffEnvelope enforces expectedHeadSha binding and non-object inputs", () => {
  const valid = makeValidEnvelope();
  assert.equal(validateHandoffEnvelope(valid, { expectedHeadSha: VALID_SHA }).ok, true);

  const stale = validateHandoffEnvelope(valid, { expectedHeadSha: OTHER_SHA });
  assert.equal(stale.ok, false);
  assert.equal(stale.errors[0].code, "stale-head-sha");

  const badExpected = validateHandoffEnvelope(valid, { expectedHeadSha: "not-a-sha" });
  assert.equal(badExpected.ok, false);
  assert.equal(badExpected.errors[0].code, "invalid-expected-head-sha");

  for (const nonObject of [null, [], "string", 42]) {
    const result = validateHandoffEnvelope(nonObject);
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].code, "invalid-type");
  }
});

test("extractHandoffEnvelope parses valid markdown, CRLF, and ignores markers inside outer code fences", () => {
  const fixture = readFileSync(GOOD_FIXTURE_PATH, "utf8");
  const fixtureResult = parseAndValidateHandoffMarkdown(fixture, { expectedHeadSha: VALID_SHA });
  assert.equal(fixtureResult.ok, true, JSON.stringify(fixtureResult.errors));
  assert.equal(fixtureResult.envelope.specRef, "melodic-software/control-hub#104");

  const crlf = wrapInMarkdown(makeValidEnvelope()).replace(/\n/gu, "\r\n");
  assert.equal(parseAndValidateHandoffMarkdown(crlf).ok, true);

  const withExampleFence = [
    "Example showing how to embed a marker:",
    "````markdown",
    HANDOFF_MARKER,
    "```json",
    '{"schemaVersion": 999}',
    "```",
    "````",
    "",
    wrapInMarkdown(makeValidEnvelope(), ""),
  ].join("\n");
  const nestedResult = parseAndValidateHandoffMarkdown(withExampleFence);
  assert.equal(nestedResult.ok, true, JSON.stringify(nestedResult.errors));
  assert.equal(nestedResult.envelope.schemaVersion, 1);
});

test("extractHandoffEnvelope fails closed on missing, duplicate, non-json, unclosed, or malformed blocks", () => {
  assert.equal(extractHandoffEnvelope(123).errors[0].code, "invalid-markdown");
  assert.equal(extractHandoffEnvelope("No marker here").errors[0].code, "missing-marker");

  const duplicate = `${wrapInMarkdown(makeValidEnvelope())}\n${wrapInMarkdown(makeValidEnvelope())}`;
  assert.equal(extractHandoffEnvelope(duplicate).errors[0].code, "duplicate-marker");

  const trailingOnly = `${HANDOFF_MARKER}\n`;
  assert.equal(extractHandoffEnvelope(trailingOnly).errors[0].code, "missing-json-fence");

  const wrongLang = `${HANDOFF_MARKER}\n\`\`\`yaml\nschemaVersion: 1\n\`\`\`\n`;
  assert.equal(extractHandoffEnvelope(wrongLang).errors[0].code, "missing-json-fence");

  const unclosed = `${HANDOFF_MARKER}\n\`\`\`json\n{"schemaVersion": 1}\n`;
  assert.equal(extractHandoffEnvelope(unclosed).errors[0].code, "unclosed-json-fence");

  const badJson = wrapInMarkdown("{ not valid json");
  assert.equal(extractHandoffEnvelope(badJson).errors[0].code, "invalid-json");
});

test("isValidSpecRef accepts issue refs and safe repo-relative paths and rejects unsafe paths", () => {
  assert.equal(isValidSpecRef("melodic-software/standards#1532"), true);
  assert.equal(isValidSpecRef("docs/adr/0001-federated-component-distribution.md"), true);
  assert.equal(isValidSpecRef("owner/repo#0"), false);
  assert.equal(isValidSpecRef("/abs/path.md"), false);
  assert.equal(isValidSpecRef("docs/../escape.md"), false);
  assert.equal(isValidSpecRef("./local.md"), false);
  assert.equal(isValidSpecRef("has space.md"), false);
});

test("CLI entry point validates fixtures, raw JSON, expected SHA, and returns documented exit codes", () => {
  const helpOut = execFileSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" });
  assert.match(helpOut, /Usage: validate\.mjs/u);

  const okJson = execFileSync(
    process.execPath,
    [CLI_PATH, "--file", GOOD_FIXTURE_PATH, "--expected-head-sha", VALID_SHA, "--json"],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(okJson);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.envelope.headSha, VALID_SHA);

  const rawOk = execFileSync(
    process.execPath,
    [CLI_PATH, "--markdown", JSON.stringify(makeValidEnvelope()), "--raw-json"],
    { encoding: "utf8" },
  );
  assert.match(rawOk, /factory-handoff-contract: ok/u);

  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [CLI_PATH, "--file", GOOD_FIXTURE_PATH, "--expected-head-sha", OTHER_SHA],
        { encoding: "utf8", stdio: "pipe" },
      ),
    (error) => error.status === 1 && /stale-head-sha/u.test(error.stderr),
  );

  assert.throws(
    () => execFileSync(process.execPath, [CLI_PATH], { encoding: "utf8", stdio: "pipe" }),
    (error) => error.status === 2,
  );

  assert.throws(() => parseCliArgs([]), HandoffContractCliError);
  assert.throws(() => parseCliArgs(["--unknown-flag"]), HandoffContractCliError);
});

test("extractHandoffEnvelope failures keep the raw JSON only when the JSON does not parse", () => {
  const missingFence = extractHandoffEnvelope(HANDOFF_MARKER);
  assert.deepEqual(missingFence, {
    ok: false,
    rawJson: null,
    envelope: null,
    errors: [
      {
        code: "missing-json-fence",
        field: "envelope",
        message: `${HANDOFF_MARKER} must be followed by a fenced json block.`,
      },
    ],
  });
  const badJson = extractHandoffEnvelope(`${HANDOFF_MARKER}\n\`\`\`json\n{bad\n\`\`\`\n`);
  assert.equal(badJson.ok, false);
  assert.equal(badJson.rawJson, "{bad");
  assert.equal(badJson.envelope, null);
});
