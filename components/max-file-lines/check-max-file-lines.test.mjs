import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { GIT_ENV } from "../policy-ratchets/test-repository.mjs";
import {
  DEFAULT_CONFIG_REL,
  DEFAULT_POLICY_PATH,
  parseArguments,
  scanRepository,
  validateConfig,
  validatePolicy,
} from "./check-max-file-lines.mjs";
import { countLines } from "./file-content.mjs";

const MODULE_DIRECTORY = import.meta.dirname;
const CHECKER = path.join(MODULE_DIRECTORY, "check-max-file-lines.mjs");
const POLICY_TEXT = await readFile(DEFAULT_POLICY_PATH, "utf8");
const POLICY = validatePolicy(JSON.parse(POLICY_TEXT));
const POLICY_SCHEMA = JSON.parse(
  await readFile(path.join(MODULE_DIRECTORY, "policy.schema.json"), "utf8"),
);
const REPO_CONFIG_SCHEMA = JSON.parse(
  await readFile(path.join(MODULE_DIRECTORY, "repository-config.schema.json"), "utf8"),
);

function assertMatchesSchema(schema, value) {
  const ajv = new Ajv2020({ strict: true, validateFormats: false });
  const validate = ajv.compile(schema);
  assert.equal(validate(value), true, ajv.errorsText(validate.errors));
}

function makeLines(count, prefix = "line") {
  return `${Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`).join("\n")}\n`;
}

async function useDirectory(t) {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeFiles(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(
      full,
      typeof content === "object" && !Buffer.isBuffer(content)
        ? JSON.stringify({ schemaVersion: 1, ...content })
        : content,
    );
  }
}

test("committed policy.json and JSON schemas validate", async () => {
  assert.equal(POLICY.schemaVersion, 1);
  assert.equal(POLICY.defaultMaxLines, 1000);
  assert.ok(POLICY.excludeGlobs.includes("**/package-lock.json"));
  assert.ok(POLICY.excludeGlobs.includes("**/fixtures/**"));
  assert.ok(POLICY.excludeGlobs.includes("**/vendor/**"));
  assert.ok(POLICY.excludeGlobs.includes("**/openapi.json"));
  assert.ok(POLICY.excludeGlobs.includes("**/CHANGELOG.md"));
  assertMatchesSchema(POLICY_SCHEMA, POLICY);
});

test("the schemas and the validators accept the same complete policy and configuration", () => {
  const override = { id: "core", globs: ["core/**"], maxLines: 400, reason: "Focused modules." };
  const policy = { ...POLICY, overrides: [{ ...override, repo: "melodic-software/standards" }] };
  const config = {
    $schema: "repository-config.schema.json",
    schemaVersion: 1,
    defaultMaxLines: 800,
    overrides: [override],
    excludeGlobs: [{ glob: "data/**", reason: "Generated JSON." }],
    ratchets: { "src/big.mjs": { maxLines: 1200, reason: "Pending split." } },
  };
  validatePolicy(policy);
  validateConfig(config, { policy });
  assertMatchesSchema(POLICY_SCHEMA, policy);
  assertMatchesSchema(REPO_CONFIG_SCHEMA, config);
});

test("countLines handles empty, LF, CRLF, and trailing newline consistently", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("\n"), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\n"), 1);
  assert.equal(countLines("a\r\nb\r\n"), 2);
  assert.equal(countLines("a\nb\nc"), 3);
  assert.equal(countLines("a\rb\rc\r"), 3);
});

test("without a base, the scan reports each file over 1000 lines", async (t) => {
  const root = await useDirectory(t);
  await writeFiles(root, {
    "src/ok.mjs": makeLines(1000),
    "src/too-big.mjs": makeLines(1001),
  });

  const result = await scanRepository({ root, policy: POLICY, useGit: false });
  assert.equal(result.filesChecked, 2);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].rule, "max-file-lines-exceeded");
  assert.equal(result.findings[0].file, "src/too-big.mjs");
  assert.equal(result.findings[0].actual, 1001);
  assert.equal(result.findings[0].limit, 1000);
});

test("path and repository overrides enforce tighter subtree caps", async (t) => {
  const root = await useDirectory(t);
  await writeFiles(root, {
    "packages/automation-core/src/ok.ts": makeLines(400),
    "packages/automation-core/src/big.ts": makeLines(401),
    "scripts/helper.mjs": makeLines(800),
  });

  const config = validateConfig(
    {
      schemaVersion: 1,
      overrides: [
        {
          id: "automation-core-src",
          globs: ["packages/automation-core/src/**"],
          maxLines: 400,
          reason: "Keep automation-core runtime modules focused.",
        },
      ],
    },
    { policy: POLICY },
  );

  const result = await scanRepository({ root, policy: POLICY, config, useGit: false });
  assert.equal(result.filesChecked, 3);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].file, "packages/automation-core/src/big.ts");
  assert.equal(result.findings[0].limit, 400);
  assert.equal(result.findings[0].source, "override:automation-core-src");
});

test("policy-level repo-scoped overrides apply only to matching repo", async (t) => {
  const root = await useDirectory(t);
  await writeFiles(root, { "packages/automation-core/src/core.ts": makeLines(450) });

  const policyWithRepoOverride = validatePolicy({
    ...POLICY,
    overrides: [
      {
        id: "ci-workflows-automation-core",
        repo: "melodic-software/ci-workflows",
        globs: ["packages/automation-core/src/**"],
        maxLines: 400,
        reason: "Automation-core modules stay under 400 lines.",
      },
    ],
  });

  const otherRepo = await scanRepository({
    root,
    policy: policyWithRepoOverride,
    repo: "melodic-software/standards",
    useGit: false,
  });
  assert.deepEqual(otherRepo.findings, []);

  const matchingRepo = await scanRepository({
    root,
    policy: policyWithRepoOverride,
    repo: "melodic-software/ci-workflows",
    useGit: false,
  });
  assert.equal(matchingRepo.findings.length, 1);
  assert.equal(matchingRepo.findings[0].limit, 400);
});

test("lockfiles, changelogs, fixtures, vendored code, generated headers, OpenAPI JSON, and binaries never fail", async (t) => {
  const root = await useDirectory(t);
  await writeFiles(root, {
    "package-lock.json": makeLines(2500),
    "tests/fixtures/large.json": makeLines(1500),
    "vendor/lib/dep.js": makeLines(1500),
    "api/openapi.json": makeLines(2000),
    "src/auto.cs": `// <auto-generated />\n${makeLines(1500)}`,
    "src/binary.dat": Buffer.concat([
      Buffer.from([0x00, 0x01, 0x02]),
      Buffer.from(makeLines(1500)),
    ]),
    "CHANGELOG.md": makeLines(1500),
    "src/normal.mjs": makeLines(100),
  });

  const result = await scanRepository({ root, policy: POLICY, useGit: false });
  assert.equal(result.filesChecked, 1);
  assert.equal(result.filesExcluded, 7);
  assert.deepEqual(result.findings, []);
});

