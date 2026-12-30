import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { pathToFileURL } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";

import { runGit } from "../glossary-policy/lib/markdown-files.mjs";
import {
  commitFiles,
  git,
  useDirectory,
  useRepository,
  writeFiles,
} from "../policy-ratchets/test-repository.mjs";
import { CHECK_ID, checkRepository, main, PREFLIGHT_SCHEMA_VERSION } from "./check-adrs.mjs";
import {
  DEFAULT_POLICY_PATH,
  REPO_CONFIG_RELATIVE_PATH,
  validatePolicyOverride,
} from "./lib/config.mjs";
import { validateAdrs } from "./lib/validate.mjs";

const GOOD = path.join(import.meta.dirname, "fixtures/good");
const BAD = path.join(import.meta.dirname, "fixtures/bad");
const TEMPLATE = readFileSync(path.join(import.meta.dirname, "template.md"), "utf8");
const TEMPLATE_URL_RE =
  /https:\/\/raw\.githubusercontent\.com\/melodic-software\/standards\/main\/(\S+\.md)$/u;
const POLICY = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));
const A = "docs/adr/0001-a.md";
const B = "docs/adr/0001-b.md";
const C = "docs/adr/0002-c.md";

function findings(files, overrides = {}) {
  return validateAdrs({ files, config: { ...POLICY, ...overrides } }).findings;
}

async function cli(repoRoot, args = [], input = "") {
  let stdout = "";
  let stderr = "";
  const code = await main(["--repo", repoRoot, ...args], {
    stdin: Readable.from([input]),
    stdout: {
      write(chunk) {
        stdout += chunk;
      },
    },
    stderr: {
      write(chunk) {
        stderr += chunk;
      },
    },
  });
  return { code, stdout, stderr };
}

test("valid records link to each other and fence examples without creating findings", async () => {
  const result = await checkRepository({ repoRoot: GOOD });
  assert.equal(result.stats.adrCount, 2);
  assert.deepEqual(result.findings, []);
  assert.match(result.notes.join(" "), /\.git/u);
});

test("bad fixtures give actionable findings on the original lines", async () => {
  const { findings: items } = await checkRepository({ repoRoot: BAD });
  assert.deepEqual(
    items.map(({ rule, line, severity }) => [rule, line, severity]),
    [
      ["numbered-h1", 1, "error"],
      ["forbidden-metadata", 3, "error"],
      ["forbidden-metadata", 4, "error"],
      ["raw-date", 4, "error"],
      ["extra-subheading", 6, "warning"],
      ["duplicate-number", 1, "error"],
      ["non-adr-file", 1, "error"],
    ],
  );
  for (const item of items) {
    assert.ok(item.file.startsWith("docs/adr/"));
    assert.ok(item.message.length > 0);
    assert.match(item.remediation, /^Fix: \S/u);
    assert.equal(Object.hasOwn(item, "relatedFiles"), false);
  }
});

test("each finding about the format or name of a record leads to the template", async () => {
  const { findings: items } = await checkRepository({ repoRoot: BAD });
  const repoRoot = path.join(import.meta.dirname, "../..");
  for (const { rule, remediation } of items.filter((item) => item.rule !== "duplicate-number")) {
    const [, file] = TEMPLATE_URL_RE.exec(remediation) ?? assert.fail(`${rule}: ${remediation}`);
    assert.equal(readFileSync(path.join(repoRoot, file), "utf8"), TEMPLATE);
  }
});

test("a record made from the template passes only without the admission test", () => {
  const [title, text] = TEMPLATE.match(/\{.+\}/gu);
  const filled = TEMPLATE.replace(title, "Use one queue").replace(
    text,
    "Two queues lost messages.",
  );
  for (const start of ["", "\u{feff}"]) {
    const [item, ...others] = findings({ [A]: start + filled });
    assert.deepEqual(others, []);
    assert.deepEqual([item.rule, item.line, item.severity], ["admission-comment", 1, "error"]);
  }
  const record = filled.slice(filled.indexOf("-->") + "-->".length).trimStart();
  assert.equal(record, "# Use one queue\n\nTwo queues lost messages.\n");
  assert.deepEqual(findings({ [A]: record }), []);
});

test("a record may quote the admission test or hold another comment", () => {
  const text = [
    "# Keep the ADR admission test in the template",
    "",
    "<!-- markdownlint-disable MD013 -->",
    "",
    "The comment `<!-- ADR admission test` stays in one file.",
    "",
    "    <!-- ADR admission test -->",
    "",
    "```md",
    TEMPLATE,
    "```",
  ].join("\n");
  assert.deepEqual(findings({ [A]: text }), []);
});

