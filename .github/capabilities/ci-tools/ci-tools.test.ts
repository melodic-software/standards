import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { text } from "node:stream/consumers";
import { type TestContext, test } from "node:test";
import { inspect } from "node:util";

import { parse as parseYaml } from "yaml";

import { normalizeArch, resolveToolSpec, SUPPORTED_ARCHES, TOOL_SPECS } from "./install-tool.ts";
import { baseRefArguments, readPythonToolVersion, runCommandsParallel } from "./run-policies.ts";
import {
  fetchRemoteAutomationSchema,
  validateAutomationDocument,
  validateRepoAutomationSchema,
} from "./validate-automation-schema.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const INSTALL_TOOL = ".github/capabilities/ci-tools/install-tool.ts";

function readVersionBumpPolicy(): unknown {
  return parseYaml(
    fs.readFileSync(path.join(REPO_ROOT, ".github", "version-bump", "policy.yaml"), "utf8"),
  );
}

function captureSingleLine(relFile: string, pattern: string): string {
  const regex = new RegExp(pattern, "u");
  const matches: string[] = [];
  for (const line of fs.readFileSync(path.join(REPO_ROOT, relFile), "utf8").split(/\r?\n/u)) {
    const m = regex.exec(line);
    if (m?.[1] !== undefined) {
      matches.push(m[1]);
    }
  }
  assert.equal(
    matches.length,
    1,
    `Expected exactly 1 match in ${relFile} for /${pattern}/, found ${String(matches.length)}`,
  );
  return matches[0] ?? "";
}

test("resolveToolSpec returns verified pinned SHA-256 specs for both x64 and arm64", () => {
  assert.deepEqual(SUPPORTED_ARCHES, ["x64", "arm64"]);

  for (const name of Object.keys(TOOL_SPECS)) {
    const x64 = resolveToolSpec(name, "x64");
    const arm64 = resolveToolSpec(name, "arm64");

    for (const [arch, spec] of [
      ["x64", x64],
      ["arm64", arm64],
    ] as const) {
      assert.equal(spec.name, name);
      assert.equal(spec.arch, arch);
      assert.match(spec.sha256, /^[0-9a-f]{64}$/u);
      assert.ok(spec.url.startsWith("https://"), `${name} (${arch}) URL must use https`);
      if (spec.archiveType === "tar.gz") {
        assert.ok(spec.binarySubpath, `${name} (${arch}) tar.gz must declare binarySubpath`);
      } else {
        assert.equal(spec.binarySubpath, undefined);
      }
    }

    assert.notEqual(x64.sha256, arm64.sha256, `${name} x64 and arm64 digests must differ`);
    assert.notEqual(x64.url, arm64.url, `${name} x64 and arm64 URLs must differ`);
    assert.match(x64.url, /(?:x86_64|amd64)/u, `${name} x64 URL must target x64`);
    assert.match(arm64.url, /(?:aarch64|arm64)/u, `${name} arm64 URL must target arm64`);
  }

  assert.equal(
    resolveToolSpec("lychee", "x64").binarySubpath,
    "lychee-x86_64-unknown-linux-gnu/lychee",
  );
  assert.equal(
    resolveToolSpec("lychee", "arm64").binarySubpath,
    "lychee-aarch64-unknown-linux-gnu/lychee",
  );
  assert.match(
    resolveToolSpec("golangci-lint", "x64").binarySubpath ?? "",
    /^golangci-lint-[0-9.]+-linux-amd64\/golangci-lint$/u,
  );
  assert.match(
    resolveToolSpec("golangci-lint", "arm64").binarySubpath ?? "",
    /^golangci-lint-[0-9.]+-linux-arm64\/golangci-lint$/u,
  );
});