test("config validation fails closed on loosening org cap, missing reasons, or invalid shapes", () => {
  assert.throws(
    () => validateConfig({ schemaVersion: 1, defaultMaxLines: 1500 }, { policy: POLICY }),
    /cannot exceed org defaultMaxLines/,
  );
  assert.throws(
    () =>
      validateConfig(
        {
          schemaVersion: 1,
          overrides: [{ id: "wide", globs: ["**"], maxLines: 2000, reason: "Too wide." }],
        },
        { policy: POLICY },
      ),
    /cannot exceed effective defaultMaxLines/,
  );
  assert.throws(
    () =>
      validateConfig(
        {
          schemaVersion: 1,
          ratchets: { "src/a.mjs": { maxLines: 1200, reason: "   " } },
        },
        { policy: POLICY },
      ),
    /non-empty string/,
  );
  assert.throws(
    () =>
      validateConfig(
        {
          schemaVersion: 1,
          ratchets: { "../escape.mjs": { maxLines: 1200, reason: "Bad path." } },
        },
        { policy: POLICY },
      ),
    /repository-relative path/,
  );
  assert.throws(
    () => parseArguments(["--files", "--base-ref", "origin/main"]),
    /without --base-ref/,
  );
  assert.throws(() => parseArguments(["src/a.mjs"]), /after --files/);
  assert.deepEqual(parseArguments(["--files", "--", "src/a.mjs"]).stagedFiles, ["src/a.mjs"]);
});

const summarize = ({ findings }) =>
  findings.map(({ rule, file }) => `${rule.replace("max-file-lines-", "")} ${file}`);

async function makeRepository(t, baseFiles = {}) {
  const root = await useDirectory(t);
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      env: GIT_ENV,
      stdio: "pipe",
    }).trim();
  const write = async (files) => {
    await writeFiles(root, files);
    git("add", "-A");
  };
  const commit = async (message, files = {}) => {
    await write(files);
    git("commit", "-q", "--allow-empty", "-m", message);
  };
  const run = (args, options) =>
    spawnSync(process.execPath, [CHECKER, "--root", root, ...args], {
      encoding: "utf8",
      env: GIT_ENV,
      ...options,
    });
  const check = (...args) => {
    const { status, stderr, stdout } = run(["--json", ...args], { cwd: root });
    assert.equal(stderr, "");
    const report = JSON.parse(stdout);
    assert.equal(status, report.ok ? 0 : 1);
    return report;
  };
  const failures = (...args) => summarize(check(...args));
  git("init", "-q", "-b", "main");
  await commit("base", { "README.md": "base\n", ...baseFiles });
  git("checkout", "-q", "-b", "change");
  return { root, git, write, commit, run, check, failures };
}

