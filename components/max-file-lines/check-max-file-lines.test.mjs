import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import {
  checkRatchetMonotonicity,
  countLines,
  DEFAULT_CONFIG_REL,
  DEFAULT_POLICY_PATH,
  parseArguments,
  scanRepository,
  validateConfig,
  validatePolicy,
} from "./check-max-file-lines.mjs";

const MODULE_DIRECTORY = import.meta.dirname;
const REPO_ROOT = path.resolve(MODULE_DIRECTORY, "..", "..");
const POLICY_TEXT = await readFile(DEFAULT_POLICY_PATH, "utf8");
const POLICY = validatePolicy(JSON.parse(POLICY_TEXT));
const POLICY_SCHEMA = JSON.parse(
  await readFile(path.join(MODULE_DIRECTORY, "policy.schema.json"), "utf8"),
);
const REPO_CONFIG_SCHEMA = JSON.parse(
  await readFile(path.join(MODULE_DIRECTORY, "repository-config.schema.json"), "utf8"),
);

function makeLines(count, prefix = "line") {
  return `${Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`).join("\n")}\n`;
}

test("committed policy.json and JSON schemas validate", async () => {
  assert.equal(POLICY.schemaVersion, 1);
  assert.equal(POLICY.defaultMaxLines, 1000);
  assert.ok(POLICY.excludeGlobs.includes("**/package-lock.json"));
  assert.ok(POLICY.excludeGlobs.includes("**/fixtures/**"));
  assert.ok(POLICY.excludeGlobs.includes("**/vendor/**"));
  assert.ok(POLICY.excludeGlobs.includes("**/openapi.json"));
  assert.equal(POLICY_SCHEMA.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(REPO_CONFIG_SCHEMA.$schema, "https://json-schema.org/draft/2020-12/schema");

  const ownConfig = JSON.parse(await readFile(path.join(REPO_ROOT, DEFAULT_CONFIG_REL), "utf8"));
  validateConfig(ownConfig, { location: DEFAULT_CONFIG_REL, policy: POLICY });
});

test("countLines handles empty, LF, CRLF, and trailing newline consistently", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("\n"), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\n"), 1);
  assert.equal(countLines("a\r\nb\r\n"), 2);
  assert.equal(countLines("a\nb\nc"), 3);
});

test("files at or below 1000 lines pass; a new 1001-line file fails immediately", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-default-"));
  try {
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "src", "ok.mjs"), makeLines(1000));
    await writeFile(path.join(root, "src", "too-big.mjs"), makeLines(1001));

    const result = await scanRepository({ root, policy: POLICY, useGit: false });
    assert.equal(result.filesChecked, 2);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].rule, "max-file-lines-exceeded");
    assert.equal(result.findings[0].file, "src/too-big.mjs");
    assert.equal(result.findings[0].actual, 1001);
    assert.equal(result.findings[0].limit, 1000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("path and repository overrides enforce tighter subtree caps", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-override-"));
  try {
    await mkdir(path.join(root, "packages", "factory-core", "src"), { recursive: true });
    await mkdir(path.join(root, "scripts"), { recursive: true });
    await writeFile(path.join(root, "packages", "factory-core", "src", "ok.ts"), makeLines(400));
    await writeFile(path.join(root, "packages", "factory-core", "src", "big.ts"), makeLines(401));
    await writeFile(path.join(root, "scripts", "helper.mjs"), makeLines(800));

    const config = validateConfig(
      {
        schemaVersion: 1,
        overrides: [
          {
            id: "factory-core-src",
            globs: ["packages/factory-core/src/**"],
            maxLines: 400,
            reason: "Keep factory-core runtime modules focused.",
          },
        ],
      },
      { policy: POLICY },
    );

    const result = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.equal(result.filesChecked, 3);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].file, "packages/factory-core/src/big.ts");
    assert.equal(result.findings[0].limit, 400);
    assert.equal(result.findings[0].source, "override:factory-core-src");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("policy-level repo-scoped overrides apply only to matching repo", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-repo-override-"));
  try {
    await mkdir(path.join(root, "packages", "factory-core", "src"), { recursive: true });
    await writeFile(path.join(root, "packages", "factory-core", "src", "core.ts"), makeLines(450));

    const policyWithRepoOverride = validatePolicy({
      ...POLICY,
      overrides: [
        {
          id: "ci-workflows-factory-core",
          repo: "melodic-software/ci-workflows",
          globs: ["packages/factory-core/src/**"],
          maxLines: 400,
          reason: "Factory-core modules stay under 400 lines.",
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
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lockfiles, fixtures, vendored snapshots, generated headers, OpenAPI JSON, and binaries are excluded", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-excludes-"));
  try {
    await mkdir(path.join(root, "tests", "fixtures"), { recursive: true });
    await mkdir(path.join(root, "vendor", "lib"), { recursive: true });
    await mkdir(path.join(root, "api"), { recursive: true });
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "package-lock.json"), makeLines(2500));
    await writeFile(path.join(root, "tests", "fixtures", "large.json"), makeLines(1500));
    await writeFile(path.join(root, "vendor", "lib", "dep.js"), makeLines(1500));
    await writeFile(path.join(root, "api", "openapi.json"), makeLines(2000));
    await writeFile(path.join(root, "src", "auto.cs"), `// <auto-generated />\n${makeLines(1500)}`);
    await writeFile(
      path.join(root, "src", "binary.dat"),
      Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from(makeLines(1500))]),
    );
    await writeFile(path.join(root, "src", "normal.mjs"), makeLines(100));

    const result = await scanRepository({ root, policy: POLICY, useGit: false });
    assert.equal(result.filesChecked, 1);
    assert.equal(result.filesExcluded, 6);
    assert.deepEqual(result.findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("shrinking ratchet holds legacy oversize files, blocks growth, and flags obsolete or stale entries", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-ratchet-"));
  try {
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "src", "legacy.mjs"), makeLines(1200));

    const config = validateConfig(
      {
        schemaVersion: 1,
        ratchets: {
          "src/legacy.mjs": {
            maxLines: 1200,
            reason: "Legacy engine pending split.",
          },
        },
      },
      { policy: POLICY },
    );

    const ok = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.deepEqual(ok.findings, []);
    assert.deepEqual(ok.tightenableRatchets, []);

    await writeFile(path.join(root, "src", "legacy.mjs"), makeLines(1201));
    const grew = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.equal(grew.findings.length, 1);
    assert.equal(grew.findings[0].rule, "max-file-lines-ratchet-exceeded");

    await writeFile(path.join(root, "src", "legacy.mjs"), makeLines(1150));
    const shrunk = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.deepEqual(shrunk.findings, []);
    assert.deepEqual(shrunk.tightenableRatchets, [
      { file: "src/legacy.mjs", actual: 1150, ratchetMaxLines: 1200 },
    ]);
    const strict = await scanRepository({
      root,
      policy: POLICY,
      config,
      strictRatchet: true,
      useGit: false,
    });
    assert.equal(strict.findings.length, 1);
    assert.equal(strict.findings[0].rule, "max-file-lines-ratchet-tightenable");

    await writeFile(path.join(root, "src", "legacy.mjs"), makeLines(950));
    const obsolete = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.equal(obsolete.findings.length, 1);
    assert.equal(obsolete.findings[0].rule, "max-file-lines-obsolete-ratchet");

    await rm(path.join(root, "src", "legacy.mjs"));
    const stale = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.equal(stale.findings.length, 1);
    assert.equal(stale.findings[0].rule, "max-file-lines-stale-ratchet");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ratchet monotonicity rejects new entries and increased ceilings while allowing decreases", () => {
  const baseRatchets = {
    "src/a.mjs": { maxLines: 1200, reason: "Legacy." },
    "src/b.mjs": { maxLines: 1500, reason: "Legacy." },
  };

  const decreased = checkRatchetMonotonicity({
    baseRatchets,
    currentRatchets: {
      "src/a.mjs": { maxLines: 1100, reason: "Legacy." },
    },
  });
  assert.deepEqual(decreased, []);

  const regressions = checkRatchetMonotonicity({
    baseRatchets,
    currentRatchets: {
      "src/a.mjs": { maxLines: 1250, reason: "Grew." },
      "src/new.mjs": { maxLines: 1050, reason: "Smuggled." },
    },
  });
  assert.equal(regressions.length, 2);
  assert.equal(regressions[0].rule, "max-file-lines-ratchet-grew");
  assert.equal(regressions[0].file, "src/a.mjs");
  assert.equal(regressions[1].rule, "max-file-lines-ratchet-added");
  assert.equal(regressions[1].file, "src/new.mjs");
});