test("resolveToolSpec defaults to process.arch and fails closed on unknown tools or unsupported architectures", () => {
  if (SUPPORTED_ARCHES.includes(process.arch as (typeof SUPPORTED_ARCHES)[number])) {
    assert.deepEqual(resolveToolSpec("yq"), resolveToolSpec("yq", process.arch));
  }

  assert.equal(normalizeArch("x64"), "x64");
  assert.equal(normalizeArch("arm64"), "arm64");

  assert.throws(() => resolveToolSpec("unknown-tool", "x64"), /Unsupported tool/u);
  for (const badArch of ["ia32", "arm", "riscv64", "s390x", ""]) {
    assert.throws(() => normalizeArch(badArch), /Unsupported architecture/u);
    assert.throws(() => resolveToolSpec("yq", badArch), /Unsupported architecture/u);
  }
});

async function installFromServer(t: TestContext, size: number, statesSize: boolean) {
  const server = http.createServer((_request, response) => {
    const body = Buffer.alloc(size);
    if (!statesSize) {
      response.write(body);
    }
    response.end(statesSize ? body : undefined);
  });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "install-tool-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  const [bin, downloads] = [path.join(folder, "bin"), path.join(folder, "downloads")];
  fs.mkdirSync(bin);
  fs.mkdirSync(downloads);
  fs.writeFileSync(
    path.join(bin, "curl"),
    `#!/usr/bin/env bash
PATH="\${PATH#*:}" exec curl "\${@:1:$#-2}" --retry 0 --proto =http --noproxy '*' -- ${address}
`,
    { mode: 0o755 },
  );
  const child = spawn(process.execPath, [path.join(REPO_ROOT, INSTALL_TOOL), "yq"], {
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
      TMPDIR: downloads,
      RUNNER_TEMP: folder,
    },
  });
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);
  return { output: stdout + stderr, leftovers: fs.readdirSync(downloads) };
}

const DOWNLOAD_LIMIT_BYTES = 100_000_000;

for (const statesSize of [true, false]) {
  const server = statesSize ? "a server that states the size" : "a server that states no size";

  test(`install-tool.ts takes a download below the limit from ${server}`, async (t) => {
    const { output, leftovers } = await installFromServer(t, DOWNLOAD_LIMIT_BYTES - 1, statesSize);
    assert.match(output, /\/yq: FAILED/u);
    assert.doesNotMatch(output, /download limit/u);
    assert.deepEqual(leftovers, []);
  });

  test(`install-tool.ts stops a download above the limit from ${server}`, async (t) => {
    const { output, leftovers } = await installFromServer(t, DOWNLOAD_LIMIT_BYTES + 1, statesSize);
    assert.ok(output.includes(resolveToolSpec("yq").url), output);
    assert.match(output, /download limit of 100 MB.*MAX_DOWNLOAD_BYTES in .*install-tool\.ts/u);
    assert.doesNotMatch(output, /\/yq: FAILED/u);
    assert.deepEqual(leftovers, []);
  });
}

test("version-bump policy.yaml regex pins match install-tool.ts versions and dual-arch digests", () => {
  const policy = readVersionBumpPolicy() as {
    tools: Record<
      string,
      {
        file?: string;
        version?: { regex?: string };
        fields?: Array<{ file?: string; path?: { regex?: string } | string }>;
      }
    >;
  };

  for (const name of Object.keys(TOOL_SPECS)) {
    const entry = policy.tools[name];
    assert.ok(entry, `policy.yaml must declare tool '${name}'`);
    assert.equal(entry.file, INSTALL_TOOL);
    assert.ok(entry.version?.regex, `policy.yaml tool '${name}' must use a version regex`);

    const x64 = resolveToolSpec(name, "x64");
    const arm64 = resolveToolSpec(name, "arm64");
    assert.equal(captureSingleLine(INSTALL_TOOL, entry.version.regex), x64.version);

    const installToolDigests = (entry.fields ?? [])
      .filter((field) => !field.file && typeof field.path === "object" && field.path?.regex)
      .map((field) => captureSingleLine(INSTALL_TOOL, (field.path as { regex: string }).regex));
    assert.ok(
      installToolDigests.includes(x64.sha256),
      `policy.yaml '${name}' must capture x64 sha256`,
    );
    assert.ok(
      installToolDigests.includes(arm64.sha256),
      `policy.yaml '${name}' must capture arm64 sha256`,
    );
  }
});