test("only matching direct children of the configured directory count as records", () => {
  const invalid = ["index.md", "0003-Upper.md", "template.txt", "001-b.md", "sub/0001-a.md"];
  const files = Object.fromEntries(invalid.map((name) => [`docs/adr/${name}`, "Status: draft"]));
  files["docs/adrs/README.md"] = "Status: draft";
  files["docs/adr/0000-lower-2.md"] = "# Decide";
  assert.deepEqual(
    findings(files).map((item) => item.rule),
    invalid.map(() => "non-adr-file"),
  );
  assert.deepEqual(findings(files, { forbidNonAdrFilesInDirectory: false }), []);
  const custom = { adrDirectory: "decisions", fileNamePattern: "^record[.]md$" };
  const [item] = findings({ ...files, "decisions/record.md": "Status: draft" }, custom);
  assert.equal(item.file, "decisions/record.md");
  assert.equal(item.rule, "forbidden-metadata");
});

test("only the first H1 is checked for a bare number or an ADR prefix", () => {
  for (const title of ["0001 Use queues", "ADR-0001: Use queues", "ADR 1 Use queues"]) {
    const files = { [A]: `Intro\n\n# ${title}\n` };
    const [item] = findings(files);
    assert.equal(item.rule, "numbered-h1");
    assert.equal(item.line, 3);
    assert.deepEqual(findings(files, { forbidNumberedH1: false }), []);
  }
  assert.deepEqual(findings({ [A]: "# Use ADR 1\n\n# ADR 2" }), []);
});

test("metadata checks cover every prefix, including bold keys and front matter", () => {
  const lines = POLICY.forbiddenMetadataPrefixes.flatMap((key) => [
    key,
    `**${key}** value`,
    `**${key.slice(0, -1)}**: value`,
    `- ${key} value`,
    `> **${key}** value`,
  ]);
  const files = { [A]: [...lines, "A Status: example", "~~~", "Date: today", "~~~"].join("\n") };
  assert.deepEqual(
    findings(files).map((item) => item.line),
    lines.map((_, index) => index + 1),
  );
  assert.deepEqual(findings(files, { forbiddenMetadataPrefixes: [] }), []);
  assert.equal(findings({ [A]: "---\nStatus: draft\n---\n# Record" })[0].line, 2);
});

test("allowed date spans never hide other dates on the line", () => {
  const files = {
    [A]: [
      "MCP 2026-07-28, [spec](https://example.org/2026-07-28), http://example.org/2026-07-28.",
      "MCP 2026-07-28 changed on 2026-08-01.",
      "~~~~",
      "2026-07-28",
      "~~~",
      "2026-07-28",
      "~~~~",
      "Version 2026-07-28",
    ].join("\r\n"),
  };
  assert.deepEqual(
    findings(files).map(({ rule, line }) => [rule, line]),
    [
      ["raw-date", 2],
      ["raw-date", 8],
    ],
  );
  assert.deepEqual(findings(files, { forbidRawDates: false }), []);
  assert.equal(findings({ [A]: "MCP 2026-07-28" }, { allowedDatePatterns: [] }).length, 1);
});

test("extra ATX subheadings respect configured severity and file exemptions", () => {
  const files = {
    [A]: "## CONSIDERED OPTIONS\n## consequences\n## Confirmation\n### Detail\n## Risk",
  };
  const [warning] = findings(files);
  assert.equal(warning.severity, "warning");
  assert.equal(warning.line, 5);
  assert.equal(findings(files, { extraSubheadingsSeverity: "error" })[0].severity, "error");
  assert.deepEqual(findings(files, { extraSubheadingsSeverity: "off" }), []);
  assert.deepEqual(findings(files, { allowExtraSubheadingsFiles: [A] }), []);
});

test("Confirmation subheading is allowed by default policy without warnings", () => {
  assert.ok(POLICY.allowedSubheadings.includes("Confirmation"));
  const files = {
    [A]: [
      "# Share a transport",
      "",
      "Both clients use the same connection pool.",
      "",
      "## Considered options",
      "",
      "- Separate pools would leave more idle connections open.",
      "",
      "## Confirmation",
      "",
      "Verified by the shared transport integration check.",
    ].join("\n"),
  };
  assert.deepEqual(findings(files), []);
});

