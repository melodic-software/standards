import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { gzipSync } from "node:zlib";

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
      coveredLanguages.yaml.tools.formatter = "none";
    },
    ({ coveredLanguages }) => {
      coveredLanguages.yaml.tools.formatter = { reason: " " };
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
    ({ coveredLanguages }) => {
      coveredLanguages.jq.tools.linter = { reason: "Planted." };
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
      "scripts/deploy.ps1",
      "game/play.gd",
      "queries/metrics.sql",
      "shaders/effect.gdshader",
      "assets/icon.svg",
      "demo.code-workspace",
      "setup/machine.winget",
      "data/records.jsonl",
      "docs/guide.md",
      "config/settings.toml",
      "assets/icon.webp",
    ],
  });
  assert.deepEqual(findings, []);
});

test("the settings files that the hooks and their documentation prescribe pass", (t) => {
  const contents = {
    ".sqruff": "[sqruff]\ndialect = postgres\n",
    ".lycheeignore": "https://example.com/\n",
    ".gitleaksignore": "abc:file:rule:1\n",
  };
  const root = createRepository(t, contents);
  const { findings } = evaluateLanguageCoverage({ files: Object.keys(contents), root });
  assert.deepEqual(findings, []);
});

test("a file that npm or NuGet locks counts as excluded, and other JSON as checked", () => {
  const files = ["package-lock.json", "src/packages.lock.json", "package.json"];
  const { findings, stats } = evaluateLanguageCoverage({ files });
  assert.deepEqual(findings, []);
  assert.deepEqual([stats.checked, Object.values(stats.excluded)], [1, [2]]);
});

test("a text file that a program reads has a reason of its own", () => {
  const files = [
    "notes.txt",
    "requirements-dev.txt",
    "BannedSymbols.production.txt",
    "default-filters.txt",
    "preferences.txt",
    "mail-condition.template.txt",
  ];
  const { stats } = evaluateLanguageCoverage({ files });
  assert.equal(Object.keys(stats.excluded).length, files.length);
});

test("code does not pass under the name of a settings file", () => {
  const files = ["tool.pl", "config.in", "config.cfg", "data.xml", "app.config", "a.mod", "a.sum"];
  const { findings } = evaluateLanguageCoverage({ files });
  assert.deepEqual(
    findings.map(({ file }) => file),
    files,
  );
});

function listReasons(value) {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    key === "reason" ? [child] : listReasons(child),
  );
}

test("every reason is one sentence and names no date, because nobody repeats a measurement", () => {
  const reasons = listReasons(readJson(DEFAULT_REGISTRY_PATH));
  assert.ok(reasons.length > 0);
  for (const reason of reasons) {
    assert.match(reason, /^[^\n]+\.$/u);
    assert.doesNotMatch(reason, /\.\s+\p{Lu}/u);
    assert.doesNotMatch(reason, /\b20\d\d\b/u);
  }
});

test("the first file of a type that no check selects fails", () => {
  const extensions = [".wgsl", ".scss", ".vue", ".svelte"];
  const { findings } = evaluateLanguageCoverage({ files: extensions.map((ext) => `src/a${ext}`) });
  assert.deepEqual(
    findings.map(({ rule, extension }) => [rule, extension]),
    extensions.map((extension) => ["uncovered-language-extension", extension]),
  );
});