test("every tool and field in version-bump policy.yaml resolves cleanly against repository files", () => {
  type PinAddress = string | { regex: string };
  const policy = readVersionBumpPolicy() as {
    tools: Record<
      string,
      {
        file: string;
        version: PinAddress;
        fields?: Array<{
          file?: string;
          path: PinAddress;
          template?: string;
          digest?: Record<string, unknown>;
        }>;
      }
    >;
  };

  const readYamlPath = (relFile: string, expr: string): string => {
    const STEP =
      /\[\] \| select\(\.(?<field>\w+) == "(?<wanted>[^"]+)"\) \| |\.?\["(?<quoted>[^"]+)"\]|\.(?<name>[A-Za-z_][\w-]*)/gu;
    const fix = `Fix: point the path '${expr}' in .github/version-bump/policy.yaml at the pin. Not a fix: removing the entry.`;
    assert.equal(expr.replaceAll(STEP, ""), "", `STEP does not match all of '${expr}'. ${fix}`);
    let found: unknown = parseYaml(fs.readFileSync(path.join(REPO_ROOT, relFile), "utf8"));
    for (const { groups = {} } of expr.matchAll(STEP)) {
      const { field, wanted, quoted, name } = groups;
      if (field === undefined) {
        found = (found as Record<string, unknown> | undefined)?.[quoted ?? name ?? ""];
        continue;
      }
      const items = found as Array<Record<string, unknown>> | undefined;
      const matches = items?.filter((item) => item[field] === wanted) ?? [];
      assert.equal(matches.length, 1, `${relFile} must hold one item '${wanted}'. ${fix}`);
      [found] = matches;
    }
    assert.ok(
      typeof found === "string" || typeof found === "number",
      `${relFile} has no pin there, got ${JSON.stringify(found)}. ${fix}`,
    );
    return String(found);
  };

  const readPin = (relFile: string, address: PinAddress): string => {
    if (typeof address === "string") {
      return readYamlPath(relFile, address);
    }
    return captureSingleLine(relFile, address.regex);
  };

  for (const [name, tool] of Object.entries(policy.tools)) {
    const version = readPin(tool.file, tool.version);
    assert.match(
      version,
      /^[0-9]+(?:\.[0-9]+)+$/u,
      `policy.yaml '${name}' version in ${tool.file} must be numeric, got '${version}'`,
    );
    for (const field of tool.fields ?? []) {
      const targetFile = field.file ?? tool.file;
      const value = readPin(targetFile, field.path);
      if (field.template) {
        const expected = field.template.replaceAll("{version}", version);
        assert.equal(
          value,
          expected,
          `policy.yaml '${name}' field in ${targetFile} expected '${expected}', got '${value}'`,
        );
      } else if (field.digest) {
        assert.match(
          value,
          /^[0-9a-f]{64}$/u,
          `policy.yaml '${name}' digest in ${targetFile} must be 64-hex sha256, got '${value}'`,
        );
      }
    }
  }
});

test("a golangci-lint bump edits _pr-language-checks.yml, which selects the Go contract lane", () => {
  const policy = readVersionBumpPolicy() as {
    tools: { "golangci-lint": { fields: Array<{ file?: string }> } };
  };
  const bumpedFiles = policy.tools["golangci-lint"].fields.map((field) => field.file);
  assert.ok(bumpedFiles.includes(".github/workflows/_pr-language-checks.yml"));
});