test("a record may have any length", () => {
  assert.deepEqual(findings({ [A]: `# Decide\n\n${"word ".repeat(10_000)}` }), []);
});

test("a duplicate baseline covers exactly the listed files sharing a number", () => {
  const files = { [A]: "# One", [B]: "# Two", [C]: "# Other" };
  const baseline = { allowDuplicateBaselines: [A, B] };
  assert.deepEqual(findings(files, baseline), []);
  assert.deepEqual(findings(files, { forbidDuplicateNumbers: false }), []);
  assert.equal(findings(files, { allowDuplicateBaselines: [A] })[0].rule, "duplicate-number");
  const third = "docs/adr/0001-c.md";
  assert.ok(
    findings({ ...files, [third]: "# Third" }, baseline).some((item) => item.file === third),
  );
});

test("both baselines shrink on deletion and correction, even with no ADRs", () => {
  for (const key of ["allowDuplicateBaselines", "allowExtraSubheadingsFiles"]) {
    const baseline = { [key]: [A] };
    for (const files of [{}, { [A]: "# Short decision" }]) {
      const items = findings(files, baseline);
      assert.equal(items.length, 1);
      assert.equal(items[0].rule, "stale-baseline");
      assert.equal(items[0].severity, "error");
      assert.ok(items[0].remediation.includes(key));
      assert.ok(items[0].remediation.includes(A));
      assert.deepEqual(findings(files, { ...baseline, requireStaleBaselineCleanup: false }), []);
    }
  }
});

test("changed paths retain related duplicates and deletions", async (t) => {
  const repoRoot = useDirectory(t);
  writeFiles(repoRoot, {
    [A]: "# One",
    [B]: "# Two",
    [C]: "# Other",
  });
  const scoped = async (...changedFiles) => {
    const result = await checkRepository({ repoRoot, changedFiles });
    return result.findings.map((item) => item.rule);
  };
  assert.deepEqual(await scoped(), []);
  assert.deepEqual(await scoped("other.txt"), []);
  assert.deepEqual(await scoped(A), ["duplicate-number"]);
  assert.deepEqual(await scoped(B), ["duplicate-number"]);
  assert.deepEqual(await scoped(C), []);
  assert.deepEqual(await scoped(REPO_CONFIG_RELATIVE_PATH), ["duplicate-number"]);
  writeFiles(repoRoot, {
    [REPO_CONFIG_RELATIVE_PATH]: JSON.stringify({
      allowDuplicateBaselines: [A, B],
    }),
  });
  assert.deepEqual(await scoped(REPO_CONFIG_RELATIVE_PATH), []);
  git(repoRoot, "init", "-q");
  commitFiles(repoRoot, {});
  git(repoRoot, "rm", "-q", B);
  assert.deepEqual(await scoped(B), ["stale-baseline", "stale-baseline"]);
});

test("first-parent history distinguishes renames, same-commit replacements and later reuse", async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  commitFiles(repoRoot, { [A]: "# Original", [C]: "# Initial" });
  git(repoRoot, "mv", A, B);
  commitFiles(repoRoot, {});
  assert.deepEqual((await checkRepository({ repoRoot })).findings, []);

  git(repoRoot, "rm", "-q", B);
  commitFiles(repoRoot, { [A]: "# Entirely different decision" });
  git(repoRoot, "rm", "-q", C);
  commitFiles(repoRoot, {});
  writeFiles(repoRoot, { [C]: "# Revived" });
  const result = await checkRepository({ repoRoot });
  assert.deepEqual(result.notes, []);
  assert.deepEqual(
    result.findings.map(({ rule, file }) => [rule, file]),
    [
      ["reused-retired-number", A],
      ["reused-retired-number", C],
    ],
  );
  writeFiles(repoRoot, {
    [REPO_CONFIG_RELATIVE_PATH]: JSON.stringify({ forbidReusedRetiredNumbers: false }),
  });
  assert.deepEqual((await checkRepository({ repoRoot })).findings, []);
});

test("renumbering retires the old number even when Git recognizes a rename", async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  commitFiles(repoRoot, { [A]: "# Original" });
  git(repoRoot, "mv", A, C);
  commitFiles(repoRoot, {});
  writeFiles(repoRoot, { [B]: "# Reused" });
  const { findings: items } = await checkRepository({ repoRoot });
  assert.deepEqual(
    items.map((item) => item.file),
    [B],
  );
  assert.equal(items[0].rule, "reused-retired-number");
});

