import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_REGISTRY_PATH,
  evaluateRuntimeCycles,
  evaluateToolHealth,
  runEcosystemRadar,
  validateRegistry,
} from "./check-ecosystem-radar.mjs";

const HERE = import.meta.dirname;
const SCHEMA_PATH = path.join(HERE, "tools.schema.json");
const CLI_PATH = path.join(HERE, "check-ecosystem-radar.mjs");
const SIGNAL_THRESHOLDS = { eolWarningMonths: 6, staleRepoMonths: 18, minScorecardScore: 6.5 };
const SIGNAL_NOW_MS = Date.parse("2026-12-23T00:00:00Z");

function mockResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function fetchRoutes(routes) {
  return async (url) => (routes.has(url) ? mockResponse(routes.get(url)) : mockResponse({}, 404));
}

function scan({ runtimes, tools, fetchFn }) {
  return runEcosystemRadar({
    registry: { schemaVersion: 1, thresholds: SIGNAL_THRESHOLDS, runtimes, tools },
    now: new Date(SIGNAL_NOW_MS),
    fetchFn,
  });
}

function signalsOf(report) {
  return report.findings
    .map(({ subject, signal }) => `${subject}:${signal}`)
    .sort((a, b) => a.localeCompare(b));
}

test("committed tools.json validates against tools.schema.json and CLI --validate-only passes", async () => {
  const [schemaRaw, toolsRaw] = await Promise.all([
    readFile(SCHEMA_PATH, "utf8"),
    readFile(DEFAULT_REGISTRY_PATH, "utf8"),
  ]);
  const ajv = new Ajv2020({ strict: true, validateFormats: false });
  const validate = ajv.compile(JSON.parse(schemaRaw));
  const registry = JSON.parse(toolsRaw);
  assert.equal(validate(registry), true, ajv.errorsText(validate.errors));
  validateRegistry(registry);

  const cli = spawnSync(process.execPath, [CLI_PATH, "--validate-only"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  assert.match(cli.stdout, /runtime\(s\) and .*tool\(s\) valid/u);
});

test("the CLI runs when it is started through a symbolic link", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "ecosystem-radar-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const link = path.join(folder, "linked");
  await symlink(HERE, link);
  const linkedCli = path.join(link, path.basename(CLI_PATH));
  const cli = spawnSync(process.execPath, [linkedCli, "--validate-only"], { encoding: "utf8" });
  assert.match(cli.stdout, /runtime\(s\) and .*tool\(s\) valid/u);
});

test("runEcosystemRadar returns hasFindings=false when all runtimes and tools are healthy", async () => {
  const watched = {
    runtimes: [
      { id: "node", label: "Node.js", product: "nodejs", pinnedCycle: "24", checkNewLts: true },
    ],
    tools: [
      {
        id: "biome",
        label: "Biome",
        repo: "biomejs/biome",
        pinnedVersion: "2.6.11",
        tier: "third-party",
        scorecardCheck: true,
      },
    ],
  };

  const routes = new Map([
    [
      "https://endoflife.date/api/nodejs.json",
      [{ cycle: "24", lts: "2025-10-28", eol: "2028-04-30" }],
    ],
    [
      "https://api.github.com/repos/biomejs/biome",
      { archived: false, pushed_at: "2026-12-10T00:00:00Z" },
    ],
    [
      "https://api.github.com/repos/biomejs/biome/releases/latest",
      { tag_name: "@biomejs/biome@2.6.12" },
    ],
    ["https://api.securityscorecards.dev/projects/github.com/biomejs/biome", { score: 7.8 }],
  ]);

  const report = await scan({ ...watched, fetchFn: fetchRoutes(routes) });

  assert.equal(report.hasFindings, false);
  assert.equal(report.hasErrors, false);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.errors, []);
  assert.match(report.summaryMarkdown, /within healthy EOL/u);
});

