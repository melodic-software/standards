import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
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
const SIGNAL_THRESHOLDS = { eolWarningMonths: 6, staleRepoMonths: 18, minScorecardScore: 6.5 };
const SIGNAL_NOW_MS = Date.parse("2026-12-23T00:00:00Z");

const RAW_BASE = "https://raw.githubusercontent.com";

const versionIn = (file) => ({
  repo: "example/owner",
  file,
  regex: '^version="([0-9]+\\.[0-9]+\\.[0-9]+)"$',
});
const versionRoute = (file, version) => [
  `${RAW_BASE}/example/owner/main/${file}`,
  `#!/usr/bin/env bash\nversion="${version}"\n`,
];

const HEALTHY_TOOL = {
  id: "biome",
  label: "Biome",
  repo: "biomejs/biome",
  version: versionIn("biome.sh"),
  tier: "third-party",
  scorecardCheck: true,
};
const HEALTHY_TOOL_ROUTES = [
  versionRoute("biome.sh", "2.6.11"),
  [
    "https://api.github.com/repos/biomejs/biome",
    { archived: false, pushed_at: "2026-12-10T00:00:00Z" },
  ],
  [
    "https://api.github.com/repos/biomejs/biome/releases/latest",
    { tag_name: "@biomejs/biome@2.6.12" },
  ],
  ["https://api.securityscorecards.dev/projects/github.com/biomejs/biome", { score: 7.8 }],
];

function mockResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => body,
  };
}

function fetchRoutes(routes) {
  return async (url) => (routes.has(url) ? mockResponse(routes.get(url)) : mockResponse({}, 404));
}