test("a change reports a reused number only with its record or the policy file", async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  commitFiles(repoRoot, { [A]: "# Original" });
  git(repoRoot, "rm", "-q", A);
  commitFiles(repoRoot, {});
  commitFiles(repoRoot, { [A]: "# Reused", "README.md": "# Unrelated" });
  const historyReads = async (...changedFiles) => {
    const reads = [];
    const gitPort = (root, args) => {
      reads.push(args);
      return runGit(root, args);
    };
    const { findings: items } = await checkRepository({ repoRoot, changedFiles, gitPort });
    return { rules: items.map(({ rule }) => rule), readsHistory: reads.length > 0 };
  };
  const reused = { rules: ["reused-retired-number"], readsHistory: true };
  assert.deepEqual(await historyReads(A), reused);
  assert.deepEqual(await historyReads("README.md", A), reused);
  assert.deepEqual(await historyReads(REPO_CONFIG_RELATIVE_PATH), reused);
  assert.deepEqual(await historyReads("README.md"), { rules: [], readsHistory: false });
});

test("only deletions on the first-parent path retire numbers", async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  commitFiles(repoRoot, { [A]: "# Keep", [C]: "# Retire" });
  git(repoRoot, "checkout", "-q", "-b", "proposal");
  git(repoRoot, "rm", "-q", A);
  commitFiles(repoRoot, {});
  git(repoRoot, "rm", "-q", C);
  commitFiles(repoRoot, { [A]: "# Keep" });
  git(repoRoot, "checkout", "-q", "main");
  git(repoRoot, "merge", "--no-ff", "-q", "-m", "merge proposal", "proposal");
  writeFiles(repoRoot, { [C]: "# Reuse" });
  const result = await checkRepository({ repoRoot });
  assert.deepEqual(
    result.findings.map(({ file, rule }) => [file, rule]),
    [[C, "reused-retired-number"]],
  );
});

test("deleting one duplicate leaves the surviving record in force", async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  commitFiles(repoRoot, { [A]: "# Keep", [B]: "# Drop" });
  git(repoRoot, "rm", "-q", B);
  commitFiles(repoRoot, {});
  assert.deepEqual((await checkRepository({ repoRoot })).findings, []);
});

test("a shallow clone skips history with a note and still checks current files", async (t) => {
  const { parent, rootDir } = useRepository(t);
  commitFiles(rootDir, { [A]: "# Original" });
  git(rootDir, "rm", "-q", A);
  commitFiles(rootDir, { [B]: "Date: today" });
  const repoRoot = path.join(parent, "clone");
  git(parent, "clone", "-q", "--depth=1", pathToFileURL(rootDir).href, repoRoot);
  const result = await checkRepository({ repoRoot });
  assert.match(result.notes.join(" "), /shallow/u);
  assert.deepEqual(
    result.findings.map((item) => item.rule),
    ["forbidden-metadata"],
  );
});

test("the published schema and runtime reject bad overrides and unsafe paths", () => {
  const schema = JSON.parse(readFileSync(path.join(import.meta.dirname, POLICY.$schema), "utf8"));
  const validate = new Ajv2020({ strict: true }).compile(schema);
  assert.ok(validate(POLICY));
  assert.doesNotThrow(() => validatePolicyOverride(POLICY, "test", { requireAll: true }));
  const invalid = [
    null,
    { unknown: false },
    { schemaVersion: 2 },
    { forbidRawDates: "true" },
    { extraSubheadingsSeverity: "ignore" },
    { allowedSubheadings: [" "] },
    { forbiddenMetadataPrefixes: ["Key:", "Key:"] },
    { adrDirectory: "docs/../adr" },
    { adrDirectory: "C:/adr" },
    { adrDirectory: "docs//adr" },
    { allowExtraSubheadingsFiles: ["/tmp/other.md"] },
    { allowExtraSubheadingsFiles: ["./other.md"] },
    { allowDuplicateBaselines: ["docs\\other.md"] },
  ];
  for (const config of invalid) {
    assert.equal(validate(config), false, JSON.stringify(config));
    assert.throws(() => validatePolicyOverride(config));
  }
  assert.throws(() => validatePolicyOverride({ fileNamePattern: "[" }), /fileNamePattern/u);
  assert.throws(
    () => validatePolicyOverride({ allowedDatePatterns: ["("] }),
    /allowedDatePatterns/u,
  );
});

