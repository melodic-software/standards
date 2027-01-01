import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkSwitchDocs,
  checkSwitchDocsFiles,
  DEFAULT_SWITCH_DOCS_PATH,
  parseArguments,
  renderSwitchesTable,
  renderSwitchRow,
  replaceSwitchesTable,
  SWITCH_DOCS_REL_PATH,
  TABLE_END_MARKER,
  TABLE_START_MARKER,
  writeSwitchDocsFile,
} from "./switch-docs.mjs";
import { DEFAULT_SWITCHES_PATH, loadSwitchesManifest } from "./switches.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const CLI_PATH = path.join(HERE, "switch-docs.mjs");

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), "switch-docs-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("committed configuration-switch-naming.md matches committed switches.json with zero drift", async () => {
  const drift = await checkSwitchDocsFiles({
    manifestPath: DEFAULT_SWITCHES_PATH,
    docPath: DEFAULT_SWITCH_DOCS_PATH,
  });
  assert.deepEqual(drift, []);
});

test("renderSwitchesTable includes every switch in switches.json with matching scope, kind, unset default, and description", async () => {
  const manifest = await loadSwitchesManifest(DEFAULT_SWITCHES_PATH);
  const table = renderSwitchesTable(manifest);

  for (const entry of manifest.switches) {
    assert.ok(table.includes(renderSwitchRow(entry)), `missing rendered row for ${entry.name}`);
  }
  assert.match(
    table,
    /\| `AUTOMATION_LANES_REPO_ENABLED` \| Repository \| Safety brake \(fail-closed\) \| Off \(`disabled`\) \|/,
  );
  assert.doesNotMatch(table, /None to rely on/);
});

test("checkSwitchDocs catches drifted unset default, kind, scope, missing switch, and extra switch", async () => {
  const manifest = await loadSwitchesManifest(DEFAULT_SWITCHES_PATH);
  const validDoc = `# Naming\n\n${renderSwitchesTable(manifest)}\n`;
  assert.deepEqual(checkSwitchDocs({ manifest, markdown: validDoc }), []);

  const driftedUnset = validDoc.replace(
    "| `AUTOMATION_LANES_REPO_ENABLED` | Repository | Safety brake (fail-closed) | Off (`disabled`) |",
    "| `AUTOMATION_LANES_REPO_ENABLED` | Repository | Safety brake | None to rely on |",
  );
  const unsetFindings = checkSwitchDocs({ manifest, markdown: driftedUnset });
  assert.equal(unsetFindings.length, 1);
  assert.match(unsetFindings[0], /`AUTOMATION_LANES_REPO_ENABLED`.*differs from switches\.json/);

  const driftedScope = validDoc.replace(
    "| `MERGE_QUEUE_SELECTIVE_CI_ENABLED` | Organization |",
    "| `MERGE_QUEUE_SELECTIVE_CI_ENABLED` | Repository |",
  );
  const scopeFindings = checkSwitchDocs({ manifest, markdown: driftedScope });
  assert.equal(scopeFindings.length, 1);
  assert.match(scopeFindings[0], /`MERGE_QUEUE_SELECTIVE_CI_ENABLED`.*differs from switches\.json/);

  const droppedRow = validDoc.replace(/^\| `OPENAI_PROVIDER_DISABLED` \|.*$\n/mu, "");
  const missingFindings = checkSwitchDocs({ manifest, markdown: droppedRow });
  assert.equal(missingFindings.length, 1);
  assert.match(missingFindings[0], /missing canonical switch row for `OPENAI_PROVIDER_DISABLED`/);

  const extraRow = validDoc.replace(
    `\n\n${TABLE_END_MARKER}`,
    `\n| \`STALE_SWITCH_DISABLED\` | Organization | Stage opt-out | On (\`enabled\`) | Stale row. |\n\n${TABLE_END_MARKER}`,
  );
  const extraFindings = checkSwitchDocs({ manifest, markdown: extraRow });
  assert.equal(extraFindings.length, 1);
  assert.match(extraFindings[0], /unexpected switch row `STALE_SWITCH_DISABLED`/);
});