const BASE = ["--base-ref", "main"];

test("against the base, new, crossing, and growing files fail while unchanged and shrinking ones pass", async (t) => {
  const { write, check } = await makeRepository(t, {
    "src/near.mjs": makeLines(990),
    "src/grows.mjs": makeLines(1500),
    "src/edited.mjs": makeLines(1500),
    "src/shrinks.mjs": makeLines(1500),
    "src/untouched.mjs": makeLines(1500),
  });
  await write({
    "src/new.mjs": makeLines(1001),
    "src/near.mjs": makeLines(1001),
    "src/grows.mjs": makeLines(1501),
    "src/edited.mjs": makeLines(1500, "edited"),
    "src/shrinks.mjs": makeLines(1200),
    "src/fits.mjs": makeLines(1000),
  });

  const report = check(...BASE);
  assert.equal(report.mode, "enforcing");
  assert.match(report.base, /^merge base with main, [0-9a-f]{12}$/);
  assert.deepEqual(
    report.findings.map(({ rule, file, line, actual }) => ({ rule, file, line, actual })),
    [
      { rule: "max-file-lines-grew", file: "src/grows.mjs", line: 1001, actual: 1501 },
      { rule: "max-file-lines-exceeded", file: "src/near.mjs", line: 1001, actual: 1001 },
      { rule: "max-file-lines-exceeded", file: "src/new.mjs", line: 1001, actual: 1001 },
    ],
  );
  assert.equal(check(...BASE, "--mode", "advisory").ok, true);
});

test("a renamed oversize file keeps its base size", async (t) => {
  const { root, write, failures } = await makeRepository(t, { "src/old.mjs": makeLines(1500) });
  await rename(path.join(root, "src/old.mjs"), path.join(root, "src/new.mjs"));
  await write({});
  assert.deepEqual(failures(...BASE), []);
  await write({ "src/new.mjs": makeLines(1501) });
  assert.deepEqual(failures(...BASE), ["grew src/new.mjs"]);
});

test("against the base, an untracked file counts unless Git ignores it", async (t) => {
  const { root, git, write, check, failures } = await makeRepository(t, {
    ".gitignore": "output/\n",
    "package/moved.mjs": makeLines(1500, "moved"),
    "package/dropped.mjs": makeLines(1500, "dropped"),
  });
  await write({ "nested/file.mjs": "nested\n" });
  git("reset", "-q");
  git("init", "-q", path.join(root, "nested"));
  git("-C", "nested", "add", "-A");
  git("-C", "nested", "commit", "-q", "-m", "nested repository");
  await mkdir(path.join(root, "output"));
  await writeFile(path.join(root, "output/log.txt"), makeLines(1001));
  await rename(path.join(root, "package/moved.mjs"), path.join(root, "package/renamed.mjs"));
  git("rm", "-q", "--cached", "package/dropped.mjs");
  const index = await readFile(path.join(root, ".git/index"));
  assert.deepEqual(failures(...BASE), []);

  const name = "package/:(glob) new\n.mjs";
  await writeFile(path.join(root, name), makeLines(1001));
  await writeFile(path.join(root, "package/dropped.mjs"), makeLines(1501, "dropped"));
  const report = check(...BASE);
  assert.deepEqual(summarize(report), [`exceeded ${name}`, "grew package/dropped.mjs"]);
  assert.match(
    report.findings[0].message,
    /^new file with 1001 lines, .* If you do not mean to commit this untracked file, delete it or add it to \.gitignore\.$/,
  );
  const below = await scanRepository({
    root: path.join(root, "package"),
    policy: POLICY,
    baseRef: "main",
  });
  assert.deepEqual(
    below.findings.map(({ file }) => file),
    [path.basename(name), "dropped.mjs"],
  );
  assert.deepEqual(failures("--files", name), []);
  assert.deepEqual(await readFile(path.join(root, ".git/index")), index);

  await rm(path.join(root, "package/dropped.mjs"));
  await writeFile(path.join(root, ".gitignore"), "output/\n*new*\n");
  assert.deepEqual(failures(...BASE), []);
});

test("an untracked file does not hide an edit of equal size and time", async (t) => {
  const { root, git, failures } = await makeRepository(t, {
    "src/edited.mjs": `${"x".repeat(2999)}\n`,
  });
  const edited = path.join(root, "src/edited.mjs");
  const time = new Date("2026-01-01T00:00:00Z");
  git("config", "core.trustctime", "false");
  await utimes(edited, time, time);
  git("update-index", "--refresh");
  await utimes(path.join(root, ".git/index"), time, time);
  await writeFile(edited, "x\n".repeat(1500));
  await utimes(edited, time, time);
  await writeFile(path.join(root, "small.txt"), "small\n");
  assert.deepEqual(failures(...BASE), ["exceeded src/edited.mjs"]);
});