test("runCommandsParallel preserves order and reports passing and failing tasks cleanly", async () => {
  const results = await runCommandsParallel(
    [
      { label: "first", cmd: process.execPath, args: ["-e", "process.stdout.write('ok-1')"] },
      {
        label: "fail",
        cmd: process.execPath,
        args: ["-e", "process.stderr.write('boom'); process.exit(2)"],
      },
      { label: "third", cmd: process.execPath, args: ["-e", "process.stdout.write('ok-3')"] },
    ],
    2,
  );
  assert.deepEqual(
    results.map(({ label, status, output }) => ({ label, status, output })),
    [
      { label: "first", status: 0, output: "ok-1" },
      { label: "fail", status: 2, output: "boom" },
      { label: "third", status: 0, output: "ok-3" },
    ],
  );
});

test("validateAutomationDocument accepts a newly added local ratchet key before ci-workflows syncs while rejecting unknown keys", () => {
  const staleRemoteInlineSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://raw.githubusercontent.com/melodic-software/ci-workflows/main/schemas/v1/automation.schema.json",
    type: "object",
    additionalProperties: false,
    required: ["schemaVersion"],
    properties: {
      schemaVersion: { const: 1 },
      checks: {
        type: "object",
        additionalProperties: false,
        properties: {
          ratchets: {
            type: "object",
            additionalProperties: false,
            properties: { mode: { enum: ["auto", "enforcing", "advisory"] } },
          },
        },
      },
    },
  };

  const remoteRefSchema = structuredClone(staleRemoteInlineSchema);
  remoteRefSchema.properties.checks.properties.ratchets = {
    $ref: "./ratchet-overrides.schema.json",
  } as unknown as typeof remoteRefSchema.properties.checks.properties.ratchets;

  const localRatchetSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://standards.melodic.software/policy-ratchets/ratchet-overrides.schema.json",
    type: "object",
    additionalProperties: false,
    properties: {
      mode: { enum: ["auto", "enforcing", "advisory"] },
      brandNewRatchet: { $ref: "#/$defs/ratchetToggle" },
    },
    $defs: { ratchetToggle: { enum: ["off", "warn", "error", true, false] } },
  };

  const docWithNewRatchet = {
    schemaVersion: 1,
    checks: { ratchets: { mode: "enforcing", brandNewRatchet: "error" } },
  };

  for (const remoteSchema of [staleRemoteInlineSchema, remoteRefSchema]) {
    const valid = validateAutomationDocument({
      automationDoc: docWithNewRatchet,
      remoteSchema,
      localRatchetSchema,
    });
    assert.equal(valid.ok, true, valid.errors.join("; "));
    assert.deepEqual(valid.errors, []);

    const bogusRatchet = validateAutomationDocument({
      automationDoc: {
        schemaVersion: 1,
        checks: { ratchets: { mode: "enforcing", bogusUnknownRatchet: "error" } },
      },
      remoteSchema,
      localRatchetSchema,
    });
    assert.equal(bogusRatchet.ok, false);
    assert.ok(
      bogusRatchet.errors.some((e) => e.includes("bogusUnknownRatchet")),
      bogusRatchet.errors.join("; "),
    );

    const bogusTopLevel = validateAutomationDocument({
      automationDoc: { schemaVersion: 1, unknownTopLevel: true },
      remoteSchema,
      localRatchetSchema,
    });
    assert.equal(bogusTopLevel.ok, false);
    assert.ok(
      bogusTopLevel.errors.some((e) => e.includes("unknownTopLevel")),
      bogusTopLevel.errors.join("; "),
    );
  }
});

const noWait = () => Promise.resolve();

async function downloadSchema(responses: readonly Response[]) {
  const remaining = [...responses];
  const waits: number[] = [];
  const fetchImpl = (async () => remaining.shift()) as unknown as typeof fetch;
  const download = fetchRemoteAutomationSchema(
    "https://example.test/schema.json",
    fetchImpl,
    async (ms) => {
      waits.push(ms);
    },
  );
  const error = await download.then(
    () => undefined,
    (reason: unknown) => inspect(reason),
  );
  return { error, waits, unusedResponses: remaining.length };
}

function refusal(status: number, retryAfter?: string): Response {
  return new Response("refused", {
    status,
    headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
  });
}