test("repo config precedes explicit CLI overrides and invalid configuration fails closed", async (t) => {
  const repoRoot = useDirectory(t);
  const configPath = path.join(repoRoot, "override.json");
  writeFiles(repoRoot, {
    [A]: "## Custom",
    [REPO_CONFIG_RELATIVE_PATH]: JSON.stringify({ extraSubheadingsSeverity: "error" }),
    "override.json": JSON.stringify({ extraSubheadingsSeverity: "off" }),
  });
  assert.equal((await cli(repoRoot)).code, 1);
  assert.equal((await cli(repoRoot, ["--config", configPath])).code, 0);
  writeFiles(repoRoot, { [REPO_CONFIG_RELATIVE_PATH]: '{"unknown":true}' });
  assert.equal((await cli(repoRoot)).code, 2);
  writeFiles(repoRoot, { [REPO_CONFIG_RELATIVE_PATH]: "{" });
  assert.equal((await cli(repoRoot)).code, 2);
});

test("stale findings identify which override supplied each exemption", async (t) => {
  const repoRoot = useDirectory(t);
  const configPath = path.join(repoRoot, "override.json");
  writeFiles(repoRoot, {
    [REPO_CONFIG_RELATIVE_PATH]: JSON.stringify({ allowDuplicateBaselines: [A] }),
    "override.json": JSON.stringify({ allowExtraSubheadingsFiles: [B] }),
  });
  const result = await checkRepository({ repoRoot, configPath, changedFiles: ["override.json"] });
  assert.deepEqual(
    result.findings.map((item) => item.file),
    [REPO_CONFIG_RELATIVE_PATH, "override.json"],
  );
  assert.ok(result.findings[0].remediation.includes(A));
  assert.ok(result.findings[1].remediation.includes(B));
});

test("a repository cannot redirect its policy file outside the checkout", async (t) => {
  const repoRoot = useDirectory(t);
  const outside = useDirectory(t);
  writeFiles(outside, { "external.json": "{}" });
  writeFiles(repoRoot, {
    [REPO_CONFIG_RELATIVE_PATH]: { symlink: path.join(outside, "external.json") },
  });
  await assert.rejects(() => checkRepository({ repoRoot }), /repo-relative/u);
});

test("CLI combines repeated changed paths and stdin and preserves both severities", async () => {
  const json = await cli(BAD, ["--format", "json", "--changed-file", B]);
  assert.equal(json.code, 1);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.stats.findingCount, 1);
  assert.equal(payload.findings[0].rule, "duplicate-number");
  const preflight = await cli(
    BAD,
    ["--format", "preflight", "--files-stdin", "--changed-file", B, "--changed-file", A],
    "docs/adr/README.md\n",
  );
  assert.equal(preflight.code, 1);
  const report = JSON.parse(preflight.stdout);
  assert.equal(report.schemaVersion, PREFLIGHT_SCHEMA_VERSION);
  assert.equal(report.diagnostics.length, 7);
  for (const item of report.diagnostics) {
    assert.equal(item.checkId, CHECK_ID);
    assert.match(item.remediation, /^Fix: /u);
  }
  assert.ok(report.diagnostics.some((item) => item.severity === "warning"));
  const empty = await cli(BAD, ["--files-stdin", "--format", "json"]);
  assert.equal(empty.code, 0);
  assert.deepEqual(JSON.parse(empty.stdout).findings, []);
});

test("warnings alone succeed in every output format", async (t) => {
  const repoRoot = useDirectory(t);
  writeFiles(repoRoot, { [A]: "## Context" });
  const text = await cli(repoRoot);
  assert.equal(text.code, 0);
  assert.match(text.stderr, /0001-a\.md:1: .*warning.*extra-subheading.*Fix: /u);
  const json = await cli(repoRoot, ["--format", "json"]);
  assert.equal(json.code, 0);
  assert.equal(JSON.parse(json.stdout).ok, true);
  const preflight = await cli(repoRoot, ["--format", "preflight"]);
  assert.equal(preflight.code, 0);
  assert.equal(JSON.parse(preflight.stdout).diagnostics[0].severity, "warning");
});

test("CLI shows clean output, help, and input errors", async () => {
  assert.match((await cli(GOOD)).stdout, /0 findings/u);
  const help = await cli(GOOD, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--changed-file/u);
  assert.equal((await cli(GOOD, ["--format", "xml"])).code, 2);
  assert.equal((await cli(GOOD, ["--files-stdin"], "../outside.md")).code, 2);
  assert.equal((await cli(GOOD, ["--changed-file", "/outside.md"])).code, 2);
  assert.equal((await cli(GOOD, ["--config", "missing-adr-config.json"])).code, 2);
});