test("runEcosystemRadar flags missing cycle, scoped major tag jump, unparsable tag, and incomplete fetch errors", async () => {
  const watched = {
    runtimes: [
      { id: "dotnet", label: ".NET", product: "dotnet", pinnedCycle: "99.0", checkNewLts: false },
    ],
    tools: [
      {
        id: "biome",
        label: "Biome",
        repo: "biomejs/biome",
        pinnedVersion: "2.6.11",
        tier: "third-party",
        scorecardCheck: false,
      },
      {
        id: "weird",
        label: "Weird",
        repo: "example/weird",
        pinnedVersion: "1.0.0",
        tier: "third-party",
        scorecardCheck: false,
      },
    ],
  };

  const routes = new Map([
    ["https://endoflife.date/api/dotnet.json", [{ cycle: "10.0", lts: true, eol: "2028-11-10" }]],
    [
      "https://api.github.com/repos/biomejs/biome",
      { archived: false, pushed_at: "2026-12-10T00:00:00Z" },
    ],
    [
      "https://api.github.com/repos/biomejs/biome/releases/latest",
      { tag_name: "@biomejs/biome@3.0.0" },
    ],
    [
      "https://api.github.com/repos/example/weird",
      { archived: false, pushed_at: "2026-12-10T00:00:00Z" },
    ],
    [
      "https://api.github.com/repos/example/weird/releases/latest",
      { tag_name: "nightly-snapshot" },
    ],
  ]);

  const report = await scan({ ...watched, fetchFn: fetchRoutes(routes) });
  assert.equal(report.hasFindings, true);
  assert.equal(report.hasErrors, true);
  assert.deepEqual(signalsOf(report), ["biome:tool-major-jump", "dotnet:runtime-cycle-missing"]);
  assert.equal(report.errors[0].source, "github-release-tag");

  const failingFetch = await scan({
    ...watched,
    fetchFn: async () => mockResponse({}, 503),
  });
  assert.equal(failingFetch.hasFindings, false);
  assert.equal(failingFetch.hasErrors, true);
  assert.match(failingFetch.summaryMarkdown, /Scan incomplete/u);
  assert.doesNotMatch(failingFetch.summaryMarkdown, /within healthy EOL/u);
});

test("runEcosystemRadar detects EOL-soon, new LTS, archived repo, stale repo, major version jump, and low Scorecard", async () => {
  const watched = {
    runtimes: [
      { id: "node", label: "Node.js", product: "nodejs", pinnedCycle: "22", checkNewLts: true },
      { id: "python", label: "Python", product: "python", pinnedCycle: "3.11", checkNewLts: false },
    ],
    tools: [
      {
        id: "old-tool",
        label: "OldTool",
        repo: "example/old-tool",
        pinnedVersion: "1.4.0",
        tier: "third-party",
        scorecardCheck: true,
      },
      {
        id: "major-tool",
        label: "MajorTool",
        repo: "example/major-tool",
        pinnedVersion: "2.3.0",
        tier: "third-party",
        scorecardCheck: false,
      },
    ],
  };

  const routes = new Map([
    [
      "https://endoflife.date/api/nodejs.json",
      [
        { cycle: "24", lts: "2025-10-28", eol: "2028-04-30" },
        { cycle: "22", lts: "2024-10-29", eol: "2027-04-30" },
      ],
    ],
    ["https://endoflife.date/api/python.json", [{ cycle: "3.11", lts: false, eol: "2026-10-01" }]],
    [
      "https://api.github.com/repos/example/old-tool",
      { archived: true, pushed_at: "2024-01-01T00:00:00Z" },
    ],
    ["https://api.github.com/repos/example/old-tool/releases/latest", { tag_name: "v1.4.1" }],
    ["https://api.securityscorecards.dev/projects/github.com/example/old-tool", { score: 5.2 }],
    [
      "https://api.github.com/repos/example/major-tool",
      { archived: false, pushed_at: "2026-12-01T00:00:00Z" },
    ],
    ["https://api.github.com/repos/example/major-tool/releases/latest", { tag_name: "v3.0.0" }],
  ]);

  const report = await scan({ ...watched, fetchFn: fetchRoutes(routes) });

  assert.equal(report.hasFindings, true);
  assert.deepEqual(signalsOf(report), [
    "major-tool:tool-major-jump",
    "node:runtime-eol-soon",
    "node:runtime-new-lts",
    "old-tool:tool-archived",
    "old-tool:tool-low-scorecard",
    "old-tool:tool-stale",
    "python:runtime-eol",
  ]);
  assert.match(report.summaryMarkdown, /`tool-archived`/u);
  assert.match(report.summaryMarkdown, /`tool-low-scorecard`/u);
  assert.match(report.summaryMarkdown, /`runtime-new-lts`/u);
});

