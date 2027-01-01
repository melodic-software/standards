import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { RULE_GROUPS, writeLayeredConfig } from "./lib/biome-layers.mjs";

const LAYERS_SCRIPT = path.join(import.meta.dirname, "lib", "biome-layers.mjs");
const NOT_GROUPS = new Set(["preset", "recommended"]);

test("the list of rule groups holds each group of the pinned Biome", () => {
  const schemaFile = createRequire(import.meta.url).resolve(
    "@biomejs/biome/configuration_schema.json",
  );
  const schema = JSON.parse(fs.readFileSync(schemaFile, "utf8"));
  const groups = Object.keys(schema.$defs.Rules.properties).filter((key) => !NOT_GROUPS.has(key));

  assert.deepEqual(new Set(RULE_GROUPS), new Set(groups));
});

function writeLayers(t, repositoryFiles) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "biome-layers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of repositoryFiles) fs.writeFileSync(path.join(root, name), "{}\n");
  const configPath = path.join(root, "layers.json");
  const { status, stderr } = spawnSync(process.execPath, [LAYERS_SCRIPT, configPath], {
    cwd: root,
    encoding: "utf8",
  });
  const layers = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, "utf8")).extends.map((file) => path.basename(file))
    : [];
  return { status, stderr, ownLayers: layers.slice(1) };
}

test("a second Biome file in the root stops the check, because Biome ignores it", (t) => {
  for (const [read, ignored] of [
    ["biome.json", "biome.jsonc"],
    ["biome.jsonc", ".biome.json"],
  ]) {
    const { status, stderr, ownLayers } = writeLayers(t, [ignored, read]);
    assert.equal(status, 1);
    assert.ok(stderr.includes(`Biome reads only ${read}, so no setting in ${ignored} applies.`));
    assert.deepEqual(ownLayers, []);
  }
});

for (const name of ["biome.json", "biome.jsonc", ".biome.json", ".biome.jsonc"]) {
  test(`${name} alone is the repository's own layer`, (t) => {
    assert.deepEqual(writeLayers(t, [name]), { status: 0, stderr: "", ownLayers: [name] });
  });
}

test("without the cross-file rules Biome reads only the files that it is asked to check", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "biome-layers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const launcher = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
  fs.mkdirSync(path.join(root, "other"));
  fs.writeFileSync(path.join(root, "other", "biome.json"), '{ "root": true }\n');
  fs.writeFileSync(path.join(root, "a.js"), "export const a = 1;\n");

  const readsOtherFolder = (withCrossFileRules) => {
    const configPath = path.join(root, "layers.json");
    writeLayeredConfig({
      repositoryRoot: root,
      configPath,
      withComplexity: true,
      withCrossFileRules,
    });
    const args = [launcher, "lint", "--vcs-enabled=false", `--config-path=${configPath}`, "a.js"];
    const { stdout, stderr } = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
    assert.match(stdout + stderr, /Checked 1 file|nested root configuration/u);
    return (stdout + stderr).includes("nested root configuration");
  };

  assert.equal(readsOtherFolder(false), false);
  assert.equal(readsOtherFolder(true), true);
});
