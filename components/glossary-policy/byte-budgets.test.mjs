import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { checkRepository } from "./check-glossaries.mjs";
import {
  DEFAULT_POLICY_PATH,
  loadDefaultPolicy,
  REPO_CONFIG_RELATIVE_PATH,
  validatePolicyOverride,
} from "./lib/config.mjs";
import { validateGlossaries } from "./lib/validate.mjs";

const POLICY_TEXT = readFileSync(DEFAULT_POLICY_PATH, "utf8");
const POLICY = JSON.parse(POLICY_TEXT);
const KIB = 1024;
const MAP_LIMIT = 16 * KIB;
const TOTAL_LIMIT = 48 * KIB;
const STUDIO_MAP_BYTES = 10_357;
const STUDIO_GLOSSARY_BYTES = 34_590;
const STUDIO_PATHS = Array.from({ length: 7 }, (_, index) => `docs/glossary/area-${index}.md`);

function sizedMarkdown(text, bytes) {
  return text + "x".repeat(bytes - Buffer.byteLength(text));
}

function studioFixture({
  mapBytes = STUDIO_MAP_BYTES,
  glossaryBytes = STUDIO_GLOSSARY_BYTES,
} = {}) {
  const links = STUDIO_PATHS.map((file, index) => `- [Area ${index}](${file})`).join("\n");
  const files = {
    "index.txt": STUDIO_PATHS.map((_, index) => `Term ${index}`).join("\n"),
    "README.md": "[Glossary](GLOSSARY-MAP.md)\n",
    "GLOSSARY-MAP.md": sizedMarkdown(`# Café\n\n## Contexts\n\n${links}\n\n`, mapBytes),
  };
  const share = Math.floor(glossaryBytes / STUDIO_PATHS.length);
  const remainder = glossaryBytes % STUDIO_PATHS.length;
  for (const [index, file] of STUDIO_PATHS.entries()) {
    files[file] = sizedMarkdown(`## Term ${index}\n\nCafé `, share + (index < remainder ? 1 : 0));
  }
  return { files, config: { ...POLICY, additionalGlossaryPaths: STUDIO_PATHS } };
}

test("game-studio's map fits alongside seven declared glossaries", () => {
  const fixture = studioFixture();
  const sizes = STUDIO_PATHS.map((file) => Buffer.byteLength(fixture.files[file]));
  assert.equal(Buffer.byteLength(fixture.files["GLOSSARY-MAP.md"]), STUDIO_MAP_BYTES);
  assert.equal(
    sizes.reduce((sum, size) => sum + size, 0),
    STUDIO_GLOSSARY_BYTES,
  );
  assert.ok(sizes.every((size) => size < POLICY.maxBytes));
  const result = validateGlossaries(fixture);
  assert.deepEqual(result.findings, []);
  assert.equal(result.stats.additionalGlossaryCount, STUDIO_PATHS.length);
  assert.equal(result.stats.hasMap, true);
});

test("the map budget allows equality and rejects one extra UTF-8 byte", () => {
  const fixture = studioFixture({ mapBytes: MAP_LIMIT, glossaryBytes: TOTAL_LIMIT - MAP_LIMIT });
  assert.deepEqual(validateGlossaries(fixture).findings, []);
  const oversized = studioFixture({
    mapBytes: MAP_LIMIT + 1,
    glossaryBytes: TOTAL_LIMIT - MAP_LIMIT - 1,
  });
  const { findings } = validateGlossaries(oversized);
  assert.deepEqual(
    findings.map((item) => item.rule),
    ["glossary-map-max-bytes"],
  );
  assert.equal(findings[0].file, "GLOSSARY-MAP.md");
  assert.ok(findings[0].message.includes(String(MAP_LIMIT + 1)));
});

test("the total budget rejects one extra byte with every file within its own limit", () => {
  const oversized = studioFixture({ glossaryBytes: TOTAL_LIMIT - STUDIO_MAP_BYTES + 1 });
  const { findings } = validateGlossaries(oversized);
  assert.deepEqual(
    findings.map((item) => item.rule),
    ["glossary-max-total-bytes"],
  );
  assert.equal(findings[0].file, "GLOSSARY-MAP.md");
  assert.ok(findings[0].message.includes(String(TOTAL_LIMIT + 1)));
});