test("fetchRemoteAutomationSchema retries 408 and 429 and waits as long as Retry-After asks", async () => {
  const schema = () => new Response("{}", { status: 200 });

  assert.deepEqual(await downloadSchema([refusal(429, "7"), refusal(408), schema()]), {
    error: undefined,
    waits: [7000, 1000],
    unusedResponses: 0,
  });
  for (const unusable of [undefined, "1.5", "-5", "soon"]) {
    assert.deepEqual((await downloadSchema([refusal(429, unusable), schema()])).waits, [20_000]);
  }
  assert.deepEqual((await downloadSchema([refusal(429, "0"), schema()])).waits, [500]);
  assert.deepEqual((await downloadSchema([refusal(403, "7"), schema()])).waits, [7000]);
  assert.deepEqual((await downloadSchema([refusal(403), schema()])).waits, []);

  const inThirtySeconds = new Date(Date.now() + 30_000).toUTCString();
  const [dateWait = 0] = (await downloadSchema([refusal(503, inThirtySeconds), schema()])).waits;
  assert.ok(dateWait > 20_000 && dateWait <= 30_000, String(dateWait));
});

test("fetchRemoteAutomationSchema stops when the total wait would pass its limit", async () => {
  const oneLongWait = await downloadSchema([refusal(429, "3600"), refusal(429)]);
  assert.deepEqual(oneLongWait.waits, []);
  assert.equal(oneLongWait.unusedResponses, 1);

  const twoWaits = await downloadSchema([refusal(429, "40"), refusal(429, "40"), refusal(429)]);
  assert.deepEqual(twoWaits.waits, [40_000]);
  assert.equal(twoWaits.unusedResponses, 1);
});

test("a failed schema download is not reported as a fault in automation.json", async () => {
  const rateLimited = await downloadSchema([refusal(429), refusal(429), refusal(429)]);
  assert.match(
    rateLimited.error ?? "",
    /Could not download .*schema\.json: HTTP 429.*automation\.json was not checked.*Fix: re-run this job/u,
  );
  for (const body of ["[]", "{"]) {
    const { error } = await downloadSchema([new Response(body, { status: 200 })]);
    assert.match(error ?? "", /schema\.json must be a JSON object\. Fix: correct that file/u);
  }
  const missing = await downloadSchema([refusal(404)]);
  assert.match(
    missing.error ?? "",
    /HTTP 404.*automation\.json was not checked.*Fix: correct the/u,
  );
  assert.doesNotMatch(missing.error ?? "", /cause/u);
  const forbidden = await downloadSchema([refusal(403)]);
  assert.match(forbidden.error ?? "", /HTTP 403.*Fix: re-run this job/u);
});

