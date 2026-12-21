import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import { normalizeArch, resolveToolSpec, SUPPORTED_ARCHES, TOOL_SPECS } from "./install-tool.ts";
import { runCommandsParallel } from "./run-policies.ts";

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

test("version-bump policy.yaml regex pins match install-tool.ts versions and dual-arch digests", () => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const policyText = fs.readFileSync(
    path.join(repoRoot, ".github", "version-bump", "policy.yaml"),
    "utf8",
  );
  const installToolLines = fs
    .readFileSync(path.join(import.meta.dirname, "install-tool.ts"), "utf8")
    .split(/\r?\n/u);
  const policy = parseYaml(policyText) as {
    tools: Record<
      string,
      {
        file?: string;
        version?: { regex?: string };
        fields?: Array<{ file?: string; path?: { regex?: string } | string }>;
      }
    >;
  };

  function captureSingleLine(pattern: string): string {
    const regex = new RegExp(pattern, "u");
    const matches: string[] = [];
    for (const line of installToolLines) {
      const m = regex.exec(line);
      if (m?.[1] !== undefined) {
        matches.push(m[1]);
      }
    }
    assert.equal(
      matches.length,
      1,
      `Expected exactly 1 match in install-tool.ts for /${pattern}/, found ${String(matches.length)}`,
    );
    return matches[0] ?? "";
  }

  for (const name of Object.keys(TOOL_SPECS)) {
    const entry = policy.tools[name];
    assert.ok(entry, `policy.yaml must declare tool '${name}'`);
    assert.equal(entry.file, ".github/capabilities/ci-tools/install-tool.ts");
    assert.ok(entry.version?.regex, `policy.yaml tool '${name}' must use a version regex`);

    const x64 = resolveToolSpec(name, "x64");
    const arm64 = resolveToolSpec(name, "arm64");
    assert.equal(captureSingleLine(entry.version.regex), x64.version);

    const installToolDigests = (entry.fields ?? [])
      .filter((field) => !field.file && typeof field.path === "object" && field.path?.regex)
      .map((field) => captureSingleLine((field.path as { regex: string }).regex));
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