test("the staged total counts a custom map once and excludes undeclared glossaries and link targets", () => {
  const mapPath = "docs/TERMS.md";
  const map =
    "# Map\n\n## Contexts\n\n- [Root](../GLOSSARY.md)\n\n## Notes\n\n[Guide](guide.md#guide)";
  const result = validateGlossaries({
    files: {
      [mapPath]: map,
      "README.md": "[Glossary](GLOSSARY.md)\n",
      "GLOSSARY.md": "## Root\n\nDefinition.",
      "docs/guide.md": "# Guide",
    },
    config: {
      ...POLICY,
      glossaryMapPath: mapPath,
      additionalGlossaryPaths: [mapPath],
      maxBytes: Buffer.byteLength(map) - 1,
      maxTotalBytes: Buffer.byteLength(map),
    },
  });
  assert.deepEqual(result.findings, []);
  assert.equal(result.stats.glossaryCount, 1);
});

test("declared glossaries still share a total budget without a map", () => {
  const { files, config } = studioFixture();
  delete files["GLOSSARY-MAP.md"];
  config.maxTotalBytes = STUDIO_GLOSSARY_BYTES - 1;
  const { findings } = validateGlossaries({ files, config });
  assert.deepEqual(
    findings.map((item) => item.rule),
    ["glossary-max-total-bytes"],
  );
  assert.ok(STUDIO_PATHS.includes(findings[0].file));
});

test("repo overrides scope the total finding to changed contributors", async () => {
  const { files } = studioFixture();
  files[REPO_CONFIG_RELATIVE_PATH] = JSON.stringify({
    additionalGlossaryPaths: STUDIO_PATHS,
    mapMaxBytes: STUDIO_MAP_BYTES - 1,
    maxTotalBytes: STUDIO_MAP_BYTES + STUDIO_GLOSSARY_BYTES - 1,
  });
  const check = async (file) =>
    checkRepository({
      repoRoot: import.meta.dirname,
      changedFiles: [file],
      listFilesPort: async () => Object.keys(files),
      readFilePort: async (abs) =>
        abs === DEFAULT_POLICY_PATH
          ? POLICY_TEXT
          : (files[path.relative(import.meta.dirname, abs).replaceAll("\\", "/")] ?? null),
    });
  const map = await check("GLOSSARY-MAP.md");
  assert.deepEqual(
    map.findings.map((item) => item.rule),
    ["glossary-map-max-bytes", "glossary-max-total-bytes"],
  );
  const glossary = await check(STUDIO_PATHS.at(-1));
  assert.deepEqual(
    glossary.findings.map((item) => item.rule),
    ["glossary-max-total-bytes"],
  );
  assert.deepEqual((await check("unrelated.md")).findings, []);
});

test("schema and config loader agree on byte budget overrides", () => {
  const schema = JSON.parse(readFileSync(new URL("./policy.schema.json", import.meta.url), "utf8"));
  const validate = new Ajv2020().compile(schema);
  assert.equal(validate(POLICY), true);
  for (const key of ["maxBytes", "mapMaxBytes", "maxTotalBytes"]) {
    const override = { [key]: 1 };
    assert.equal(validate(override), true, key);
    assert.deepEqual(validatePolicyOverride(override), override);
    for (const value of [0, -1, 1.5, "2", null, true]) {
      const invalid = { [key]: value };
      assert.equal(validate(invalid), false, key);
      assert.throws(() => validatePolicyOverride(invalid), /must be a positive integer/);
    }
    const incomplete = { ...POLICY };
    delete incomplete[key];
    assert.throws(
      () => validatePolicyOverride(incomplete, "base", { requireAll: true }),
      /missing required policy key/,
    );
  }
});

test("downstream readers can load the canonical budgets without a repository", async () => {
  const defaults = await loadDefaultPolicy();
  assert.equal(defaults.maxBytes, 8 * KIB);
  assert.equal(defaults.mapMaxBytes, MAP_LIMIT);
  assert.equal(defaults.maxTotalBytes, TOTAL_LIMIT);
});