test("without an index, untracked files still count", async (t) => {
  const { root, failures } = await makeRepository(t, { "src/old.mjs": makeLines(1500) });
  await rm(path.join(root, ".git/index"));
  await writeFile(path.join(root, "src/new.mjs"), makeLines(1001, "new"));
  assert.deepEqual(failures(...BASE), ["exceeded src/new.mjs"]);
});

test("the merge base, not the moving branch tip, sets the base size", async (t) => {
  const { git, commit, failures } = await makeRepository(t, { "src/big.mjs": makeLines(1500) });
  await commit("edit", { "src/other.mjs": makeLines(10) });
  git("checkout", "-q", "main");
  await commit("shrink on main", { "src/big.mjs": makeLines(1100) });
  git("checkout", "-q", "change");
  assert.deepEqual(failures(...BASE), []);
});

test("the merge base, not the branch tip, sets the base configuration", async (t) => {
  const { git, commit, write, failures } = await makeRepository(t);
  const config = { excludeGlobs: [{ glob: "data/**", reason: "Generated JSON." }] };
  await commit("edit", { "src/other.mjs": makeLines(10) });
  git("checkout", "-q", "main");
  await commit("exclude on main", { [DEFAULT_CONFIG_REL]: config });
  git("checkout", "-q", "change");
  await write({ [DEFAULT_CONFIG_REL]: config });
  assert.deepEqual(failures(...BASE), [`exclusion ${DEFAULT_CONFIG_REL}`]);
});

test("without a merge base, the branch tip sets the base size", async (t) => {
  const { git, commit, check } = await makeRepository(t, { "src/big.mjs": makeLines(1500) });
  git("checkout", "-q", "--orphan", "unrelated");
  await commit("unrelated", { "src/big.mjs": makeLines(1501) });
  const report = check(...BASE);
  assert.match(report.base, /^tip of main, .*no merge base/);
  assert.match(report.notes[0], /did not change .*git fetch --unshallow origin/);
  assert.deepEqual(
    report.findings.map(({ rule }) => rule),
    ["max-file-lines-grew"],
  );
});

test("an unresolvable base ref is an error, not a report", async (t) => {
  const { root } = await makeRepository(t);
  await assert.rejects(
    scanRepository({ root, policy: POLICY, baseRef: "refs/heads/missing" }),
    /does not resolve to a commit .* Fix: fetch that branch/,
  );
});

test("a base file that is missing from the clone is an error, not a new file", async (t) => {
  const { root, git, write } = await makeRepository(t, { "src/big.mjs": makeLines(1500) });
  const blob = git("rev-parse", "main:src/big.mjs");
  await write({ "src/big.mjs": makeLines(1501) });
  await rm(path.join(root, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true });
  await assert.rejects(
    scanRepository({ root, policy: POLICY, baseRef: "main" }),
    /git object .* is missing from this clone; fetch it/,
  );
});

test("an invalid base configuration excuses nothing and does not block its repair", async (t) => {
  const { write, check } = await makeRepository(t, {
    [DEFAULT_CONFIG_REL]: { junk: true },
    "src/near.mjs": makeLines(990),
  });
  await write({ [DEFAULT_CONFIG_REL]: {}, "src/near.mjs": makeLines(1001) });
  const { findings, notes } = check(...BASE);
  assert.deepEqual(
    findings.map(({ file }) => file),
    ["src/near.mjs"],
  );
  assert.match(notes[0], /at the base is not valid \(.*"junk"\)/);
  await write({ "src/near.mjs": makeLines(990) });
  assert.equal(check(...BASE).ok, true);
});

test("an unreadable configuration names its file and its fix", async (t) => {
  const { write, run } = await makeRepository(t);
  await write({ [DEFAULT_CONFIG_REL]: "{ not json" });
  for (const args of [BASE, ["--files", "README.md"], []]) {
    const { status, stderr } = run(args);
    assert.equal(status, 2);
    assert.match(stderr, /^max-file-lines: \.github\/max-file-lines\.json: .*JSON.* Fix: correct/);
  }
});

test("the checker runs when it is started through a symbolic link", async (t) => {
  const { root } = await makeRepository(t);
  const link = path.join(root, "linked-checker");
  await symlink(MODULE_DIRECTORY, link);
  const { stdout } = spawnSync(
    process.execPath,
    [path.join(link, path.basename(CHECKER)), "--root", root, ...BASE],
    { encoding: "utf8" },
  );
  assert.match(stdout, /0 finding\(s\)\.$/m);
});