test("validateRepoAutomationSchema and fetchRemoteAutomationSchema fail closed on malformed or missing remote schema", async () => {
  const missingRatchetsSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: { checks: { type: "object", properties: {} } },
  };
  await assert.rejects(
    validateRepoAutomationSchema({ rootDir: REPO_ROOT, remoteSchema: missingRatchetsSchema }),
    /missing properties\.checks\.properties\.ratchets/u,
  );

  let attempts = 0;
  const flakyFetch = (async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response("upstream error", { status: 503 });
    }
    return new Response(JSON.stringify({ type: "object" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const fetched = await fetchRemoteAutomationSchema(
    "https://example.test/schema.json",
    flakyFetch,
    noWait,
  );
  assert.equal(attempts, 2);
  assert.deepEqual(fetched, { type: "object" });

  let notFoundAttempts = 0;
  const notFoundFetch = (async () => {
    notFoundAttempts += 1;
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  await assert.rejects(
    fetchRemoteAutomationSchema("https://example.test/missing.json", notFoundFetch, noWait),
    /HTTP 404/u,
  );
  assert.equal(notFoundAttempts, 1);
});

test("validateRepoAutomationSchema loads the schema files that the remote schema refers to", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "automation-schema-"));
  const files: Record<string, unknown> = {
    "automation.schema.json": {
      type: "object",
      additionalProperties: false,
      properties: {
        checks: {
          type: "object",
          properties: { ratchets: { $ref: "./ratchet-overrides.schema.json" } },
        },
        conventions: { $ref: "./conventions.schema.json" },
      },
    },
    "conventions.schema.json": {
      type: "object",
      additionalProperties: false,
      properties: { branch: { $ref: "./branch.schema.json#/$defs/name" } },
    },
    "branch.schema.json": { $defs: { name: { type: "string" } } },
  };
  const requested: string[] = [];
  const fetchImpl = (async (url: string) => {
    const name = path.posix.basename(url);
    requested.push(name);
    return Object.hasOwn(files, name)
      ? new Response(JSON.stringify(files[name]), { status: 200 })
      : new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  const validate = (conventions: unknown) => {
    fs.writeFileSync(path.join(rootDir, "ratchets.json"), '{"type":"object"}');
    fs.writeFileSync(path.join(rootDir, "automation.json"), JSON.stringify({ conventions }));
    return validateRepoAutomationSchema({
      rootDir,
      localRatchetSchemaPath: "ratchets.json",
      fetchImpl,
      wait: noWait,
    });
  };
  try {
    assert.deepEqual(await validate({ branch: "main" }), { ok: true, errors: [] });
    assert.deepEqual(requested, [
      "automation.schema.json",
      "conventions.schema.json",
      "branch.schema.json",
    ]);
    assert.deepEqual(await validate({ branch: 1 }), {
      ok: false,
      errors: ["automation.json.conventions.branch: must be string"],
    });
    delete files["branch.schema.json"];
    await assert.rejects(validate({ branch: "main" }), /branch\.schema\.json: HTTP 404/u);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("validateRepoAutomationSchema reads every schema from the ci-workflows checkout it is given", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "automation-schema-"));
  const schemas = path.join(rootDir, "ci-workflows/schemas/v1");
  const write = (file: string, content: unknown) => fs.writeFileSync(file, JSON.stringify(content));
  const fetchImpl = (() => assert.fail("a schema was downloaded")) as unknown as typeof fetch;
  const validate = () =>
    validateRepoAutomationSchema({
      rootDir,
      localRatchetSchemaPath: "ratchets.json",
      ciWorkflowsDir: path.join(rootDir, "ci-workflows"),
      fetchImpl,
    });
  try {
    fs.mkdirSync(schemas, { recursive: true });
    write(path.join(rootDir, "ratchets.json"), { type: "object" });
    write(path.join(rootDir, "automation.json"), { conventions: { branch: 1 } });
    write(path.join(schemas, "automation.schema.json"), {
      type: "object",
      properties: {
        checks: { type: "object", properties: { ratchets: {} } },
        conventions: { $ref: "./conventions.schema.json" },
      },
    });
    await assert.rejects(
      validate(),
      /checkout has no automation schema .*conventions\.schema\.json.*Fix: check out \/schemas/u,
    );
    write(path.join(schemas, "conventions.schema.json"), {
      type: "object",
      properties: { branch: { type: "string" } },
    });
    assert.deepEqual(await validate(), {
      ok: false,
      errors: ["automation.json.conventions.branch: must be string"],
    });
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("run-policies.ts keeps static imports dependency-free for bootstrap subcommands", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, "run-policies.ts"), "utf8");
  const staticImports = [
    ...source.matchAll(/^\s*import\s+[\s\S]*?\s+from\s+["']([^"']+)["'];/gmu),
  ].map((match) => match[1] ?? "");
  assert.ok(staticImports.length > 0, "expected static node:* imports in run-policies.ts");
  for (const specifier of staticImports) {
    assert.ok(
      specifier.startsWith("node:"),
      `run-policies.ts static import '${specifier}' must use node:* so install-deps works before node_modules exists`,
    );
  }
});

test("validateAutomationDocument reports nested and escaped error paths in dotted form", () => {
  const { ok, errors } = validateAutomationDocument({
    automationDoc: { nested: { "a/b~c": ["not a number"] } },
    remoteSchema: {
      type: "object",
      properties: {
        checks: { type: "object", properties: { ratchets: { type: "object" } } },
        nested: {
          type: "object",
          additionalProperties: { type: "array", items: { type: "number" } },
        },
      },
    },
    localRatchetSchema: {
      $id: "https://example.test/ratchet-overrides.schema.json",
      type: "object",
    },
  });
  assert.equal(ok, false);
  assert.deepEqual(errors, ["automation.json.nested.a/b~c.0: must be number"]);
});

test("fetchRemoteAutomationSchema reports the last error once its retries run out", async () => {
  let attempts = 0;
  const failingFetch = (async () => {
    attempts += 1;
    throw new Error(`network down ${String(attempts)}`);
  }) as typeof fetch;
  await assert.rejects(
    fetchRemoteAutomationSchema("https://example.test/schema.json", failingFetch, noWait),
    /network down 3/u,
  );
  assert.equal(attempts, 3);
});

test("policy lints compare with the base branch of a pull request and of the merge queue", () => {
  const compareWithMain = ["--", "--base-ref", "origin/main"];
  assert.deepEqual(baseRefArguments("main"), compareWithMain);
  assert.deepEqual(baseRefArguments("refs/heads/main"), compareWithMain);
  assert.deepEqual(baseRefArguments("refs/heads/release/v1"), [
    "--",
    "--base-ref",
    "origin/release/v1",
  ]);
  assert.deepEqual(baseRefArguments(""), []);
});

test("the policy job gives the lints a base branch in the merge queue and the history to compare with it", () => {
  const workflow = fs.readFileSync(
    path.join(import.meta.dirname, "../../workflows/_pr-policy-checks.yml"),
    "utf8",
  );
  const baseRefs = [...workflow.matchAll(/^ +BASE_REF: \$\{\{ (.*) \}\}$/gmu)].map(
    (match) => match[1],
  );
  const pullRequestOrQueue = "github.base_ref || github.event.merge_group.base_ref";
  assert.deepEqual(baseRefs, [
    pullRequestOrQueue,
    pullRequestOrQueue,
    pullRequestOrQueue,
    pullRequestOrQueue,
    pullRequestOrQueue,
    pullRequestOrQueue,
  ]);
  assert.match(workflow, /- name: Check out\n(?: {8,}.*\n)*? +fetch-depth: 0\n/u);
});

test("the Python lane reads its tool versions from ci-workflows and stops without them", (t) => {
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "ci-workflows-"));
  t.after(() => fs.rmSync(checkout, { recursive: true, force: true }));
  const reason = /Fix: set CI_WORKFLOWS_DIR to a melodic-software\/ci-workflows checkout at main/u;
  assert.throws(() => readPythonToolVersion("ruff", ""), reason);
  assert.throws(() => readPythonToolVersion("ruff", checkout), reason);

  const action = path.join(checkout, ".github/actions/ruff/action.yml");
  fs.mkdirSync(path.dirname(action), { recursive: true });
  fs.writeFileSync(action, "inputs:\n  paths:\n    default: '.'\n");
  assert.throws(() => readPythonToolVersion("ruff", checkout), reason);
  fs.writeFileSync(
    action,
    "inputs:\n  version:\n    description: Ruff version.\n    default: 0.17.8\n",
  );
  assert.equal(readPythonToolVersion("ruff", checkout), "0.17.8");

  const engine = path.join(checkout, ".github/actions/check-static-analysis/tools/ty.mjs");
  fs.mkdirSync(path.dirname(engine), { recursive: true });
  fs.writeFileSync(engine, 'const PINNED_TY_VERSION = "1.5.0";\n');
  assert.equal(readPythonToolVersion("ty", checkout), "1.5.0");
});
