import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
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
  interpreterOf,
  loadLanguageCoverageRegistry,
  loadPipeline,
  main,
} from "./check-language-coverage.mjs";

const SCHEMA_PATH = path.join(import.meta.dirname, "language-coverage.schema.json");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(readJson(SCHEMA_PATH));

test("language-coverage.json conforms to language-coverage.schema.json with zero overlaps", () => {
  assert.equal(validate(readJson(DEFAULT_REGISTRY_PATH)), true, JSON.stringify(validate.errors));
  const registry = loadLanguageCoverageRegistry();
  assert.ok(registry.coveredExtensions.has(".ts"));
  assert.ok(registry.coveredExtensions.has(".py"));
  assert.ok(registry.coveredExtensions.has(".go"));
  assert.ok(registry.coveredExtensions.has(".cs"));
  assert.ok(registry.coveredFilenames.has("dockerfile"));
});

test("the schema refuses a missing check and an exclusion without a reason", () => {
  for (const spoil of [
    ({ coveredLanguages }) => {
      coveredLanguages.yaml.capabilities.formatter = "none";
    },
    ({ coveredLanguages }) => {
      coveredLanguages.yaml.capabilities.formatter = { reason: " " };
    },
    ({ exclude }) => {
      exclude.push({ globs: ["**/*.rs"] });
    },
    ({ exclude }) => {
      exclude.push({ globs: ["**/*.rs"], reason: "" });
    },
    (registry) => {
      registry.nonCodeExtensions = [".rs"];
    },
  ]) {
    const registry = readJson(DEFAULT_REGISTRY_PATH);
    spoil(registry);
    assert.equal(validate(registry), false, String(spoil));
  }
});

test("a registry with an exclusion without a reason, or of a checked type, does not load", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-registry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const load = (entry) => {
    const registry = readJson(DEFAULT_REGISTRY_PATH);
    registry.exclude.push(entry);
    const file = path.join(root, "registry.json");
    writeFileSync(file, JSON.stringify(registry));
    return loadLanguageCoverageRegistry(file);
  };
  assert.ok(load({ globs: ["**/*.rs"], reason: "Planted." }));
  assert.throws(() => load({ globs: ["**/*.rs"] }), /has no reason/u);
  assert.throws(
    () => load({ globs: ["**/*.PY"], reason: "Planted." }),
    /both checked and excluded/u,
  );
});

test("every file counts as checked, or as excluded under its reason", () => {
  const { exclude } = loadLanguageCoverageRegistry();
  const reasonOf = (glob) =>
    exclude.find(({ matchers }) => matchers.some((m) => m.test(glob))).reason;
  const { findings, stats } = evaluateLanguageCoverage({
    files: ["src/app.ts", "logo.PNG", "icon.jpg", "tests/fixtures/app.ts", "bin/setup.sh.tmpl"],
  });
  assert.deepEqual(findings, []);
  assert.deepEqual(stats, {
    checked: 1,
    excluded: { [reasonOf("a.png")]: 2, [reasonOf("fixtures/a")]: 1, [reasonOf("a.tmpl")]: 1 },
  });
});

test("a file that automation.json leaves out counts as excluded, with the reason given there", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-repository-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = async (exclude) => {
    const settings = { checks: { staticAnalysis: { tools: { ruff: { exclude } } } } };
    writeFileSync(path.join(root, "automation.json"), JSON.stringify(settings));
    let out = "";
    const code = await main(["--root", root, "--files-stdin", "--json"], {
      stdin: Readable.from(["src/app.py\nold/app.py\nOld/app.py\nold/app.rs\n"]),
      stdout: { write: (chunk) => (out += chunk) },
    });
    return { code, ...JSON.parse(out) };
  };
  const { code, findings, stats } = await run([
    { glob: "old/**", reason: "Frozen." },
    { glob: "src/**", rule: "F401", reason: "One rule only." },
  ]);
  assert.deepEqual(stats, { checked: 2, excluded: { "Frozen.": 1 } });
  assert.deepEqual([code, findings.map(({ file }) => file)], [1, ["old/app.rs"]]);
  await assert.rejects(run([{ glob: "old/**" }]), /exclude\[0\] must be/u);
});