test("base-ref bootstrap and monotonicity enforce shrinking ratchets via git", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-git-"));
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], { env: gitEnv, stdio: "ignore" });
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "src", "legacy.mjs"), makeLines(1200));
    git("add", ".");
    git("commit", "-m", "base");

    await writeFile(path.join(root, "src", "brand-new.mjs"), makeLines(1100));
    git("add", ".");

    const goodBootstrap = validateConfig(
      {
        schemaVersion: 1,
        ratchets: {
          "src/legacy.mjs": { maxLines: 1200, reason: "Pre-existing file." },
        },
      },
      { policy: POLICY },
    );
    const badBootstrap = validateConfig(
      {
        schemaVersion: 1,
        ratchets: {
          "src/legacy.mjs": { maxLines: 1200, reason: "Pre-existing file." },
          "src/brand-new.mjs": { maxLines: 1100, reason: "Attempted smuggle." },
        },
      },
      { policy: POLICY },
    );

    const badResult = await scanRepository({
      root,
      policy: POLICY,
      config: badBootstrap,
      baseRef: "HEAD",
      useGit: true,
    });
    assert.equal(badResult.findings.length, 1);
    assert.equal(badResult.findings[0].rule, "max-file-lines-ratchet-added");
    assert.equal(badResult.findings[0].file, "src/brand-new.mjs");

    const goodResult = await scanRepository({
      root,
      policy: POLICY,
      config: goodBootstrap,
      baseRef: "HEAD",
      useGit: true,
    });
    assert.equal(goodResult.findings.length, 1);
    assert.equal(goodResult.findings[0].rule, "max-file-lines-exceeded");
    assert.equal(goodResult.findings[0].file, "src/brand-new.mjs");

    await rm(path.join(root, "src", "brand-new.mjs"));
    await mkdir(path.join(root, ".github"), { recursive: true });
    await writeFile(
      path.join(root, ".github", "max-file-lines.json"),
      JSON.stringify(goodBootstrap, null, 2),
    );
    git("add", "-A");
    git("commit", "-m", "add baseline");

    const lowered = validateConfig(
      {
        schemaVersion: 1,
        ratchets: {
          "src/legacy.mjs": { maxLines: 1150, reason: "Shrank legacy file." },
        },
      },
      { policy: POLICY },
    );
    await writeFile(path.join(root, "src", "legacy.mjs"), makeLines(1150));
    const shrunkOk = await scanRepository({
      root,
      policy: POLICY,
      config: lowered,
      baseRef: "HEAD",
      useGit: true,
    });
    assert.deepEqual(shrunkOk.findings, []);

    const raised = validateConfig(
      {
        schemaVersion: 1,
        ratchets: {
          "src/legacy.mjs": { maxLines: 1250, reason: "Attempted bump." },
        },
      },
      { policy: POLICY },
    );
    await writeFile(path.join(root, "src", "legacy.mjs"), makeLines(1250));
    const raisedFail = await scanRepository({
      root,
      policy: POLICY,
      config: raised,
      baseRef: "HEAD",
      useGit: true,
    });
    assert.equal(raisedFail.findings.length, 1);
    assert.equal(raisedFail.findings[0].rule, "max-file-lines-ratchet-grew");

    await assert.rejects(
      () =>
        scanRepository({
          root,
          policy: POLICY,
          baseRef: "refs/heads/does-not-exist",
          useGit: true,
        }),
      /does not resolve to a commit/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("excluded files listed in ratchets are flagged as obsolete", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-excl-ratchet-"));
  try {
    await writeFile(path.join(root, "package-lock.json"), makeLines(1500));
    const config = validateConfig(
      {
        schemaVersion: 1,
        ratchets: {
          "package-lock.json": { maxLines: 1500, reason: "Unnecessary ratchet." },
        },
      },
      { policy: POLICY },
    );
    const result = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].rule, "max-file-lines-obsolete-ratchet");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI reports structured JSON and exits non-zero on enforcing violation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "max-file-lines-cli-"));
  const checker = path.join(MODULE_DIRECTORY, "check-max-file-lines.mjs");
  try {
    await writeFile(path.join(root, "oversize.mjs"), makeLines(1005));
    const advisory = JSON.parse(
      execFileSync(process.execPath, [checker, "--root", root, "--mode", "advisory", "--json"], {
        encoding: "utf8",
      }),
    );
    assert.equal(advisory.ok, true);
    assert.equal(advisory.findings.length, 1);

    let exitStatus = 0;
    try {
      execFileSync(process.execPath, [checker, "--root", root, "--json"], {
        encoding: "utf8",
      });
    } catch (error) {
      exitStatus = error.status;
    }
    assert.equal(exitStatus, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
    () => parseArguments(["--base-config", "a.json", "--base-ref", "origin/main"]),
    /at most one/,
  );
});
