import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const TOMBI_DIR = import.meta.dirname;
const SCHEMAS_DIR = path.join(TOMBI_DIR, "schemas");
const CONFIG_PATH = path.join(TOMBI_DIR, "tombi.toml");
const REPO_ROOT = path.resolve(TOMBI_DIR, "..", "..");
const TOMBI_BIN = process.env.TOMBI_BIN || "tombi";

function hasTombi() {
  return spawnSync(TOMBI_BIN, ["--version"], { encoding: "utf8" }).status === 0;
}

function makeXdgConfig(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tombi-xdg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tombiDir = path.join(root, "tombi");
  mkdirSync(tombiDir, { recursive: true });
  cpSync(CONFIG_PATH, path.join(tombiDir, "config.toml"));
  cpSync(SCHEMAS_DIR, path.join(tombiDir, "schemas"), { recursive: true });
  return root;
}

function lintWithSchemas(xdgConfigHome, cwd, ...files) {
  return spawnSync(
    TOMBI_BIN,
    ["lint", "--offline", "--no-cache", "--diagnostics-format", "github", "--", ...files],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, XDG_CONFIG_HOME: xdgConfigHome },
    },
  );
}

test("every vendored TOML JSON Schema compiles cleanly under Draft 2020-12 strict mode", () => {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const schemaFiles = readdirSync(SCHEMAS_DIR)
    .filter((file) => file.endsWith(".schema.json"))
    .sort();
  assert.deepEqual(schemaFiles, [
    "gitleaks.schema.json",
    "lychee.schema.json",
    "ruff.schema.json",
    "selene.schema.json",
    "stylua.schema.json",
    "ty.schema.json",
    "typos.schema.json",
  ]);
  for (const file of schemaFiles) {
    const schema = JSON.parse(readFileSync(path.join(SCHEMAS_DIR, file), "utf8"));
    assert.doesNotThrow(() => ajv.compile(schema), file);
  }
});

test("tombi.toml and every tracked standards TOML config pass offline schema validation", (t) => {
  if (!hasTombi()) {
    t.skip("tombi not installed");
    return;
  }
  const xdg = makeXdgConfig(t);
  const targets = [
    "components/tombi/tombi.toml",
    "_typos.toml",
    "ruff.toml",
    "components/ruff/ruff-complexity.toml",
    "components/ty/ty.toml",
    "lychee.toml",
    "components/lua/stylua.toml",
    "components/lua/selene.toml",
    ".gitleaks.toml",
    "components/lefthook/guardrails/gitleaks-content.toml",
    "pyproject.toml",
  ];
  const run = lintWithSchemas(xdg, REPO_ROOT, ...targets);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});

const SCHEMA_CASES = [
  {
    file: "_typos.toml",
    valid: '[default]\nlocale = "en-us"\nignore-hex = true\n',
    invalid: '[default]\nlocale = "mars"\n',
  },
  {
    file: "ruff.toml",
    valid:
      'line-length = 88\nextension = { rpy = "python" }\n\n[lint]\nselect = ["E"]\n\n[lint.flake8-annotations]\nallow-star-arg-any = true\n',
    invalid: 'line-length = "wide"\n',
  },
  {
    file: "ty.toml",
    valid: '[rules]\nimport-not-found = "error"\n',
    invalid: '[rules]\nimport-not-found = "invalid-level"\n',
  },
  {
    file: "lychee.toml",
    valid:
      'hidden = true\nbase_url = "https://example.com"\naccept = ["200..=299"]\n\n[header]\naccept = "text/html"\n',
    invalid: 'header = ["accept: text/html"]\n',
  },
  {
    file: "stylua.toml",
    valid: 'syntax = "Lua51"\ncolumn_width = 120\n',
    invalid: 'column_width = "wide"\n',
  },
  {
    file: "selene.toml",
    valid: 'std = "selene-std"\n\n[lints]\nmultiple_statements = "allow"\n',
    invalid: '[lints]\nmultiple_statements = "invalid"\n',
  },
  {
    file: ".gitleaks.toml",
    valid:
      'minVersion = "v8.25.0"\n\n[[allowlists]]\ntargetRules = ["demo"]\nregexes = ["^example$"]\n\n[[rules]]\nid = "demo"\nregex = "foo"\n',
    invalid: '[[allowlists]]\ntargetRules = "demo"\n',
  },
];

const OPEN_SCHEMA_UNLISTED_CASES = [
  { file: "_typos.toml", content: "[default]\nfuture_option = true\n" },
  { file: "ty.toml", content: "future_option = true\n" },
  { file: "lychee.toml", content: "future_option = true\n" },
  { file: "stylua.toml", content: "future_option = true\n" },
  { file: "selene.toml", content: 'std = "selene-std"\nfuture_option = true\n' },
  {
    file: ".gitleaks.toml",
    content: "future_option = true\n\n[[allowlists]]\nfuture_allow_option = true\n",
  },
];

test("every vendored schema accepts valid config and rejects invalid option types or values offline", (t) => {
  if (!hasTombi()) {
    t.skip("tombi not installed");
    return;
  }
  const xdg = makeXdgConfig(t);
  const work = mkdtempSync(path.join(os.tmpdir(), "tombi-cases-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  for (const { file, valid, invalid } of SCHEMA_CASES) {
    const target = path.join(work, file);
    writeFileSync(target, valid);
    const ok = lintWithSchemas(xdg, work, file);
    assert.equal(ok.status, 0, `${file} valid failed: ${ok.stdout}\n${ok.stderr}`);
    assert.doesNotMatch(`${ok.stdout}\n${ok.stderr}`, /::(?:warning|error)\b/u, file);

    writeFileSync(target, invalid);
    const bad = lintWithSchemas(xdg, work, file);
    assert.notEqual(bad.status, 0, `${file} invalid unexpectedly passed`);
    assert.match(`${bad.stdout}\n${bad.stderr}`, /jsonschema\//u, file);
  }
  for (const { file, content } of OPEN_SCHEMA_UNLISTED_CASES) {
    const target = path.join(work, file);
    writeFileSync(target, content);
    const ok = lintWithSchemas(xdg, work, file);
    assert.equal(ok.status, 0, `${file} unlisted key failed: ${ok.stdout}\n${ok.stderr}`);
    assert.doesNotMatch(`${ok.stdout}\n${ok.stderr}`, /::(?:warning|error)\b/u, file);
  }
});