test("evaluateRuntimeCycles serializes every runtime signal with its subject, label, and pinned cycle", () => {
  const runtime = {
    id: "node",
    label: "Node.js",
    product: "nodejs",
    pinnedCycle: "22",
    checkNewLts: true,
  };
  const evaluate = (cycles) =>
    JSON.stringify(
      evaluateRuntimeCycles({
        runtime,
        cycles,
        thresholds: SIGNAL_THRESHOLDS,
        nowMs: SIGNAL_NOW_MS,
      }),
    );
  const serialized = (signal, severity, detail) =>
    `[{"signal":"${signal}","severity":"${severity}","subject":"node","label":"Node.js","pinned":"22","detail":"${detail}"}]`;

  assert.equal(
    evaluate([]),
    serialized(
      "runtime-cycle-missing",
      "warning",
      "Node.js cycle 22 was not found in endoflife.date/nodejs; verify pinnedCycle label.",
    ),
  );
  assert.equal(
    evaluate([{ cycle: "22", eol: true }]),
    serialized("runtime-eol", "error", "Node.js 22 has already reached end-of-life."),
  );
  assert.equal(
    evaluate([{ cycle: "22", eol: "2026-10-01" }]),
    serialized("runtime-eol", "error", "Node.js 22 reached EOL on 2026-10-01."),
  );
  assert.equal(
    evaluate([{ cycle: "22", eol: "2027-04-30" }]),
    serialized(
      "runtime-eol-soon",
      "warning",
      "Node.js 22 reaches EOL on 2027-04-30 (4.2 months remaining; threshold 6m).",
    ),
  );
  assert.equal(
    evaluate([
      { cycle: "24", lts: true, eol: false },
      { cycle: "22", eol: false },
    ]),
    serialized("runtime-new-lts", "info", "Newer Node.js LTS cycle 24 is available (pinned: 22)."),
  );
  assert.equal(
    evaluate([
      { cycle: "28", lts: "2027-10-26", eol: "2030-04-30" },
      { cycle: "22", eol: false },
    ]),
    "[]",
  );
  assert.equal(evaluate([{ cycle: "22", eol: false }]), "[]");
  assert.equal(evaluate([{ cycle: "22" }]), "[]");
});

test("evaluateToolHealth serializes every tool signal with its subject, label, and pinned version", () => {
  const findings = evaluateToolHealth({
    tool: {
      id: "old-tool",
      label: "OldTool",
      repo: "example/old-tool",
      pinnedVersion: "1.4.0",
      scorecardCheck: true,
    },
    repoInfo: { archived: true, pushed_at: "2024-01-01T00:00:00Z" },
    latestRelease: { tag_name: "v2.0.0" },
    scorecard: { score: 5.2 },
    thresholds: SIGNAL_THRESHOLDS,
    nowMs: SIGNAL_NOW_MS,
    errors: [],
  });
  const serialized = (signal, severity, detail) =>
    `{"signal":"${signal}","severity":"${severity}","subject":"old-tool","label":"OldTool","pinned":"1.4.0","detail":"${detail}"}`;

  assert.deepEqual(
    findings.map((finding) => JSON.stringify(finding)),
    [
      serialized(
        "tool-archived",
        "error",
        "OldTool (example/old-tool) is archived on GitHub; plan replacement.",
      ),
      serialized(
        "tool-stale",
        "warning",
        "OldTool (example/old-tool) has not received pushes for 35.7 months (last push 2024-01-01; threshold 18m).",
      ),
      serialized(
        "tool-major-jump",
        "warning",
        "OldTool released major version v2.0.0 (pinned: 1.4.0).",
      ),
      serialized(
        "tool-low-scorecard",
        "warning",
        "OldTool (example/old-tool) OpenSSF Scorecard is 5.2/10 (threshold >= 6.5).",
      ),
    ],
  );
});

test("validateRegistry rejects empty lists and invalid or duplicate runtime and tool entries", () => {
  const runtime = { id: "node", product: "nodejs", pinnedCycle: "24", checkNewLts: true };
  const tool = {
    id: "biome",
    repo: "biomejs/biome",
    pinnedVersion: "2.6.11",
    tier: "third-party",
    scorecardCheck: true,
  };
  const messageFor = (overrides) => {
    try {
      validateRegistry(
        {
          schemaVersion: 1,
          thresholds: SIGNAL_THRESHOLDS,
          runtimes: [runtime],
          tools: [tool],
          ...overrides,
        },
        "registry",
      );
    } catch (error) {
      return error.message;
    }
    return null;
  };

  assert.equal(messageFor({}), null);
  assert.equal(messageFor({ runtimes: [] }), "registry: runtimes must be a non-empty array");
  assert.equal(messageFor({ tools: {} }), "registry: tools must be a non-empty array");
  assert.equal(messageFor({ runtimes: [null] }), "registry: invalid runtime entry undefined");
  assert.equal(messageFor({ tools: [null] }), "registry: invalid tool entry undefined");
  assert.equal(
    messageFor({ runtimes: [runtime, runtime] }),
    'registry: invalid runtime entry "node"',
  );
  assert.equal(messageFor({ tools: [tool, tool] }), 'registry: invalid tool entry "biome"');
  for (const broken of [{ id: 7 }, { product: 7 }, { pinnedCycle: "x" }, { checkNewLts: "yes" }]) {
    const entry = { ...runtime, ...broken };
    assert.equal(
      messageFor({ runtimes: [entry] }),
      `registry: invalid runtime entry ${JSON.stringify(entry.id)}`,
    );
  }
  for (const broken of [
    { id: 7 },
    { repo: "x" },
    { pinnedVersion: "x" },
    { tier: "x" },
    { scorecardCheck: 1 },
  ]) {
    const entry = { ...tool, ...broken };
    assert.equal(
      messageFor({ tools: [entry] }),
      `registry: invalid tool entry ${JSON.stringify(entry.id)}`,
    );
  }
});