test("a --root below the repository root checks the files under it", async (t) => {
  const { root, write } = await makeRepository(t, { "package/near.mjs": makeLines(990) });
  await write({ "package/near.mjs": makeLines(1001), "outside.mjs": makeLines(1001) });
  const { findings } = await scanRepository({
    root: path.join(root, "package"),
    policy: POLICY,
    baseRef: "main",
  });
  assert.deepEqual(
    findings.map(({ file, message }) => `${file} ${message.split(",")[0]}`),
    ["near.mjs grew from 990 to 1001 lines"],
  );
});

test("stored ratchets are read but the base size decides", async (t) => {
  const ratchets = { "src/big.mjs": { maxLines: 2000, reason: "Pending split." } };
  const { write, failures } = await makeRepository(t, {
    [DEFAULT_CONFIG_REL]: { ratchets },
    "src/big.mjs": makeLines(1500),
  });
  await write({ "src/big.mjs": makeLines(1501) });
  assert.deepEqual(failures(...BASE), ["grew src/big.mjs"]);
  await write({ "src/big.mjs": makeLines(1500), [DEFAULT_CONFIG_REL]: {} });
  assert.deepEqual(failures(...BASE), []);
});

test("an added exclusion fails and excuses neither new nor existing files", async (t) => {
  const { root, write, check, failures } = await makeRepository(t, {
    "src/big.mjs": makeLines(1500),
    "src/near.mjs": makeLines(990),
  });
  const config = { excludeGlobs: [{ glob: "src/**", reason: "Pending split." }] };
  await write({ [DEFAULT_CONFIG_REL]: config });
  assert.deepEqual(failures(...BASE), [`exclusion ${DEFAULT_CONFIG_REL}`]);
  assert.deepEqual(failures("--files", DEFAULT_CONFIG_REL), [`exclusion ${DEFAULT_CONFIG_REL}`]);

  const pretty = JSON.stringify({ schemaVersion: 1, ...config }, null, 2);
  await write({ [DEFAULT_CONFIG_REL]: pretty, "src/new.mjs": makeLines(1500) });
  const report = check(...BASE);
  assert.deepEqual(summarize(report), [`exclusion ${DEFAULT_CONFIG_REL}`, "exceeded src/new.mjs"]);
  const [{ line, message }] = report.findings;
  assert.equal(pretty.split("\n")[line - 1].trim(), '"glob": "src/**",');
  assert.match(message, /adds the exclusion "src\/\*\*".* Fix: remove it;/);

  await rm(path.join(root, DEFAULT_CONFIG_REL));
  await write({ "src/new.mjs": makeLines(1000) });
  assert.deepEqual(failures(...BASE), []);
});

test("an exclusion that the base already has keeps working, and removing it fails nothing", async (t) => {
  const config = { excludeGlobs: [{ glob: "data/**", reason: "Generated JSON." }] };
  const { write, failures } = await makeRepository(t, {
    [DEFAULT_CONFIG_REL]: config,
    "data/old.json": makeLines(1500),
  });
  await write({ "data/old.json": makeLines(1600), "data/new.json": makeLines(1500) });
  assert.deepEqual(failures(...BASE), []);
  await write({
    "data/old.json": makeLines(1500),
    "data/new.json": "{}\n",
    [DEFAULT_CONFIG_REL]: {},
  });
  assert.deepEqual(failures(...BASE), []);
});

test("--files accepts an exclusion that either side of a merge already has", async (t) => {
  const excluding = (glob) => ({ excludeGlobs: [{ glob, reason: "Generated JSON." }] });
  const both = { excludeGlobs: ["a/**", "b/**"].map((glob) => ({ glob, reason: "Generated." })) };
  const { git, commit, write, failures } = await makeRepository(t);
  await commit("ours", { [DEFAULT_CONFIG_REL]: excluding("a/**") });
  git("checkout", "-q", "main");
  await commit("theirs", {
    [DEFAULT_CONFIG_REL]: excluding("b/**"),
    "b/data.json": makeLines(1500),
  });
  git("checkout", "-q", "change");
  assert.throws(() => git("merge", "-q", "--no-commit", "main"));
  await write({ [DEFAULT_CONFIG_REL]: both });
  assert.deepEqual(failures("--files", DEFAULT_CONFIG_REL, "b/data.json"), []);
});

test("removing or raising an override does not let a file pass", async (t) => {
  const { write, failures } = await makeRepository(t, {
    [DEFAULT_CONFIG_REL]: {
      overrides: [{ id: "core", globs: ["core/**"], maxLines: 400, reason: "Focused modules." }],
    },
    "core/engine.mjs": makeLines(600),
  });
  await write({ [DEFAULT_CONFIG_REL]: {}, "core/new.mjs": makeLines(600) });
  assert.deepEqual(failures(...BASE), ["loosened core/new.mjs", "loosened core/engine.mjs"]);
});

