import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_ORG_VARS_PATH,
  extractVarReferences,
  scanVarsRegistry,
  validateOrgVarsManifest,
  validateRepoVarsManifest,
} from "./check-vars-registry.mjs";

async function makeFixtureRepo(t, files) {
  const root = await mkdtemp(path.join(tmpdir(), "vars-registry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return root;
}

test("scanVarsRegistry accepts canonical switches, runner role variables, and repo-vars allowlist", async (t) => {
  const root = await makeFixtureRepo(t, {
    ".github/repo-vars.json": JSON.stringify({
      schemaVersion: 1,
      vars: [{ name: "CUSTOM_DEPLOY_SLOT", description: "Repo-local deployment slot" }],
    }),
    ".github/workflows/ci.yml": `name: CI
on: pull_request
jobs:
  check:
    if: \${{ vars.AUTOMATION_LANES_ENABLED == 'true' && vars.GOOGLE_PROVIDER_DISABLED != 'true' }}
    runs-on: \${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}
    env:
      SLOT: \${{ vars.CUSTOM_DEPLOY_SLOT }}
    steps:
      - run: echo ok
`,
  });

  const result = await scanVarsRegistry({ root, useGit: false });
  assert.equal(result.filesScanned, 1);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.referencedVars, [
    "AUTOMATION_LANES_ENABLED",
    "CUSTOM_DEPLOY_SLOT",
    "GOOGLE_PROVIDER_DISABLED",
    "RUNNER_ROLE_LIGHT",
  ]);
});

test("scanVarsRegistry flags unregistered vars.* in workflows and composite actions, plus dead repo-vars entries", async (t) => {
  const root = await makeFixtureRepo(t, {
    ".github/repo-vars.json": JSON.stringify({
      schemaVersion: 1,
      vars: ["USED_LOCAL_VAR", "DEAD_LOCAL_VAR"],
    }),
    ".github/workflows/ci.yml": `name: CI
on: pull_request
jobs:
  check:
    if: \${{ vars.UNREGISTERED_PROVIDER_DISABLED != 'true' }}
    runs-on: \${{ vars.RUNNER_ROLE_BUILD || 'ubuntu-24.04' }}
    env:
      LOCAL: \${{ vars.USED_LOCAL_VAR }}
`,
    ".github/actions/helper/action.yml": `name: Helper
runs:
  using: composite
  steps:
    - run: echo "\${{ vars.MYSTERY_SWITCH }}"
`,
  });

  const result = await scanVarsRegistry({ root, useGit: false });
  assert.equal(result.filesScanned, 2);
  assert.deepEqual(
    result.findings.map((f) => `${f.file}:${f.line}:${f.rule}:${f.name}`),
    [
      ".github/actions/helper/action.yml:5:unregistered-var:MYSTERY_SWITCH",
      ".github/workflows/ci.yml:5:unregistered-var:UNREGISTERED_PROVIDER_DISABLED",
      ".github/repo-vars.json:1:unused-declared-var:DEAD_LOCAL_VAR",
    ],
  );
});

test("scanVarsRegistry --check-unused-org flags unreferenced org switches", async (t) => {
  const root = await makeFixtureRepo(t, {
    ".github/workflows/ci.yml": `name: CI
on: pull_request
jobs:
  check:
    if: \${{ vars.AUTOMATION_LANES_ENABLED == 'true' }}
    runs-on: ubuntu-slim
`,
  });

  const result = await scanVarsRegistry({ root, checkUnusedOrg: true, useGit: false });
  const unused = result.findings.filter((f) => f.rule === "unused-org-switch").map((f) => f.name);
  assert.ok(unused.includes("PR_REVIEW_DISABLED"));
  assert.ok(!unused.includes("AUTOMATION_LANES_ENABLED"));
});

test("extractVarReferences skips comments and honors inline vars-registry allow markers", () => {
  const refs = extractVarReferences(
    [
      "# vars.COMMENTED_ONLY",
      "# vars-registry: allow TEMP_MIGRATION_FLAG tracked in #123",
      `if: \${{ vars.TEMP_MIGRATION_FLAG == 'true' }}`,
      `env: \${{ vars.REAL_UNREGISTERED }}`,
    ].join("\n"),
    ".github/workflows/a.yml",
  );
  assert.deepEqual(refs, [{ name: "REAL_UNREGISTERED", file: ".github/workflows/a.yml", line: 4 }]);
});

test("validateRepoVarsManifest rejects invalid schemaVersion, malformed names, and duplicates", () => {
  assert.throws(() => validateRepoVarsManifest({ schemaVersion: 2, vars: [] }), /schemaVersion/);
  assert.throws(
    () => validateRepoVarsManifest({ schemaVersion: 1, vars: ["lowercase"] }),
    /invalid variable name/,
  );
  assert.throws(
    () => validateRepoVarsManifest({ schemaVersion: 1, vars: ["FOO", "FOO"] }),
    /duplicate variable name/,
  );
});

test("scanVarsRegistry skips tracked workflow files deleted in the working tree", async (t) => {
  const root = await makeFixtureRepo(t, {
    ".github/workflows/ci.yml": `name: CI\non: pull_request\njobs:\n  a:\n    runs-on: \${{ vars.RUNNER_ROLE_LIGHT }}\n`,
    ".github/workflows/deleted.yml": `name: Del\non: pull_request\njobs:\n  a:\n    runs-on: \${{ vars.UNREGISTERED_ONE }}\n`,
  });
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "add", "."]);
  await rm(path.join(root, ".github/workflows/deleted.yml"));

  const result = await scanVarsRegistry({ root, useGit: true });
  assert.equal(result.filesScanned, 1);
  assert.deepEqual(result.findings, []);
});

