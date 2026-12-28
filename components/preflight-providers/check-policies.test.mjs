import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { commitFiles, useRepository } from "../policy-ratchets/test-repository.mjs";
import { loadManifest } from "./provider.mjs";

const EXPECTED_CHECK_POLICIES = {
  actionlint: "../../.github/actionlint.yaml",
  editorconfig: "../../.editorconfig-checker.json",
  hadolint: "../../.hadolint.yaml",
  markdownlint: "../../.markdownlint-cli2.jsonc",
  "powershell-analyzer": "../../PSScriptAnalyzerSettings.psd1",
  shellcheck: "../../.shellcheckrc",
  typos: "../../_typos.toml",
  yamllint: "../../.yamllint.yaml",
  zizmor: "../../.github/zizmor.yaml",
};
const MARKDOWNLINT_CLI = "markdownlint-cli2";

test("manifest.checkPolicies maps each built-in check to its shared policy file", async () => {
  const manifest = await loadManifest();
  assert.deepEqual(manifest.checkPolicies, EXPECTED_CHECK_POLICIES);
  for (const [id, policyPath] of Object.entries(manifest.checkPolicies)) {
    const file = path.resolve(import.meta.dirname, policyPath);
    assert.ok(statSync(file).isFile(), `checkPolicies.${id} must name a regular file: ${file}`);
  }
});

test("checkPolicies.markdownlint applies the shared rules and merges a repository override", async (t) => {
  const { checkPolicies } = await loadManifest();
  assert.ok(checkPolicies.markdownlint, "manifest.json must define checkPolicies.markdownlint");
  const policy = path.resolve(import.meta.dirname, checkPolicies.markdownlint);
  const localBin = path.resolve(import.meta.dirname, "../../node_modules/.bin", MARKDOWNLINT_CLI);
  const bin = existsSync(localBin) ? localBin : MARKDOWNLINT_CLI;
  const longProse =
    "This paragraph deliberately runs past eighty characters so the shared line length rule matters.\n";
  const { rootDir: repo } = useRepository(t);
  commitFiles(repo, {
    "valid.md": `# Title\n\n${longProse}`,
    "list.md": "# Title\n\n* item\n",
    "paragraph.md": longProse,
  });

  const lint = (file) =>
    spawnSync(bin, ["--config", policy, "--no-globs", file], { cwd: repo, encoding: "utf8" });
  const valid = lint("valid.md");
  if (bin === MARKDOWNLINT_CLI && valid.error?.code === "ENOENT") {
    return t.skip(`${MARKDOWNLINT_CLI} not installed (run npm ci)`);
  }
  assert.ifError(valid.error);
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);

  const violations = { "list.md": /\bMD004\b/u, "paragraph.md": /\bMD041\b/u };
  for (const [file, rule] of Object.entries(violations)) {
    const result = lint(file);
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, rule);
  }

  const overlay = path.join(repo, ".markdownlint-cli2.jsonc");
  writeFileSync(overlay, JSON.stringify({ config: { MD041: false } }));
  const overlaid = lint("paragraph.md");
  assert.ifError(overlaid.error);
  assert.equal(overlaid.status, 0, overlaid.stdout + overlaid.stderr);
});
