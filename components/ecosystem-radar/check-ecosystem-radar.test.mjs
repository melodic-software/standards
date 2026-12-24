import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  DEFAULT_REGISTRY_PATH,
  runEcosystemRadar,
  validateRegistry,
} from "./check-ecosystem-radar.mjs";

const HERE = import.meta.dirname;
const SCHEMA_PATH = path.join(HERE, "tools.schema.json");
const CLI_PATH = path.join(HERE, "check-ecosystem-radar.mjs");

function mockResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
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

test("runEcosystemRadar returns hasFindings=false when all runtimes and tools are healthy", async () => {
  const registry = validateRegistry({
    schemaVersion: 1,
    thresholds: { eolWarningMonths: 6, staleRepoMonths: 18, minScorecardScore: 6.5 },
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
  });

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

  const report = await runEcosystemRadar({
    registry,
    now: new Date("2026-12-23T00:00:00Z"),
    fetchFn: async (url) => mockResponse(routes.get(url)),
  });

  assert.equal(report.hasFindings, false);
  assert.equal(report.hasErrors, false);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.errors, []);
  assert.match(report.summaryMarkdown, /within healthy EOL/u);
});

test("runEcosystemRadar flags missing cycle, scoped major tag jump, unparseable tag, and incomplete fetch errors", async () => {
  const registry = validateRegistry({
    schemaVersion: 1,
    thresholds: { eolWarningMonths: 6, staleRepoMonths: 18, minScorecardScore: 6.5 },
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
  });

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

  const report = await runEcosystemRadar({
    registry,
    now: new Date("2026-12-23T00:00:00Z"),
    fetchFn: async (url) => mockResponse(routes.get(url)),
  });
  assert.equal(report.hasFindings, true);
  assert.equal(report.hasErrors, true);
  assert.deepEqual(
    report.findings.map((f) => `${f.subject}:${f.signal}`).sort((a, b) => a.localeCompare(b)),
    ["biome:tool-major-jump", "dotnet:runtime-cycle-missing"],
  );
  assert.equal(report.errors[0].source, "github-release-tag");

  const failingFetch = await runEcosystemRadar({
    registry,
    now: new Date("2026-12-23T00:00:00Z"),
    fetchFn: async () => mockResponse({}, 503),
  });
  assert.equal(failingFetch.hasFindings, false);
  assert.equal(failingFetch.hasErrors, true);
  assert.match(failingFetch.summaryMarkdown, /Scan incomplete/u);
  assert.doesNotMatch(failingFetch.summaryMarkdown, /within healthy EOL/u);
});

test("runEcosystemRadar detects EOL-soon, new LTS, archived repo, stale repo, major version jump, and low Scorecard", async () => {
  const registry = validateRegistry({
    schemaVersion: 1,
    thresholds: { eolWarningMonths: 6, staleRepoMonths: 18, minScorecardScore: 6.5 },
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
  });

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

  const report = await runEcosystemRadar({
    registry,
    now: new Date("2026-12-23T00:00:00Z"),
    fetchFn: async (url) => {
      if (!routes.has(url)) return mockResponse({}, 404);
      return mockResponse(routes.get(url));
    },
  });

  assert.equal(report.hasFindings, true);
  assert.deepEqual(
    report.findings
      .map((item) => `${item.subject}:${item.signal}`)
      .sort((a, b) => a.localeCompare(b)),
    [
      "major-tool:tool-major-jump",
      "node:runtime-eol-soon",
      "node:runtime-new-lts",
      "old-tool:tool-archived",
      "old-tool:tool-low-scorecard",
      "old-tool:tool-stale",
      "python:runtime-eol",
    ],
  );
  assert.match(report.summaryMarkdown, /`tool-archived`/u);
  assert.match(report.summaryMarkdown, /`tool-low-scorecard`/u);
  assert.match(report.summaryMarkdown, /`runtime-new-lts`/u);
});