const USES_DEPLOY_SLOT = {
  ".github/workflows/ci.yml": `jobs:\n  a:\n    if: \${{ vars.DEPLOY_SLOT }}\n`,
};
const REGISTRIES_NAMED_BY_THE_MESSAGE = {
  ".github/repo-vars.json": { schemaVersion: 1, vars: ["DEPLOY_SLOT"] },
  "org-vars.json": { schemaVersion: 1, variables: [{ name: "DEPLOY_SLOT" }] },
};
for (const [registry, content] of Object.entries(REGISTRIES_NAMED_BY_THE_MESSAGE)) {
  test(`the message names ${registry}, and an entry there clears the finding`, async (t) => {
    const before = await makeFixtureRepo(t, USES_DEPLOY_SLOT);
    const { findings } = await scanVarsRegistry({ root: before, useGit: false });
    assert.equal(findings.length, 1);
    assert.ok(findings[0].message.includes(registry));

    const root = await makeFixtureRepo(t, {
      ...USES_DEPLOY_SLOT,
      [registry]: JSON.stringify(content),
    });
    const orgVarsPath =
      registry === "org-vars.json" ? path.join(root, registry) : DEFAULT_ORG_VARS_PATH;
    const after = await scanVarsRegistry({ root, orgVarsPath, useGit: false });
    assert.deepEqual(after.findings, []);
  });
}

test("scanVarsRegistry rejects a named org-vars file that does not exist", async (t) => {
  const root = await makeFixtureRepo(t, {});
  const missing = path.join(root, "missing.json");
  await assert.rejects(scanVarsRegistry({ root, orgVarsPath: missing, useGit: false }), {
    message: `org-vars file not found: ${missing}`,
  });
});

test("extractVarReferences reports every reference on one line", () => {
  const refs = extractVarReferences("if: vars.FIRST || vars.SECOND\nrun: vars.THIRD", "a.yml");
  assert.deepEqual(refs, [
    { name: "FIRST", file: "a.yml", line: 1 },
    { name: "SECOND", file: "a.yml", line: 1 },
    { name: "THIRD", file: "a.yml", line: 2 },
  ]);
});

test("validateOrgVarsManifest returns the names and rejects malformed manifests", () => {
  const validate = (manifest) => () => validateOrgVarsManifest(manifest, "org.json");
  assert.deepEqual(
    validateOrgVarsManifest({ schemaVersion: 1, variables: [{ name: "FOO" }, { name: "BAR" }] }),
    { schemaVersion: 1, variables: ["FOO", "BAR"] },
  );
  assert.throws(validate([]), { message: "org.json must be a JSON object" });
  assert.throws(validate({ schemaVersion: 2, variables: [] }), {
    message: "org.json: unsupported schemaVersion 2",
  });
  assert.throws(validate({ schemaVersion: 1, vars: [] }), {
    message: "org.json: variables must be an array",
  });
  assert.throws(validate({ schemaVersion: 1, variables: ["FOO"] }), {
    message: "org.json: invalid variable name undefined",
  });
  assert.throws(validate({ schemaVersion: 1, variables: [{ name: "FOO" }, { name: "FOO" }] }), {
    message: "org.json: duplicate variable name FOO",
  });
});

test("committed org-vars.json conforms to org-vars.schema.json and rejects negative fixtures", async () => {
  const here = import.meta.dirname;
  const [domainEnumsRaw, schemaRaw, orgVarsRaw] = await Promise.all([
    readFile(path.resolve(here, "../../schemas/v1/domain-enums.schema.json"), "utf8"),
    readFile(path.join(here, "org-vars.schema.json"), "utf8"),
    readFile(DEFAULT_ORG_VARS_PATH, "utf8"),
  ]);
  const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
  ajv.addSchema(JSON.parse(domainEnumsRaw));
  const validate = ajv.compile(JSON.parse(schemaRaw));

  const orgVars = JSON.parse(orgVarsRaw);
  assert.equal(orgVars.$schema, "./org-vars.schema.json");
  assert.equal(validate(orgVars), true, ajv.errorsText(validate.errors));

  const badFixtures = [
    { ...structuredClone(orgVars), schemaVersion: 2 },
    { ...structuredClone(orgVars), extra: true },
    { ...structuredClone(orgVars), variables: [] },
    {
      ...structuredClone(orgVars),
      variables: [{ name: "lower_case", scope: "organization", description: "Bad name" }],
    },
    {
      ...structuredClone(orgVars),
      variables: [{ name: "VALID_NAME", scope: "global", description: "Invalid scope" }],
    },
    {
      ...structuredClone(orgVars),
      variables: [{ name: "VALID_NAME", scope: "organization", description: "   " }],
    },
    {
      ...structuredClone(orgVars),
      variables: [{ name: "VALID_NAME", scope: "organization", description: "Ok", unknown: 1 }],
    },
  ];
  for (const fixture of badFixtures) {
    assert.equal(validate(fixture), false, `expected rejection for ${JSON.stringify(fixture)}`);
  }
});
