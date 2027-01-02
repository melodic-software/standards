import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import test from "node:test";

import { main } from "./check-language-coverage.mjs";

const STANDARDS_ROOT = path.join(import.meta.dirname, "../..");
const MARKDOWNLINT = path.join(
  STANDARDS_ROOT,
  "node_modules/markdownlint-cli2/markdownlint-cli2-bin.mjs",
);
const SHARED_CONFIG = path.join(STANDARDS_ROOT, ".markdownlint-cli2.jsonc");
const CONFIG = ".markdownlint-cli2.jsonc";
const REASON = "outside-limit: the sender owns the text: https://example.com/source";

function createRepository(t, contents) {
  const root = mkdtempSync(path.join(os.tmpdir(), "repository-exclusions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(contents)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    const text = typeof content === "string" ? content : JSON.stringify(content);
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

async function runGate(t, { files, ...settings }) {
  const root = createRepository(t, settings);
  let out = "";
  const code = await main(["--root", root, "--files-stdin", "--json"], {
    stdin: Readable.from([files.join("\n")]),
    stdout: { write: (chunk) => (out += chunk) },
  });
  const { findings, stats } = JSON.parse(out);
  return { code, stats, findings, rules: findings.map(({ rule, file }) => [rule, file]) };
}

const automation = (runChecks) => ({ checks: { runChecks } });

test("a Markdown file under ignores counts as excluded, with the reason above the entry", async (t) => {
  const files = ["mail/a.md", "mail/b.markdown", "mail/c.js", "README.md"];
  const explained = `{ "ignores": [\n// ${REASON}\n"mail/**"\n] }`;
  const { code, stats } = await runGate(t, { files, [CONFIG]: explained });
  assert.deepEqual([code, stats], [0, { checked: 2, excluded: { [REASON]: 2 } }]);
});

test("an ignores entry without a reason fails once it leaves out a tracked Markdown file", async (t) => {
  const run = (ignores, files) => runGate(t, { files, [CONFIG]: { ignores } });
  assert.equal((await run(["mail/**"], ["README.md", "mail/a.js"])).code, 0);
  for (const pattern of ["**", "mail", "!mail/**"]) {
    const { rules, findings, stats } = await run([pattern], ["mail/a.md", "mail/b.md"]);
    assert.deepEqual(rules, [["unexplained-exclusion", CONFIG]], pattern);
    assert.match(findings[0].message, /ignores excludes files .*Fix:.*Not a fix:/u);
    assert.equal(stats.checked, 0);
  }
  const escaped = await runGate(t, {
    files: ["mail/a.md"],
    [CONFIG]: String.raw`{ "ignores": [
      // ${REASON}
      "other/**", "\u002a\u002a"] }`,
  });
  assert.equal(escaped.code, 1, "a pattern in JSON escapes still leaves files out");
});

test("a YAML file and a file in a folder can leave Markdown out too", async (t) => {
  const yaml = (comment) => `ignores:\n${comment}  - "mail/**"\n`;
  const files = ["mail/a.md"];
  const config = ".markdownlint-cli2.yaml";
  assert.equal((await runGate(t, { files, [config]: yaml(`  # ${REASON}\n`) })).code, 0);
  assert.deepEqual((await runGate(t, { files, [config]: yaml("") })).rules, [
    ["unexplained-exclusion", config],
  ]);
  const nested = await runGate(t, { files, [`mail/${CONFIG}`]: { ignores: ["*.md"] } });
  assert.deepEqual(nested.rules, [["unexplained-exclusion", `mail/${CONFIG}`]]);
});

test("globs in a YAML file can leave Markdown out too", async (t) => {
  const config = ".markdownlint-cli2.yaml";
  const files = ["docs/a.md", "README.md"];
  for (const globs of ['globs: ["!docs/**"]\n', 'globs:\n  - "!docs/**"\n']) {
    const { rules, stats } = await runGate(t, { files, [config]: globs });
    assert.deepEqual([rules, stats.checked], [[["unexplained-exclusion", config]], 1], globs);
  }
});

test("a pattern cannot start a line of its own in the message", async (t) => {
  const pattern = "m[a\n::error::text]il/**";
  for (const options of [{ ignores: [pattern] }, { globs: [`!${pattern}`] }]) {
    const { findings } = await runGate(t, { files: ["mail/a.md"], [CONFIG]: options });
    assert.equal(findings.length, 1);
    assert.doesNotMatch(findings[0].message, /\p{Cc}/u);
  }
});

test("a glob in automation.json that leaves Markdown out fails and names the place for a reason", async (t) => {
  const files = ["README.md", "mail/a.md"];
  for (const [settings, pattern] of [
    [{ markdownExtraGlobs: "!mail/**" }, "'!mail/\\*\\*'"],
    [{ markdownExtraGlobs: [".github/**/*.md", "#mail"] }, "'!mail'"],
    [{ markdownGlobs: "*.md" }, "markdownGlobs excludes Markdown files"],
  ]) {
    const { rules, findings } = await runGate(t, {
      files,
      "automation.json": automation(settings),
    });
    assert.deepEqual(rules, [["unexplained-exclusion", "automation.json"]], pattern);
    assert.match(findings[0].message, new RegExp(pattern, "u"));
    assert.match(findings[0].message, /"ignores" of \.markdownlint-cli2\.jsonc.*Not a fix:/u);
  }
  for (const settings of [
    { markdownExtraGlobs: ".github/**/*.md" },
    { markdownExtraGlobs: "!mail/** mail/a.md" },
    { lycheeOfflineExclude: "mail" },
  ]) {
    const { code, stats } = await runGate(t, { files, "automation.json": automation(settings) });
    assert.deepEqual([code, stats], [0, { checked: 2, excluded: {} }]);
  }
});

test("a glob in automation.json passes when the registry or an explained entry leaves the file out", async (t) => {
  const settings = automation({ markdownExtraGlobs: "!tests/fixtures/** !mail/**" });
  const { code, stats } = await runGate(t, {
    files: ["README.md", "mail/a.md", "tests/fixtures/bad.md"],
    "automation.json": settings,
    [CONFIG]: `{ "ignores": [\n// ${REASON}\n"mail/**"\n] }`,
  });
  assert.deepEqual([code, stats.checked, stats.excluded[REASON]], [0, 1, 1]);
});

const PAGES = ["README", "docs/x", "docs/deep/y", "a/docs/z", "n/one", "n/sub/one", "rules/README"]
  .concat(["rules/docs/q", ".hid/h"])
  .map((name) => `${name}.md`);

function listReadByMarkdownlint(root, globs) {
  const args = [MARKDOWNLINT, "--config", SHARED_CONFIG, "**/*.md", "**/*.markdown", ...globs];
  const { stdout, stderr } = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  return new Set(`${stdout}${stderr}`.match(/^[^\s:]+\.md(?=:)/gmu));
}

test("the gate and markdownlint-cli2 agree on the files that a setting leaves out", async (t) => {
  const cases = [
    ...["docs", "docs/", "./docs/**", "/docs/**", "**/docs", "docs/*", "README.md", "DOCS/**"],
    ...["**/*.{md,x}", "**/{one,q}.md", ".hid", "**"],
  ].map((pattern) => ({ options: { ignores: [pattern] } }));
  const globs = ["!docs/** docs/x.md", "docs/x.md !docs/**", "!docs", "#docs", "!**/one.md"];
  cases.push(...globs.map((extra) => ({ extra })), { options: { globs: ["!docs/**"] } });
  cases.push({ yaml: 'globs: ["!docs/**"]\n' }, { yaml: 'ignores:\n  - "docs/**"\n' });
  for (const { options = {}, extra = "", yaml } of cases) {
    const contents = {
      ...Object.fromEntries(PAGES.map((page) => [page, "No heading\n"])),
      ...(yaml ? { ".markdownlint-cli2.yaml": yaml } : { [CONFIG]: options }),
      [`n/${CONFIG}`]: { ignores: ["one.md"] },
      "rules/.markdownlint.json": { MD013: false },
      "automation.json": automation({ markdownExtraGlobs: extra }),
    };
    const read = listReadByMarkdownlint(
      createRepository(t, contents),
      extra.split(" ").filter(Boolean),
    );
    const isCounted = async (page) =>
      (await runGate(t, { ...contents, files: [page] })).stats.checked === 1;
    const counted = [];
    for (const page of PAGES) {
      if (await isCounted(page)) counted.push(page);
    }
    assert.deepEqual(
      counted,
      PAGES.filter((page) => read.has(page)),
      JSON.stringify([options, extra, yaml]),
    );
  }
});