test("moving a counted file to an excluded path does not let it pass", async (t) => {
  for (const target of ["fixtures/big.ts", "big.generated.ts", "big.svg"]) {
    const { root, git, write, check, failures } = await makeRepository(t, {
      "big.ts": makeLines(1500),
      "vendor/dep.js": makeLines(1500, "vendored"),
    });
    await mkdir(path.join(root, "fixtures"));
    git("mv", "big.ts", target);
    git("mv", "vendor/dep.js", "fixtures/dep.js");
    await write({ [target]: makeLines(1700) });
    const report = check(...BASE);
    assert.deepEqual(summarize(report), [`loosened ${target}`]);
    assert.deepEqual(failures("--files", target, "fixtures/dep.js"), [`loosened ${target}`]);
    assert.match(report.findings[0].message, /moves it from big\.ts to .* Fix: undo that;/);
    git("reset", "-q", "--hard");
    assert.deepEqual(failures(...BASE), []);
  }
});

test("moving a file between counted folders applies the cap of its new folder", async (t) => {
  const { git, failures } = await makeRepository(t, {
    [DEFAULT_CONFIG_REL]: {
      overrides: [{ id: "core", globs: ["core/**"], maxLines: 400, reason: "Focused modules." }],
    },
    "core/engine.mjs": makeLines(600),
  });
  git("mv", "core", "src");
  assert.deepEqual(failures(...BASE), []);
});

test("changing the encoding of an oversize file does not let it pass", async (t) => {
  const { write, failures } = await makeRepository(t, {
    "nul.ts": makeLines(1500),
    "utf16.ts": makeLines(1500),
    "photo.dat": "pointer\n",
  });
  await write({
    "nul.ts": `\0${makeLines(4000)}`,
    "utf16.ts": Buffer.from(`\uFEFF${makeLines(4000)}`, "utf16le"),
    "carriage-returns.js": makeLines(1200).replaceAll("\n", "\r"),
    "photo.dat": `\0${makeLines(4000)}`,
  });
  assert.deepEqual(failures(...BASE), [
    "exceeded carriage-returns.js",
    "loosened nul.ts",
    "grew utf16.ts",
  ]);
});

test("a symbolic link replaced by an oversize file is a new file, and an excluded extension passes", async (t) => {
  const { root, git, commit, write, failures } = await makeRepository(t);
  await symlink("README.md", path.join(root, "linked.md"));
  await commit("link");
  git("branch", "-f", "main");
  await rm(path.join(root, "linked.md"));
  await write({ "linked.md": makeLines(1001), "drawing.svg": makeLines(1500) });
  assert.deepEqual(failures(...BASE), ["exceeded linked.md"]);
});

test("a submodule replaced by an oversize file is a new file", async (t) => {
  const { root, git, write, check } = await makeRepository(t);
  git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},library`);
  git("commit", "-q", "-m", "submodule");
  git("branch", "-f", "main");
  await rm(path.join(root, "library"), { recursive: true, force: true });
  await write({ library: makeLines(1200) });
  assert.match(check(...BASE).findings[0].message, /^new file with 1200 lines/);
});

test("the org policy excludes captured sources only in the repository that it names", async (t) => {
  const { git, write, failures } = await makeRepository(t);
  const [{ repo, globs }] = POLICY.repositoryExclusions;
  const captured = globs[0].replace("**", "a/transcript.vtt");
  await write({ [captured]: makeLines(3000) });
  assert.deepEqual(failures("--files", captured), [`exceeded ${captured}`]);
  assert.deepEqual(failures(...BASE, "--repo", repo), []);
  for (const url of [`https://github.com/${repo}.git`, `git@github.com:${repo}`]) {
    git("remote", "add", "origin", url);
    assert.deepEqual(failures("--files", captured), []);
    git("remote", "remove", "origin");
  }
  assert.throws(
    () => validatePolicy({ ...POLICY, repositoryExclusions: [{ repo, globs }] }),
    /reason must be a non-empty string/,
  );
});

test("tightening a cap does not fail files that are already over it", async (t) => {
  const { write, failures } = await makeRepository(t, { "src/medium.mjs": makeLines(900) });
  await write({ [DEFAULT_CONFIG_REL]: { defaultMaxLines: 800 } });
  assert.deepEqual(failures(...BASE), []);
  await write({ "src/medium.mjs": makeLines(901) });
  assert.deepEqual(failures(...BASE), ["grew src/medium.mjs"]);
});