test("checkSwitchDocs flags missing, duplicate, or reversed table markers", async () => {
  const manifest = await loadSwitchesManifest(DEFAULT_SWITCHES_PATH);

  const missingMarkers = checkSwitchDocs({ manifest, markdown: "# No markers\n" });
  assert.equal(missingMarkers.length, 1);
  assert.match(missingMarkers[0], /Missing table markers/);

  const reversedMarkers = checkSwitchDocs({
    manifest,
    markdown: `${TABLE_END_MARKER}\n${TABLE_START_MARKER}\n`,
  });
  assert.equal(reversedMarkers.length, 1);
  assert.match(reversedMarkers[0], /end marker appears before start marker/);

  const duplicateStart = checkSwitchDocs({
    manifest,
    markdown: `${TABLE_START_MARKER}\n${TABLE_START_MARKER}\n${TABLE_END_MARKER}\n`,
  });
  assert.equal(duplicateStart.length, 1);
  assert.match(duplicateStart[0], /Duplicate start marker/);
});

test("replaceSwitchesTable preserves surrounding prose and writeSwitchDocsFile repairs drift", async () => {
  const manifest = await loadSwitchesManifest(DEFAULT_SWITCHES_PATH);
  const before = "# Header\n\nIntro prose.\n\n";
  const after = "\n\nTrailing prose.\n";
  const stale = `${before}${TABLE_START_MARKER}\n| stale |\n${TABLE_END_MARKER}${after}`;

  const updated = replaceSwitchesTable(stale, manifest);
  assert.ok(updated.startsWith(before));
  assert.ok(updated.endsWith(after));
  assert.deepEqual(checkSwitchDocs({ manifest, markdown: updated }), []);

  await withTempDir(async (dir) => {
    const docPath = path.join(dir, SWITCH_DOCS_REL_PATH);
    await mkdir(path.dirname(docPath), { recursive: true });
    await writeFile(docPath, stale, "utf8");

    const beforeDrift = await checkSwitchDocsFiles({
      manifestPath: DEFAULT_SWITCHES_PATH,
      docPath,
    });
    assert.ok(beforeDrift.length > 0);

    const written = await writeSwitchDocsFile({ manifestPath: DEFAULT_SWITCHES_PATH, docPath });
    assert.equal(written, manifest.switches.length);
    assert.deepEqual(
      await checkSwitchDocsFiles({ manifestPath: DEFAULT_SWITCHES_PATH, docPath }),
      [],
    );
    const writtenContent = await readFile(docPath, "utf8");
    assert.equal(writtenContent, updated);
  });
});

test("checkSwitchDocsFiles reports missing target doc cleanly", async () => {
  await withTempDir(async (dir) => {
    const drift = await checkSwitchDocsFiles({
      manifestPath: DEFAULT_SWITCHES_PATH,
      docPath: path.join(dir, "missing.md"),
      displayPath: "missing.md",
    });
    assert.deepEqual(drift, ["missing.md: missing"]);
  });
});

test("CLI supports check, write, and rejects invalid arguments", async () => {
  const passRun = spawnSync(process.execPath, [CLI_PATH, "check", "--root", ROOT], {
    encoding: "utf8",
  });
  assert.equal(passRun.status, 0, passRun.stderr || passRun.stdout);
  assert.match(passRun.stdout, /matches switches\.json/);

  const badMode = spawnSync(process.execPath, [CLI_PATH, "invalid"], { encoding: "utf8" });
  assert.equal(badMode.status, 2);
  assert.match(badMode.stderr, /usage: switch-docs\.mjs \[check\|write\]/);

  assert.throws(() => parseArguments(["check", "--root", ""]), /--root must be a non-empty path/);

  await withTempDir(async (dir) => {
    const docPath = path.join(dir, SWITCH_DOCS_REL_PATH);
    await mkdir(path.dirname(docPath), { recursive: true });
    await writeFile(docPath, `${TABLE_START_MARKER}\n| stale |\n${TABLE_END_MARKER}\n`, "utf8");

    const failRun = spawnSync(
      process.execPath,
      [CLI_PATH, "check", "--manifest", DEFAULT_SWITCHES_PATH, "--doc", docPath],
      { encoding: "utf8" },
    );
    assert.equal(failRun.status, 1);
    assert.match(failRun.stderr, /drift:/);
    assert.match(failRun.stderr, /switch-docs\.mjs write/);

    const writeRun = spawnSync(
      process.execPath,
      [CLI_PATH, "write", "--manifest", DEFAULT_SWITCHES_PATH, "--doc", docPath],
      { encoding: "utf8" },
    );
    assert.equal(writeRun.status, 0, writeRun.stderr || writeRun.stdout);

    const recheckRun = spawnSync(
      process.execPath,
      [CLI_PATH, "check", "--manifest", DEFAULT_SWITCHES_PATH, "--doc", docPath],
      { encoding: "utf8" },
    );
    assert.equal(recheckRun.status, 0, recheckRun.stderr || recheckRun.stdout);
  });
});