function createRepository(t, contents) {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(contents)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

test("a C# or Razor file counts as checked only with a project in its folder or above it", (t) => {
  const root = createRepository(t, {
    "src/App/App.csproj": "<Project />",
    "src/App/Program.cs": "",
    "src/App/Pages/Deep/Page.razor": "",
    "src/Loose.cs": "",
    "src/Other/Beside.razor": "",
    "Top.cs": "",
    "windows/hidden-desktop.cs": "",
  });
  const files = [
    "src/App/Program.cs",
    "src/App/Pages/Deep/Page.razor",
    "src/Loose.cs",
    "src/Other/Beside.razor",
    "Top.cs",
    "windows/hidden-desktop.cs",
  ];
  const { findings, stats } = evaluateLanguageCoverage({ files, root });
  assert.deepEqual(
    findings.map(({ rule, file }) => [rule, file]),
    ["src/Loose.cs", "src/Other/Beside.razor", "Top.cs"].map((file) => [
      "missing-project-file",
      file,
    ]),
  );
  for (const { message } of findings) {
    assert.match(message, /Fix:.*Not a fix:/u);
  }
  assert.equal(stats.checked, 2);
  assert.match(Object.keys(stats.excluded).join("\n"), /^PowerShell compiles .* Add-Type/u);

  writeFileSync(path.join(root, "Top.csproj"), "<Project />");
  assert.deepEqual(evaluateLanguageCoverage({ files, root }).findings, []);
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

test("the check and the shell hooks know the same shells", () => {
  const rule = path.join(import.meta.dirname, "../lefthook/lib/shell-files.sh");
  const names = execFileSync("sh", ["-c", '. "$1" && printf %s "$shell_names"', "sh", rule], {
    encoding: "utf8",
  });
  const { interpreters } = readJson(DEFAULT_REGISTRY_PATH).coveredLanguages.shell;
  assert.deepEqual(new Set(interpreters), new Set(names.split("|")));
});

test("a template is judged by the type that it renders", () => {
  const files = [
    "bin/setup.sh.tmpl",
    "config/app.JSON.tmpl",
    "images/Dockerfile.tmpl",
    "etc/sshd_config.tmpl",
    "components/gitleaks/findings.tmpl",
    ".chezmoitemplates/part.sh",
    "src/engine.unknowntype.tmpl",
    "evil.rs.tmpl.tmpl",
    "evil.rs.json.template",
    ".chezmoitemplates/part.rs",
  ];
  const { findings } = evaluateLanguageCoverage({ files });
  assert.deepEqual(
    findings.map(({ rule, file, extension }) => [rule, file, extension]),
    [
      ["uncovered-language-extension", "src/engine.unknowntype.tmpl", ".unknowntype"],
      ["uncovered-language-extension", "evil.rs.tmpl.tmpl", ".rs"],
      ["uncovered-language-extension", "evil.rs.json.template", ".template"],
      ["uncovered-language-extension", ".chezmoitemplates/part.rs", ".rs"],
    ],
  );
});

test("a template whose name shows no type is judged by the interpreter after its template lines", (t) => {
  const contents = {
    "executable_deploy.tmpl": "#!/usr/bin/env ruby\nputs 1\n",
    "executable_setup.tmpl": "#!/usr/bin/env bash\necho ok\n",
    "dot_toolrc.tmpl": "[user]\n",
    "dot_profile.tmpl": "# shellcheck shell=zsh\n",
    "executable_later.tmpl": "{{- if .x -}}\n#!/usr/bin/env python3\n{{ end }}\n",
    "executable_late.tmpl": "{{- /* two\nlines */ -}}\n\n{{ if .x }}\n#!/bin/sh\n{{ end }}\n",
    "executable_text.tmpl": "{{ if .x }}\nprint(1)\n{{ end }}\n#!/bin/sh\n",
    "executable_plain.tmpl": "print(1)\n",
    ".chezmoitemplates/start": "#!/bin/bash\n",
    ".chezmoitemplates/body": "{{ .value }}\n",
    ".chezmoitemplates/ruby": "#!/usr/bin/env ruby\n",
    "executable_setup.sh.tmpl": "#!/usr/bin/env ruby\n",
  };
  const files = Object.keys(contents);
  const { findings, stats } = evaluateLanguageCoverage({
    files,
    root: createRepository(t, contents),
  });
  assert.deepEqual(
    findings.map(({ rule, file }) => [rule, file]),
    [
      ["uncovered-script-interpreter", "executable_deploy.tmpl"],
      ["uncovered-template", "dot_toolrc.tmpl"],
      ["uncovered-template", "dot_profile.tmpl"],
      ["uncovered-script-interpreter", "executable_later.tmpl"],
      ["uncovered-template", "executable_text.tmpl"],
      ["uncovered-template", "executable_plain.tmpl"],
      ["uncovered-script-interpreter", ".chezmoitemplates/ruby"],
    ],
  );
  for (const { message } of findings) {
    assert.match(message, /Fix:.*Not a fix:/u);
  }
  assert.deepEqual([stats.checked, Object.values(stats.excluded)], [0, [3, 2]]);
});

test("a file without an extension passes only with a covered interpreter or a known name", (t) => {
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
  const root = createRepository(t, contents);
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

test("a name keeps its backslash, and a name that tools misread fails", (t) => {
  const names = ["src\\deploy", "b\\fixtures\\evil.rs", "a\nb.md", "tab\there.js", "c\u0085.md"];
  const contents = Object.fromEntries(names.map((name) => [name, "#!/usr/bin/env node\n"]));
  const good = ["docs/a name.md", "docs/größe.md"];
  const root = createRepository(t, { ...contents, [good[0]]: "", [good[1]]: "" });
  const { findings, stats } = evaluateLanguageCoverage({ files: [...names, ...good], root });
  assert.deepEqual(
    findings.map(({ rule, file }) => [rule, file]),
    names.map((file) => ["unreadable-file-name", file]),
  );
  const shown = ["src\\\\deploy", "evil.rs", "a\\nb.md", "tab\\there.js", "c\\u0085.md"];
  for (const [index, { message }] of findings.entries()) {
    assert.ok(message.includes(shown[index]), message);
    assert.match(message, /^\P{Cc}*Fix:.*Not a fix:/u);
  }
  assert.deepEqual(stats, { checked: 2, excluded: {} });
});

test("only a Git link or a submodule has no content of its own", async (t) => {
  const root = createRepository(t, { "bin/tool": "#!/bin/sh\n", "bin/gone": "#!/bin/sh\n" });
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const commit = "1".repeat(40);
  symlinkSync("tool", path.join(root, "bin/link"));
  git("init", "-q");
  git("add", "--all");
  git("update-index", "--add", "--cacheinfo", `160000,${commit},lib/module`);
  rmSync(path.join(root, "bin/gone"));
  let out = "";
  const code = await main(["--root", root, "--json"], {
    stdout: { write: (text) => (out += text) },
  });
  const { excluded, checked } = JSON.parse(out).stats;
  const counts = Object.entries(excluded).map(([reason, count]) => [
    reason.split(" ", 3)[2],
    count,
  ]);
  assert.deepEqual(
    [code, checked, new Map(counts)],
    [
      0,
      1,
      new Map([
        ["the", 1],
        ["link", 2],
      ]),
    ],
  );
});

test("a name for empty files and a binary type are excluded only with such content", (t) => {
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize 12\n`;
  const root = createRepository(t, {
    "a/.gitkeep": "",
    "b/.gitkeep": "print(1)\n",
    "icon.png": Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    "large.png": pointer,
    "plain.pdf": "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n",
    "notes.pdf": "print(1)\n",
    "pdf.png": "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n",
    "app.py.png": "print(1)\n",
    "app.py.png.tmpl": "print(1)\n",
    "longer.png": `${pointer}print(1)\n`,
    "tests/fixtures/text.png": "print(1)\n",
  });
  symlinkSync("icon.png", path.join(root, "link.png"));
  const files = ["a/.gitkeep", "b/.gitkeep", "icon.png", "large.png", "link.png", "app.py.png"];
  files.push(
    "app.py.png.tmpl",
    "longer.png",
    "plain.pdf",
    "notes.pdf",
    "pdf.png",
    "tests/fixtures/text.png",
  );
  const { findings } = evaluateLanguageCoverage({ files, root });
  assert.deepEqual(
    findings.map(({ rule, file }) => [rule, file]),
    ["b/.gitkeep", "app.py.png", "app.py.png.tmpl", "longer.png", "notes.pdf", "pdf.png"].map(
      (file) => ["unexpected-content", file],
    ),
  );
  for (const { message } of findings) {
    assert.match(message, /Fix:.*Not a fix:/u);
  }
});

test("the registry states as data which content an excluded name needs", () => {
  const { exclude } = loadLanguageCoverageRegistry();
  const contentOf = (name) =>
    exclude.find(({ matchers }) => matchers.some((matcher) => matcher.test(name))).content;
  assert.deepEqual(["a/.gitkeep", "a.png", "a.tmpl", "a.txt"].map(contentOf), [
    "empty",
    "binary",
    "template",
    undefined,
  ]);
  const registry = readJson(DEFAULT_REGISTRY_PATH);
  registry.exclude[0].content = "text";
  assert.equal(validate(registry), false);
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

const hookFindings = ({ extensions = [".x"], noPreCommitHook, jobs, hookJobs }) =>
  evaluateHookCoverage({
    registry: {
      raw: {
        hookJobs: hookJobs ?? { "lint-x": { linter: ["xlint"] } },
        coveredLanguages: {
          x: {
            extensions,
            noPreCommitHook,
            tools: { formatter: { reason: "None." }, linter: "xlint" },
          },
        },
      },
    },
    pipeline: {
      "pre-commit": { jobs: [{ group: { jobs: jobs ?? [{ name: "lint-x", glob: ["**/*.x"] }] } }] },
    },
  }).map((finding) => finding.rule);

test("a linter with no hook and no reason fails", () => {
  assert.deepEqual(hookFindings({ jobs: [], hookJobs: {} }), ["language-hook-missing"]);
});

test("a linter with no hook passes with a reason", () => {
  assert.deepEqual(
    hookFindings({ jobs: [], hookJobs: {}, noPreCommitHook: { linter: { xlint: "Too slow." } } }),
    [],
  );
});

test("a reason for a tool that a hook runs, or that the language does not name, is stale", () => {
  assert.deepEqual(hookFindings({ noPreCommitHook: { linter: { xlint: "Too slow." } } }), [
    "language-hook-reason-stale",
  ]);
  assert.deepEqual(hookFindings({ noPreCommitHook: { linter: { other: "Too slow." } } }), [
    "language-hook-reason-stale",
  ]);
});

test("a reason for the formatter does not excuse the same tool as a linter", () => {
  const tools = { formatter: "xtool", linter: "xtool" };
  const noPreCommitHook = { formatter: { xtool: "Lints only." } };
  const registry = (hookJobs) => ({
    raw: { hookJobs, coveredLanguages: { x: { extensions: [".x"], noPreCommitHook, tools } } },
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
    hookFindings({ extensions: [".x", ".y"], noPreCommitHook: { linter: { xlint: "Partly." } } }),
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

test("a language with interpreters needs a hook job that takes files without an extension", async () => {
  const registry = loadLanguageCoverageRegistry();
  const { "standards-lint-shell-extensionless": _omitted, ...hookJobs } = registry.raw.hookJobs;
  const findings = evaluateHookCoverage({
    registry: { raw: { ...registry.raw, hookJobs } },
    pipeline: await loadPipeline(DEFAULT_PIPELINE_PATH),
  });
  assert.ok(
    findings.some(({ message }) => /shell: no .* runs linter 'shellcheck' on x\./u.test(message)),
  );
});

test("one linter is enough for files without an extension, but not for an extension", () => {
  const findingsWith = (jobs, noPreCommitHook) =>
    evaluateHookCoverage({
      registry: {
        raw: {
          hookJobs: { all: { linter: ["whole"] }, some: { linter: ["partial"] } },
          coveredLanguages: {
            x: {
              extensions: [".x"],
              interpreters: ["x"],
              noPreCommitHook,
              tools: { linter: "whole+partial" },
            },
          },
        },
      },
      pipeline: { "pre-commit": { jobs } },
    }).map(({ rule }) => rule);
  const all = { name: "all" };
  const some = { name: "some", glob: ["*.x"] };
  const unused = { name: "some", glob: ["*.y"] };
  assert.deepEqual(findingsWith([all, some]), []);
  assert.deepEqual(findingsWith([{ ...some, name: "all" }, some]), [
    "language-hook-missing",
    "language-hook-missing",
  ]);
  assert.deepEqual(findingsWith([all, unused]), ["language-hook-missing"]);
  assert.deepEqual(findingsWith([all, unused], { linter: { partial: "Too slow." } }), []);
});

const PROGRAM = "vendor/tool/bin";
const ARCHIVE = "tests/fixtures/pack.txt";
const ARCHIVE_AT_TOP = "schema.graphql.gz";
const archive = gzipSync("type Query");
const program = Buffer.concat([
  Buffer.from("7f454c4602010100", "hex"),
  Buffer.alloc(8),
  Buffer.from("02003e0001000000", "hex"),
  Buffer.alloc(40),
]);
const javaArchive = Buffer.concat([
  Buffer.from("504b03040a00000000000000000000000000000000000000000009000400", "hex"),
  Buffer.from("META-INF/"),
  Buffer.from("feca0000", "hex"),
]);

function repositoryWithBinaries(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-binaries-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contents = {
    [PROGRAM]: program,
    [ARCHIVE]: archive,
    [ARCHIVE_AT_TOP]: archive,
    "vendor/tool/cache.pyc": Buffer.from("2b0e0d0a00000000", "hex"),
    "vendor/tool/index.js": "export {};\n",
    "tests/fixtures/nul.txt": "a\0b",
    "tests/fixtures/icon.png": Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
  };
  for (const [name, content] of Object.entries(contents)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return { root, files: Object.keys(contents) };
}

const rulesByFile = ({ findings }) => findings.map(({ rule, file }) => [rule, file]);

test("a program and an archive fail in every folder, also under another name", (t) => {
  const result = evaluateLanguageCoverage(repositoryWithBinaries(t));
  assert.deepEqual(rulesByFile(result), [
    ["committed-binary", PROGRAM],
    ["committed-binary", ARCHIVE],
    ["committed-binary", ARCHIVE_AT_TOP],
    ["committed-binary", "vendor/tool/cache.pyc"],
  ]);
  for (const { message } of result.findings) {
    assert.match(message, /Fix:.*Not a fix:/u);
  }
});

test("the registry lets a repository store archives and unknown files, but no program", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "language-coverage-data-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, ...args]);
  const [{ repo, globs, reason }] = readJson(DEFAULT_REGISTRY_PATH).repositoryExclusions;
  const inStore = (name) => globs[0].replace("**", name).replace("*", "a");
  const beside = "assets/scene.zip";
  const data = {
    [inStore("scene.zip")]: archive,
    [inStore("scene.blend")]: Buffer.from([0, 1, 2]),
  };
  const executables = { [inStore("tool.bin")]: program, [inStore("tool.zip")]: javaArchive };
  const record = inStore("scene.zip.provenance.json");
  const contents = { ...data, ...executables, [beside]: archive, [record]: "{}\n" };
  mkdirSync(path.join(root, path.dirname(inStore("a"))), { recursive: true });
  for (const [file, content] of Object.entries(contents)) {
    writeFileSync(path.join(root, file), content);
  }
  const files = Object.keys(contents);
  const run = () => evaluateLanguageCoverage({ files, root });
  const refuse = (names) => names.map((file) => ["committed-binary", file]);
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/melodic-software/other");
  assert.deepEqual(rulesByFile(run()), refuse(files.filter((file) => file !== record)));
  for (const url of [`https://github.com/${repo}`, `git@github.com:${repo}.git`]) {
    git("remote", "set-url", "origin", url);
    const result = run();
    assert.deepEqual(rulesByFile(result), refuse([...Object.keys(executables), beside]));
    assert.deepEqual(result.stats, { checked: 1, excluded: { [reason]: 2 } });
  }
});

test("a listed file passes with its checksum, and fails once it has another content", (t) => {
  const { root } = repositoryWithBinaries(t);
  const registry = loadLanguageCoverageRegistry();
  const sha256 = createHash("sha256").update(archive).digest("hex");
  const reason = "Planted.";
  registry.raw.binaries.exceptions = [{ file: ARCHIVE_AT_TOP, sha256, reason }];
  const judge = () => evaluateLanguageCoverage({ files: [ARCHIVE_AT_TOP], root, registry });
  assert.deepEqual(judge(), { findings: [], stats: { checked: 0, excluded: { [reason]: 1 } } });

  writeFileSync(path.join(root, ARCHIVE_AT_TOP), gzipSync("type Mutation"));
  assert.deepEqual(rulesByFile(judge()), [["digest-mismatch", ARCHIVE_AT_TOP]]);
});

test("the schema refuses an exception without an address or with a short checksum", () => {
  for (const spoil of [
    (entry) => {
      delete entry.url;
    },
    (entry) => {
      entry.sha256 = "abc";
    },
  ]) {
    const registry = readJson(DEFAULT_REGISTRY_PATH);
    const entry = {
      file: "a.gz",
      url: "https://example.com/a.gz",
      sha256: "0".repeat(64),
      reason: "Planted.",
    };
    registry.binaries.exceptions = [entry];
    assert.equal(validate(registry), true, JSON.stringify(validate.errors));
    spoil(entry);
    assert.equal(validate(registry), false, String(spoil));
  }
});