function scan({ runtimes, tools, fetchFn, ...options }) {
  return runEcosystemRadar({
    ...options,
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
    tools: [HEALTHY_TOOL],
  };

  const routes = new Map([
    ...HEALTHY_TOOL_ROUTES,
    [
      "https://endoflife.date/api/nodejs.json",
      [{ cycle: "24", lts: "2025-10-28", eol: "2028-04-30" }],
    ],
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
        version: versionIn("biome.sh"),
        tier: "third-party",
        scorecardCheck: false,
      },
      {
        id: "weird",
        label: "Weird",
        repo: "example/weird",
        version: versionIn("weird.sh"),
        tier: "third-party",
        scorecardCheck: false,
      },
    ],
  };

  const routes = new Map([
    versionRoute("biome.sh", "2.6.11"),
    versionRoute("weird.sh", "1.0.0"),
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

  const failingFetch = await scan({ ...watched, fetchFn: async () => mockResponse({}, 503) });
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
        version: versionIn("old-tool.sh"),
        tier: "third-party",
        scorecardCheck: true,
      },
      {
        id: "major-tool",
        label: "MajorTool",
        repo: "example/major-tool",
        version: versionIn("major-tool.sh"),
        tier: "third-party",
        scorecardCheck: false,
      },
    ],
  };

  const routes = new Map([
    versionRoute("old-tool.sh", "1.4.0"),
    versionRoute("major-tool.sh", "2.3.0"),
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

test("runEcosystemRadar reads a boolean EOL and ignores an LTS cycle that has not started", async () => {
  const runtime = {
    id: "node",
    label: "Node.js",
    product: "nodejs",
    pinnedCycle: "22",
    checkNewLts: true,
  };
  const signalsFor = async (cycles) =>
    signalsOf(
      await scan({
        runtimes: [runtime],
        tools: [HEALTHY_TOOL],
        fetchFn: fetchRoutes(
          new Map([...HEALTHY_TOOL_ROUTES, ["https://endoflife.date/api/nodejs.json", cycles]]),
        ),
      }),
    );
  assert.deepEqual(await signalsFor([{ cycle: "22", eol: true }]), ["node:runtime-eol"]);
  assert.deepEqual(await signalsFor([{ cycle: "22", eol: false }]), []);
  assert.deepEqual(
    await signalsFor([
      { cycle: "28", lts: "2027-10-26", eol: "2030-04-30" },
      { cycle: "22", eol: false },
    ]),
    [],
  );
});

test("validateRegistry rejects empty lists and invalid or duplicate runtime and tool entries", () => {
  const runtime = { id: "node", product: "nodejs", pinnedCycle: "24", checkNewLts: true };
  const tool = {
    id: "biome",
    repo: "biomejs/biome",
    version: versionIn("biome.sh"),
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
    { version: undefined },
    { version: "2.6.11" },
    { version: { ...tool.version, repo: "x" } },
    { version: { ...tool.version, file: "/biome.sh" } },
    { version: { ...tool.version, regex: undefined } },
    { version: { ...tool.version, regex: "^version=(" } },
    { version: { ...tool.version, regex: '^version=".+"$' } },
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

const actionLine = (version) => `    default: ${version}`;
const OWNER_LINES = {
  "ast-grep": (version) => `const PINNED_AST_GREP_VERSION = "${version}";`,
  biome: (version) => `const PINNED_BIOME_VERSION = "${version}";`,
  gitleaks: actionLine,
  "golangci-lint": actionLine,
  hadolint: (version) => `version="${version}"`,
  lefthook: (version) => `    "lefthook": "${version}",`,
  opengrep: actionLine,
  "osv-scanner": (version) => `  "version": "${version}",`,
  ruff: actionLine,
  shellcheck: actionLine,
  shfmt: actionLine,
  ty: (version) => `const PINNED_TY_VERSION = "${version}";`,
  zizmor: actionLine,
};
const OTHER_LINES = [
  ...new Set(Object.values(OWNER_LINES).map((lineFor) => lineFor("7.7.7"))),
  '    default: ""',
  '    default: "3.14.11"',
  "    default: 13629ce28442ca80b6b5a819f7574ab39e1c28c6e26734ca816c9714e04851df",
  '    "version": "7.7.7",',
  '    "lefthook": "lefthook install",',
];

async function committedTools() {
  return JSON.parse(await readFile(DEFAULT_REGISTRY_PATH, "utf8")).tools;
}

function rawUrl({ version: { repo, file } }) {
  return `${RAW_BASE}/${repo}/main/${file}`;
}

function newMajorRoutes(tool) {
  return [
    [
      `https://api.github.com/repos/${tool.repo}`,
      { archived: false, pushed_at: "2026-12-10T00:00:00Z" },
    ],
    [`https://api.github.com/repos/${tool.repo}/releases/latest`, { tag_name: "v5.0.0" }],
    [`https://api.securityscorecards.dev/projects/github.com/${tool.repo}`, { score: 7.8 }],
  ];
}

const NODE_RUNTIME = {
  id: "node",
  label: "Node.js",
  product: "nodejs",
  pinnedCycle: "24",
  checkNewLts: true,
};
const NODE_ROUTE = ["https://endoflife.date/api/nodejs.json", [{ cycle: "24", eol: false }]];

test("every committed pattern reads the version from the line of its owner and from no other line", async () => {
  const tools = await committedTools();
  assert.deepEqual(new Set(tools.map(({ id }) => id)), new Set(Object.keys(OWNER_LINES)));

  const routes = new Map([NODE_ROUTE]);
  for (const tool of tools) {
    const line = OWNER_LINES[tool.id]("4.10.2");
    const others = OTHER_LINES.filter((other) => other !== OWNER_LINES[tool.id]("7.7.7"));
    routes.set(rawUrl(tool), [...others, line, ""].join("\n"));
    for (const [url, body] of newMajorRoutes(tool)) routes.set(url, body);
  }
  const report = await scan({ runtimes: [NODE_RUNTIME], tools, fetchFn: fetchRoutes(routes) });

  assert.deepEqual(report.errors, []);
  assert.deepEqual(
    report.findings.map(({ subject, signal, pinned, detail }) => [
      subject,
      signal,
      pinned,
      detail.endsWith("released major version v5.0.0 (pinned: 4.10.2)."),
    ]),
    tools.map(({ id }) => [id, "tool-major-jump", "4.10.2", true]),
  );
});

test("a version that cannot be read gives an error and no major jump, and the other signals still run", async () => {
  const url = rawUrl(HEALTHY_TOOL);
  const fetchFor = (version) => async (requested) => {
    if (requested === url) return version();
    const routes = new Map([
      NODE_ROUTE,
      ...newMajorRoutes(HEALTHY_TOOL),
      [
        "https://api.github.com/repos/biomejs/biome",
        { archived: true, pushed_at: "2024-01-01T00:00:00Z" },
      ],
      ["https://api.securityscorecards.dev/projects/github.com/biomejs/biome", { score: 5.2 }],
    ]);
    return fetchRoutes(routes)(requested);
  };
  const line = 'version="2.6.11"';
  const cases = [
    [() => mockResponse('version="latest"\n'), /found 0$/u],
    [() => mockResponse(`${line}\n${line}\n`), /found 2$/u],
    [() => mockResponse(line, 404), /HTTP 404/u],
    [() => Promise.reject(new Error("connection reset")), /connection reset$/u],
  ];
  for (const [version, reason] of cases) {
    const report = await scan({
      runtimes: [NODE_RUNTIME],
      tools: [HEALTHY_TOOL],
      fetchFn: fetchFor(version),
    });
    assert.deepEqual(
      report.errors.map(({ subject, source }) => [subject, source]),
      [["biome", "tool-version"]],
    );
    assert.match(report.errors[0].message, /biome\.sh in example\/owner/u);
    assert.match(report.errors[0].message, reason);
    assert.deepEqual(signalsOf(report), [
      "biome:tool-archived",
      "biome:tool-low-scorecard",
      "biome:tool-stale",
    ]);
    assert.deepEqual([...new Set(report.findings.map(({ pinned }) => pinned))], ["unknown"]);
  }
});

test("a pattern that captures something else than a version gives an error", async () => {
  const tool = { ...HEALTHY_TOOL, version: { ...HEALTHY_TOOL.version, regex: "^(version)=" } };
  const report = await scan({
    runtimes: [NODE_RUNTIME],
    tools: [tool],
    fetchFn: fetchRoutes(new Map([...HEALTHY_TOOL_ROUTES, NODE_ROUTE])),
  });
  assert.deepEqual(report.findings, []);
  assert.match(report.errors[0].message, /"version" is not a version$/u);
});

test("the GitHub token goes to the GitHub API and not to raw.githubusercontent.com", async () => {
  const requests = [];
  const fetchFn = async (url, { headers }) => {
    requests.push([new URL(url).host, new Headers(headers).get("authorization")]);
    return fetchRoutes(new Map([...HEALTHY_TOOL_ROUTES, NODE_ROUTE]))(url);
  };
  await scan({ runtimes: [NODE_RUNTIME], tools: [HEALTHY_TOOL], fetchFn, githubToken: "secret" });
  assert.deepEqual(requests, [
    ["endoflife.date", null],
    ["raw.githubusercontent.com", null],
    ["api.github.com", "Bearer secret"],
    ["api.github.com", "Bearer secret"],
    ["api.securityscorecards.dev", null],
  ]);
});