test("raising the repository default does not let an existing file pass", async (t) => {
  const { root, git, write, failures } = await makeRepository(t, {
    [DEFAULT_CONFIG_REL]: { defaultMaxLines: 800 },
    "src/medium.mjs": makeLines(900),
  });
  await mkdir(path.join(root, "library"));
  git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},library`);
  git("commit", "-q", "-m", "submodule");
  await write({ [DEFAULT_CONFIG_REL]: { defaultMaxLines: 950 } });
  assert.deepEqual(failures(...BASE), ["loosened src/medium.mjs"]);
  assert.deepEqual(failures("--files", DEFAULT_CONFIG_REL), ["loosened src/medium.mjs"]);
});

test("a base configuration that breaks a tightened org cap does not block the change that fixes it", async (t) => {
  const { root, write } = await makeRepository(t, {
    [DEFAULT_CONFIG_REL]: { defaultMaxLines: 900 },
    "src/medium.mjs": makeLines(850),
  });
  await write({ [DEFAULT_CONFIG_REL]: {} });
  const policy = { ...POLICY, defaultMaxLines: 800 };
  const result = await scanRepository({ root, policy, baseRef: "main" });
  assert.deepEqual(result.findings, []);
});

test("a generated-file header exempts a new file but not an existing one", async (t) => {
  const generated = `// @generated\n${makeLines(1500)}`;
  const { write, failures } = await makeRepository(t, {
    "src/hand-written.mjs": makeLines(1500),
    "src/always-generated.mjs": generated,
  });
  await write({
    "src/hand-written.mjs": generated,
    "src/always-generated.mjs": `${generated}more\n`,
    "src/new-output.mjs": generated,
  });
  assert.deepEqual(failures(...BASE), ["loosened src/hand-written.mjs"]);
});

test("--files compares the staged content of the named files with HEAD", async (t) => {
  const { root, write, check, failures } = await makeRepository(t, {
    "src/old.mjs": makeLines(1500),
    "docs/guide.md": makeLines(999),
    "src/other.mjs": makeLines(1500),
  });
  await write({
    "src/old.mjs": makeLines(1500, "edited"),
    "docs/guide.md": makeLines(1001),
    "src/other.mjs": makeLines(1501),
  });
  await writeFile(path.join(root, "docs/guide.md"), makeLines(5));

  assert.deepEqual(failures("--files", "src/old.mjs", "docs/guide.md"), ["exceeded docs/guide.md"]);
  assert.equal(check("--files", "src/old.mjs").base, "HEAD");
  assert.deepEqual(failures("--files", "--", "src/other.mjs"), ["grew src/other.mjs"]);
});

test("--files judges the first commit of a repository", async (t) => {
  const { git, write, failures } = await makeRepository(t);
  git("checkout", "-q", "--orphan", "fresh");
  await write({ "src/new.mjs": makeLines(1001) });
  assert.deepEqual(failures("--files", "src/new.mjs"), ["exceeded src/new.mjs"]);
});

test("--files passes what a merge brings in and fails what the merge itself adds", async (t) => {
  const { git, write, commit, failures } = await makeRepository(t, {
    "src/big.mjs": makeLines(1500),
  });
  git("checkout", "-q", "main");
  await commit("grow on main", { "src/big.mjs": makeLines(1600) });
  git("checkout", "-q", "change");
  git("merge", "-q", "--no-commit", "--no-ff", "main");
  assert.deepEqual(failures("--files", "src/big.mjs"), []);
  await write({ "src/big.mjs": makeLines(1601) });
  assert.deepEqual(failures("--files", "src/big.mjs"), ["grew src/big.mjs"]);
});

const LARGE = POLICY.maxBytes + 1;
const TOO_LARGE_CLIP = ["max-file-bytes-exceeded media/clip.bin"];

test("a new or changed file over the byte cap fails, also in an excluded folder", async (t) => {
  const { git, commit, write, check, failures } = await makeRepository(t, {
    "media/old.bin": Buffer.alloc(LARGE),
  });
  await write({
    "media/clip.bin": Buffer.alloc(LARGE, 1),
    "media/fits.bin": Buffer.alloc(POLICY.maxBytes),
    "media/old.bin": Buffer.alloc(LARGE, 2),
    "tests/fixtures/dump.svg": Buffer.alloc(LARGE, 3),
  });
  const files = ["media/clip.bin", "media/fits.bin", "media/old.bin", "tests/fixtures/dump.svg"];
  const expected = [
    ...TOO_LARGE_CLIP,
    "max-file-bytes-exceeded media/old.bin",
    "max-file-bytes-exceeded tests/fixtures/dump.svg",
  ];
  assert.deepEqual(failures("--files", ...files), expected);
  assert.deepEqual(failures(...BASE), [], "the commit check judges what is not committed yet");
  git("commit", "-q", "-m", "media");
  assert.deepEqual(failures(...BASE), expected);
  assert.deepEqual(check(...BASE).guidance, []);

  git("checkout", "-q", "-b", "move", "main");
  git("mv", "media/old.bin", "media/renamed.bin");
  assert.deepEqual(failures("--files", "media/renamed.bin"), []);
  await commit("move");
  assert.deepEqual(failures(...BASE), []);
});