const LEFT_OUT_BY_BIOME = [
  ["!dist", ["dist/a.js", "dist/b/c.js"], ["src/dist/a.js", "dist.js"]],
  ["!**/dist", ["dist/a.js", "src/dist/a.js"], ["src/dist.js"]],
  ["!!**/.cache", [".cache/a.js", "src/.cache/b/.c.js"], ["src/cache/a.js"]],
  ["!**/*.min.js", ["a.min.js", ".hidden/.b.min.js"], ["a.js", "a-min.js"]],
  ["!web/{a,sub/b}.{js,d.ts}", ["web/a.js", "web/sub/b.d.ts"], ["web/b.js", "Web/a.js"]],
];

async function runWithBiomeConfig(t, { files, config, name = "biome.jsonc" }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-biome-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, name), config);
  let out = "";
  const code = await main(["--root", root, "--files-stdin", "--json"], {
    stdin: Readable.from([files.join("\n")]),
    stdout: { write: (chunk) => (out += chunk) },
  });
  return { code, ...JSON.parse(out) };
}

test("a file that the repository's Biome file leaves out counts as excluded, with the reason above the entry", async (t) => {
  const reason = "outside-limit: the build writes it: https://example.com/build";
  for (const [pattern, left, read] of LEFT_OUT_BY_BIOME) {
    const config = `{ "files": { "includes": [\n"**",\n// ${reason}\n"${pattern}"\n] } }`;
    const { code, stats } = await runWithBiomeConfig(t, { files: [...left, ...read], config });
    assert.deepEqual(
      [code, stats],
      [0, { checked: read.length, excluded: { [reason]: left.length } }],
      pattern,
    );
  }
});

test("a Biome entry without a reason fails once it leaves out a file, and lets no unknown type pass", async (t) => {
  const config = '{ "files": { "includes": ["**", "!!.git", "!old"] } }';
  const run = (files, name) => runWithBiomeConfig(t, { files, config, name });
  assert.equal((await run(["src/a.js"])).code, 0);
  assert.equal(
    (await run(["old/a.png"])).code,
    1,
    "another exclusion gives no reason for this one",
  );
  const { code, findings } = await run(["old/a.js", "old/b.js", "old/c.rs"]);
  assert.equal(code, 1);
  assert.deepEqual(
    findings.map(({ rule, file }) => [rule, file]),
    [
      ["unexplained-exclusion", "biome.jsonc"],
      ["uncovered-language-extension", "old/c.rs"],
    ],
  );
  const plain = await run(["old/a.js"], "biome.json");
  assert.match(plain.findings[0].message, /'!old' .*first rename biome\.json to biome\.jsonc/u);
});

