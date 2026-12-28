import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_PIPELINE_PATH,
  DEFAULT_REGISTRY_PATH,
  evaluateHookCoverage,
  evaluateLanguageCoverage,
  extractNormalizedExtension,
  loadLanguageCoverageRegistry,
  loadPipeline,
  main,
} from "./check-language-coverage.mjs";

const SCHEMA_PATH = path.join(import.meta.dirname, "language-coverage.schema.json");

test("language-coverage.json conforms to language-coverage.schema.json with zero overlaps", () => {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
  const data = JSON.parse(readFileSync(DEFAULT_REGISTRY_PATH, "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validate = ajv.compile(schema);
  assert.equal(validate(data), true, JSON.stringify(validate.errors));
  const registry = loadLanguageCoverageRegistry();
  assert.ok(registry.coveredExtensions.has(".ts"));
  assert.ok(registry.coveredExtensions.has(".py"));
  assert.ok(registry.coveredExtensions.has(".go"));
  assert.ok(registry.coveredExtensions.has(".cs"));
  assert.ok(registry.coveredFilenames.has("dockerfile"));
});

test("extractNormalizedExtension handles dotfiles, nested paths, and extensionless files", () => {
  assert.deepEqual(extractNormalizedExtension(".editorconfig"), { base: ".editorconfig", ext: "" });
  assert.deepEqual(extractNormalizedExtension(".github/workflows/ci.yml"), {
    base: "ci.yml",
    ext: ".yml",
  });
  assert.deepEqual(extractNormalizedExtension("a/.markdownlint-cli2.jsonc"), {
    base: ".markdownlint-cli2.jsonc",
    ext: ".jsonc",
  });
  assert.deepEqual(extractNormalizedExtension("images/ci/Dockerfile"), {
    base: "Dockerfile",
    ext: "",
  });
});

test("evaluateLanguageCoverage fails closed with A2 Fix message on unmapped source extensions", () => {
  const findings = evaluateLanguageCoverage({
    files: [
      "src/app.ts",
      "scripts/run.sh",
      "images/Dockerfile",
      "assets/logo.png",
      "tests/fixtures/sample.rs",
      "src/main.rs",
      "native/engine.cpp",
    ],
  });
  assert.equal(findings.length, 2);
  assert.deepEqual(
    findings.map((f) => `${f.file}:${f.extension}`),
    ["src/main.rs:.rs", "native/engine.cpp:.cpp"],
  );
  for (const item of findings) {
    assert.match(item.message, /Fix:/u);
    assert.match(item.message, /Not a fix:/u);
  }
});

test("evaluateLanguageCoverage passes cleanly on all covered, advisory, and non-code files", () => {
  const findings = evaluateLanguageCoverage({
    files: [
      "src/index.mjs",
      "pkg/main.go",
      "scripts/tool.py",
      "src/App.cs",
      "scripts/deploy.ps1",
      "game/play.gd",
      "queries/metrics.sql",
      "docs/guide.md",
      "config/settings.toml",
      "assets/icon.webp",
    ],
  });
  assert.deepEqual(findings, []);
});

test("CLI supports --files-stdin and --json with deterministic exit codes", async () => {
  let out = "";
  let err = "";
  const io = (text) => ({
    stdin: Readable.from([text]),
    stdout: {
      write: (chunk) => {
        out += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        err += chunk;
      },
    },
  });

  const okCode = await main(["--files-stdin", "--json"], io("src/app.ts\ndocs/README.md\n"));
  assert.equal(okCode, 0, err);
  assert.equal(JSON.parse(out).ok, true);

  out = "";
  err = "";
  const failCode = await main(["--files-stdin", "--json"], io("src/app.ts\nsrc/lib.zig\n"));
  assert.equal(failCode, 1);
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.findings[0].extension, ".zig");
});

const hookFindings = ({ extensions = [".x"], noCommitHook, jobs, hookJobs }) =>
  evaluateHookCoverage({
    registry: {
      raw: {
        hookJobs: hookJobs ?? { "lint-x": { linter: ["xlint"] } },
        coveredLanguages: {
          x: { extensions, noCommitHook, capabilities: { formatter: "none", linter: "xlint" } },
        },
      },
    },
    pipeline: {
      "pre-commit": {
        jobs: [{ group: { jobs: jobs ?? [{ name: "lint-x", glob: ["**/*.x"] }] } }],
      },
    },
  }).map((finding) => finding.rule);

test("a linter with no hook and no reason fails", () => {
  assert.deepEqual(hookFindings({ jobs: [], hookJobs: {} }), ["language-hook-missing"]);
});

test("a linter with no hook passes with a reason", () => {
  assert.deepEqual(
    hookFindings({ jobs: [], hookJobs: {}, noCommitHook: { linter: { xlint: "Too slow." } } }),
    [],
  );
});

test("a reason for a tool that a hook runs, or that no capability names, is stale", () => {
  assert.deepEqual(hookFindings({ noCommitHook: { linter: { xlint: "Too slow." } } }), [
    "language-hook-reason-stale",
  ]);
  assert.deepEqual(hookFindings({ noCommitHook: { linter: { other: "Too slow." } } }), [
    "language-hook-reason-stale",
  ]);
});

test("a reason for the formatter does not excuse the same tool as a linter", () => {
  const capabilities = { formatter: "xtool", linter: "xtool" };
  const noCommitHook = { formatter: { xtool: "Lints only." } };
  const registry = (hookJobs) => ({
    raw: { hookJobs, coveredLanguages: { x: { extensions: [".x"], noCommitHook, capabilities } } },
  });
  const pipeline = { "pre-commit": { jobs: [{ name: "lint-x" }] } };
  const rules = (hookJobs) =>
    evaluateHookCoverage({ registry: registry(hookJobs), pipeline }).map(({ rule }) => rule);
  assert.deepEqual(rules({ "lint-x": { linter: ["xtool"] } }), []);
  assert.deepEqual(rules({}), ["language-hook-missing"]);
});

test("the glob of a hook job must cover every extension of the language", () => {
  assert.deepEqual(hookFindings({}), []);
  assert.deepEqual(hookFindings({ extensions: [".x", ".y"] }), ["language-hook-missing"]);
  assert.deepEqual(
    hookFindings({ extensions: [".x", ".y"], noCommitHook: { linter: { xlint: "Partly." } } }),
    ["language-hook-missing", "language-hook-reason-stale"],
  );
  assert.deepEqual(hookFindings({ jobs: [{ name: "lint-x", exclude: ["**/*.*"] }] }), [
    "language-hook-missing",
  ]);
});

test("a hookJobs entry for a job that the pipeline does not have fails", () => {
  assert.deepEqual(hookFindings({ jobs: [] }), [
    "language-hook-job-unknown",
    "language-hook-missing",
  ]);
});

test("the real registry matches the real pipeline", async () => {
  const findings = evaluateHookCoverage({
    registry: loadLanguageCoverageRegistry(),
    pipeline: await loadPipeline(DEFAULT_PIPELINE_PATH),
  });
  assert.deepEqual(findings, []);
});