test("a file in Git LFS counts with its pointer, not with its size on disk", async (t) => {
  const { root, git, write, failures } = await makeRepository(t);
  await write({ "media/clip.bin": Buffer.alloc(LARGE) });
  assert.deepEqual(failures("--files", "media/clip.bin"), TOO_LARGE_CLIP);

  git("config", "filter.lfs.clean", "printf 'version https://git-lfs.github.com/spec/v1'");
  await write({ ".gitattributes": "*.bin filter=lfs -text\n" });
  git("rm", "-q", "--cached", "media/clip.bin");
  git("add", "-A");
  assert.equal((await readFile(path.join(root, "media/clip.bin"))).length, LARGE);
  assert.deepEqual(failures("--files", "media/clip.bin"), []);
  git("commit", "-q", "-m", "media");
  assert.deepEqual(failures(...BASE), []);
});

test("the org policy excludes a large file only in the repository that it names, with a reason", async (t) => {
  const { root, write } = await makeRepository(t);
  await write({ "media/clip.bin": Buffer.alloc(LARGE) });
  const exclusion = { repo: "melodic-software/example", globs: ["media/**"], reason: "Master." };
  const policy = validatePolicy({ ...POLICY, maxBytesExclusions: [exclusion] });
  assertMatchesSchema(POLICY_SCHEMA, policy);
  const scan = (repo) => scanRepository({ root, policy, repo, stagedFiles: ["media/clip.bin"] });
  assert.deepEqual((await scan(exclusion.repo)).findings, []);
  assert.deepEqual(summarize(await scan("melodic-software/other")), TOO_LARGE_CLIP);
  const { reason: _, ...withoutReason } = exclusion;
  assert.throws(
    () => validatePolicy({ ...POLICY, maxBytesExclusions: [withoutReason] }),
    /maxBytesExclusions\[0\]\.reason must be a non-empty string/,
  );
});

test("a merge may bring in a large file that the other side already has", async (t) => {
  const { git, commit, failures } = await makeRepository(t);
  git("checkout", "-q", "main");
  await commit("media on main", { "media/clip.bin": Buffer.alloc(LARGE) });
  git("checkout", "-q", "change");
  git("merge", "-q", "--no-commit", "--no-ff", "main");
  assert.deepEqual(failures("--files", "media/clip.bin"), []);
});

test("the stated fix clears the check for code, tests, documents, and data", async (t) => {
  const { root, write, failures } = await makeRepository(t, { "docs/old.md": makeLines(1500) });
  const oversize = {
    "src/engine.mjs": "src/parser.mjs",
    "tests/engine.test.mjs": "tests/parser.test.mjs",
    "docs/old.md": "docs/install.md",
    "data/regions.json": "data/europe.json",
  };
  const entries = Object.entries(oversize);
  await write(Object.fromEntries(entries.map(([file]) => [file, makeLines(1520, file)])));
  assert.equal(failures(...BASE).length, entries.length);

  for (const [file, part] of entries) {
    const lines = (await readFile(path.join(root, file), "utf8")).split("\n");
    await write({
      [file]: `${lines.slice(0, 900).join("\n")}\n`,
      [part]: lines.slice(900).join("\n"),
    });
  }
  assert.deepEqual(failures(...BASE), []);
});

test("the text report gives location, rule, fix, what is not a fix, and the mode, base, and count", async (t) => {
  const { git, write, run } = await makeRepository(t, { "src/old.mjs": makeLines(1500) });
  await write({ "src/new.mjs": makeLines(1200), "src/old.mjs": makeLines(1520) });

  const blocked = run(BASE);
  assert.equal(blocked.status, 1);
  assert.match(
    blocked.stderr,
    /^src\/new\.mjs:1001: max-file-lines-exceeded: new file with 1200 lines, cap 1000 \(default\)\. Fix: move one cohesive part .* into its own new file/m,
  );
  assert.match(
    blocked.stderr,
    /^src\/old\.mjs:1001: max-file-lines-grew: grew from 1500 to 1520 .*; 1500 lines or fewer passes\.$/m,
  );
  assert.equal(blocked.stderr.match(/^Not a fix: /gm).length, 1);
  assert.match(
    blocked.stderr,
    /^How to split\. .* Generated file: make its generator write several smaller files, /m,
  );
  assert.match(
    blocked.stdout,
    /^max-file-lines \(enforcing; base: merge base with main, .*\): .* 2 finding\(s\)\.$/m,
  );

  const report = run([]);
  assert.equal(report.status, 0);
  assert.match(
    report.stdout,
    /^max-file-lines \(advisory; base: none, so this run only reports\): .* 2 finding\(s\)\.$/m,
  );

  git("reset", "-q", "--hard");
  assert.match(run(BASE).stdout, /^max-file-lines \(enforcing; .*\): .* 0 finding\(s\)\.$/m);
});