test("a repository's exclusion that matches no tracked file fails when all files are read", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-stale-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reason = "outside-limit: the build writes it: https://example.com/build";
  const exclude = ["old/**", "gone/**"].map((glob) => ({ glob, reason: "Frozen." }));
  const settings = { checks: { staticAnalysis: { tools: { ruff: { exclude } } } } };
  mkdirSync(path.join(root, "old"));
  writeFileSync(path.join(root, "old/app.py"), "");
  writeFileSync(path.join(root, "automation.json"), JSON.stringify(settings));
  writeFileSync(
    path.join(root, "biome.jsonc"),
    `{ "files": { "includes": ["**",\n// ${reason}\n"!old",\n// ${reason}\n"!moved"] } }`,
  );
  execFileSync("git", ["-C", root, "init", "--quiet"]);
  execFileSync("git", ["-C", root, "add", "."]);
  const run = async (...args) => {
    let out = "";
    await main(["--root", root, "--json", ...args], {
      stdin: Readable.from(["automation.json\n"]),
      stdout: { write: (chunk) => (out += chunk) },
    });
    return JSON.parse(out).findings.map(({ rule, file, message }) => [
      rule,
      file,
      /'([^']+)'/u.exec(message)[1],
    ]);
  };
  assert.deepEqual(await run(), [
    ["stale-exclusion", "automation.json", "gone/**"],
    ["stale-exclusion", "biome.jsonc", "!moved"],
  ]);
  assert.deepEqual(await run("--files-stdin"), []);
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
  const { findings } = evaluateLanguageCoverage({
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

test("evaluateLanguageCoverage passes cleanly on covered and excluded files", () => {
  const { findings } = evaluateLanguageCoverage({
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

test("interpreterOf names the program that runs a script", () => {
  for (const [line, expected] of [
    ["#!/bin/sh", "sh"],
    ["#! /bin/bash -eu", "bash"],
    ["#!/usr/bin/env node", "node"],
    ["#!/usr/bin/env -S bash -e", "bash"],
    ["#!/usr/bin/env -Sbash -e", "bash"],
    ["#!/usr/bin/env -u HOME LANG=C /opt/bin/python3 -I", "python3"],
    ["# shellcheck shell=bash", "bash"],
    ["# shellcheck disable=SC2034 shell=sh", "sh"],
    ["# a comment", null],
    ["", null],
  ]) {
    assert.equal(interpreterOf(line), expected, line);
  }
});

test("a template is judged by the type that it renders", () => {
  const files = [
    "bin/setup.sh.tmpl",
    "config/app.JSON.tmpl",
    "images/Dockerfile.tmpl",
    "dot_gitconfig.tmpl",
    "src/engine.unknowntype.tmpl",
  ];
  const { findings } = evaluateLanguageCoverage({ files });
  assert.deepEqual(
    findings.map(({ rule, file, extension }) => [rule, file, extension]),
    [["uncovered-language-extension", "src/engine.unknowntype.tmpl", ".unknowntype"]],
  );
});

test("a file without an extension passes only with a covered interpreter or a known name", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contents = {
    "bin/deploy": "#!/usr/bin/env bash\necho ok\n",
    "lib/helpers": "# shellcheck shell=sh\n",
    "images/Dockerfile": "FROM scratch\n",
    LICENSE: "MIT\n",
    ".gitignore": "dist\n",
    ".profile": "# shellcheck shell=sh\n",
    "docs/LICENSE": "#!/usr/bin/env node\n",
    "bin/tool": "#!/usr/bin/env node\nconsole.log(1)\n",
    "bin/report": "#!/usr/bin/python3\nprint(1)\n",
    Makefile: "all:\n\techo ok\n",
    "tests/fixtures/tool": "#!/usr/bin/env node\n",
    ".chezmoitemplates/part": "{{ .value }}\n",
  };
  for (const [name, text] of Object.entries(contents)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  symlinkSync("tool", path.join(root, "bin/link"));
  const files = [...Object.keys(contents), "bin/link", "bin/deleted"];
  const { findings } = evaluateLanguageCoverage({ files, root });
  assert.deepEqual(
    findings.map(({ rule, file }) => [rule, file]),
    [
      ["uncovered-script-interpreter", ".profile"],
      ["uncovered-script-interpreter", "docs/LICENSE"],
      ["uncovered-script-interpreter", "bin/tool"],
      ["uncovered-script-interpreter", "bin/report"],
      ["uncovered-filename", "Makefile"],
    ],
  );
  for (const { message } of findings) {
    assert.match(message, /Fix:.*Not a fix:/u);
  }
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
          x: {
            extensions,
            noCommitHook,
            capabilities: { formatter: { reason: "None." }, linter: "xlint" },
          },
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

test("a language with interpreters needs a hook job that takes files without an extension", () => {
  const registry = loadLanguageCoverageRegistry();
  const { "standards-lint-shell-extensionless": _omitted, ...hookJobs } = registry.raw.hookJobs;
  const pipeline = {
    "pre-commit": {
      jobs: Object.keys(hookJobs).map((name) => ({
        name,
        glob: name === "standards-lint-shell" ? ["*.{sh,bash}"] : ["*"],
      })),
    },
  };
  const findings = evaluateHookCoverage({
    registry: { raw: { ...registry.raw, hookJobs } },
    pipeline,
  });
  assert.ok(
    findings.some(({ message }) => /shell: no .* runs linter 'shellcheck' on x\./u.test(message)),
  );
});
