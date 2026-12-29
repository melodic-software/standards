import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const [oldTree, newTree, modules] = process.argv.slice(2).map((p) => path.resolve(p));
const TEST = "components/lefthook/biome-lint-staged.test.mjs";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "equality-"));
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
let failures = 0;
const out = (line) => process.stdout.write(line + "\n");

const LINK = `
function linkBiome(rootDir) {
  if (process.env.WITH_MODULES !== "1") return;
  fs.appendFileSync(path.join(rootDir, ".git/info/exclude"), "node_modules\\n");
  fs.mkdirSync(path.join(rootDir, "node_modules"), { recursive: true });
  for (const name of [".bin", "@biomejs"]) fs.symlinkSync(path.join(process.env.MODULES, name), path.join(rootDir, "node_modules", name), "junction");
}
`;

const oldTest = execFileSync("git", ["show", "origin/main:" + TEST], {
  encoding: "utf8",
  cwd: newTree,
});
const patched = oldTest
  .replace("function useConsumer(", () => LINK + "\nfunction useConsumer(")
  .replace(
    "  fs.symlinkSync(STANDARDS, remote);",
    () => '  fs.symlinkSync(STANDARDS, remote, "junction");\n  linkBiome(rootDir);',
  )
  .replace(
    'return spawnSync("sh", [path.join(rootDir, hook), ...targets], {',
    () => 'const run = spawnSync("sh", [path.join(rootDir, hook), ...targets], {',
  )
  .replace(
    "    env: { ...GIT_ENV, ...env },\n  });\n}",
    () =>
      '    env: { ...GIT_ENV, ...env },\n  });\n  fs.appendFileSync(process.env.RUN_LOG, JSON.stringify({ rootDir, files, status: run.status, stdout: run.stdout, stderr: run.stderr }) + "\\n");\n  return run;\n}',
  );
if (!patched.includes("RUN_LOG") || !patched.includes("  linkBiome(rootDir);"))
  throw new Error("the test file changed");

const normalize = (text, rootDir) =>
  (text ?? "")
    .replaceAll("\\", "/")
    .replaceAll(rootDir.replaceAll("\\", "/"), "<repo>")
    .replace(/biome-hook\.\w+/gu, "biome-hook.X")
    .replace(/biome-snapshot-\w+/gu, "biome-snapshot-X")
    .replace(/ in \d+(?:\.\d+)?\s?\S?s\b/gu, " in T");

function runTests(tree, withModules) {
  const file = path.join(tree, "components/lefthook/equality.test.mjs");
  fs.writeFileSync(file, patched);
  const log = path.join(work, `${path.basename(tree)}-${withModules}.jsonl`);
  fs.writeFileSync(log, "");
  const run = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", "--test-skip-pattern=/comparison that cannot start/", file],
    {
      cwd: tree,
      encoding: "utf8",
      env: { ...env, RUN_LOG: log, WITH_MODULES: withModules, MODULES: modules },
      maxBuffer: 1e9,
    },
  );
  fs.rmSync(file);
  const rows = fs
    .readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  out(
    `${path.basename(tree)} modules=${withModules}: ${run.stdout.match(/^# (?:pass|fail) \d+/gmu)?.join(" ")} hook runs ${rows.length}`,
  );
  if (run.status !== 0)
    out(
      run.stdout
        .split("\n")
        .filter((l) => /^ *not ok|error:|ENO|EPERM/u.test(l))
        .slice(0, 40)
        .join("\n"),
    );
  return rows.map(({ rootDir, files, status, stdout, stderr }) => ({
    files,
    status,
    stdout: normalize(stdout, rootDir),
    stderr: normalize(stderr, rootDir),
  }));
}

function compareRows(label, a, b) {
  let equal = 0;
  const statuses = {};
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (JSON.stringify(a[i]) === JSON.stringify(b[i])) {
      equal += 1;
      statuses[a[i].status] = (statuses[a[i].status] ?? 0) + 1;
      continue;
    }
    failures += 1;
    if (failures <= 25)
      out(`DIFFERENT ${label} #${i}\nold ${JSON.stringify(a[i])}\nnew ${JSON.stringify(b[i])}`);
  }
  out(
    `${label}: ${equal} of ${Math.max(a.length, b.length)} equal, by exit status ${JSON.stringify(statuses)}`,
  );
}

for (const withModules of ["0", "1"]) {
  compareRows(
    `lint cases of the test file, node_modules=${withModules}`,
    runTests(oldTree, withModules),
    runTests(newTree, withModules),
  );
}

const automation = (biome) =>
  JSON.stringify({ checks: { staticAnalysis: { mode: "enforcing", tools: { biome } } } });
const FILES = {
  "quotes.js": "export const quoted = 'single'\n",
  "spacing.ts": "export   function id(value:number):number{return value}\n",
  "imports.js": "import { z } from 'z';\nimport { a } from 'a';\n\nexport const both = [a, z];\n",
  "tabs.json": '{\n\t"version": 1\n}\n',
  "comment.jsonc": '{\n  // why\n      "version": 1, }\n',
  "page.css": "a {\n    colr: red;\n}\n",
  "page.html": "<main><img src='a.png'></main>\n",
  "View.tsx": "export const View = () => <img src='a.png' />\n",
  "debug.js": "console.log('debug');\ndebugger;\nif (a == 1) { var b = 2 }\n",
  "broken.js": "export const = ;\n",
  "broken.json": '{ "a": \n',
  "any.ts": "export function id(value: any): unknown {\n  return value;\n}\n",
  "params.js": "export const f = (a, b, c, d, e, g) => a + b + c + d + e + g;\n",
  "name with space.js": "console.log('x')\n",
  "[id].ts": "debugger\n",
};
const SETTINGS = {
  "no settings": { "readme.txt": "x\n" },
  auto: { "automation.json": automation({ mode: "auto" }) },
  enforcing: { "automation.json": automation({ mode: "enforcing" }) },
  advisory: { "automation.json": automation({ mode: "advisory" }) },
  "switched off": { "automation.json": automation({ enabled: false }) },
  "shared check off, own file": {
    "automation.json": '{ "checks": { "runChecks": { "biome": false } } }',
    "biome.json": "{}\n",
  },
  "shared check off": { "automation.json": '{ "checks": { "runChecks": { "biome": false } } }' },
  "own file only": { "biome.json": '{ "formatter": { "indentStyle": "space" } }\n' },
  "own rules": {
    "automation.json": automation({ mode: "auto" }),
    "biome.json":
      '{ "files": { "includes": ["**", "!debug.js"] }, "linter": { "rules": { "suspicious": { "noDebugger": "off" } } } }\n',
  },
  "formatter off": {
    "automation.json": automation({ mode: "auto" }),
    "biome.jsonc": '{ "formatter": { "enabled": false } }\n',
  },
  allowlist: {
    "automation.json": automation({ mode: "auto" }),
    "biome.json": '{ "files": { "includes": ["src/**"] } }\n',
  },
  "rejected configuration": {
    "automation.json": automation({ mode: "enforcing" }),
    "biome.json": '{ "nope": 1 }\n',
  },
  "broken automation.json": { "automation.json": '{ "checks": \n' },
};

function useRepository(tree, settings) {
  const rootDir = fs.mkdtempSync(path.join(work, "repo-"));
  const git = (...args) => execFileSync("git", args, { cwd: rootDir, env, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  fs.mkdirSync(path.join(rootDir, ".git/info/lefthook-remotes"), { recursive: true });
  fs.symlinkSync(tree, path.join(rootDir, ".git/info/lefthook-remotes/standards-main"), "junction");
  fs.appendFileSync(path.join(rootDir, ".git/info/exclude"), "node_modules\n");
  fs.mkdirSync(path.join(rootDir, "node_modules"));
  for (const name of [".bin", "@biomejs"])
    fs.symlinkSync(path.join(modules, name), path.join(rootDir, "node_modules", name), "junction");
  for (const [name, text] of Object.entries(settings))
    fs.writeFileSync(path.join(rootDir, name), text);
  git("add", "-A");
  git("commit", "-q", "-m", "settings");
  return { rootDir, git };
}
const runHook = (rootDir, hook, files) =>
  spawnSync(
    "sh",
    [
      `.git/info/lefthook-remotes/standards-main/.lefthook/pre-commit/standards-${hook}-js.sh`,
      ...files,
    ],
    { cwd: rootDir, encoding: "utf8", env },
  );

const NAMES = Object.keys(FILES);
const CHANGES = [
  ...NAMES.map((name) => [name]),
  NAMES.filter((name) => !name.startsWith("broken")),
];

function runCorpus(tree) {
  const rows = [];
  for (const [label, settings] of Object.entries(SETTINGS)) {
    const { rootDir, git } = useRepository(tree, settings);
    for (const hook of ["lint", "format"]) {
      for (const files of CHANGES) {
        for (const [name, text] of Object.entries(FILES))
          fs.writeFileSync(path.join(rootDir, name), text);
        git("add", "-A");
        const { status, stdout, stderr } = runHook(rootDir, hook, files);
        const after = files.map((name) => fs.readFileSync(path.join(rootDir, name), "utf8"));
        const left = fs
          .readdirSync(path.join(rootDir, ".git"))
          .filter((name) => /biome/u.test(name));
        rows.push({
          label,
          hook,
          files,
          status,
          stdout: normalize(stdout, rootDir),
          stderr: normalize(stderr, rootDir),
          after,
          left,
        });
      }
    }
  }
  return rows;
}
compareRows(
  "both hooks on planted mistakes in 15 files and 13 settings",
  runCorpus(oldTree),
  runCorpus(newTree),
);

const median = (values) => values.toSorted((x, y) => x - y)[Math.floor(values.length / 2)];
const repos = [oldTree, newTree].map((tree) => useRepository(tree, SETTINGS.auto).rootDir);
for (const rootDir of repos)
  fs.writeFileSync(path.join(rootDir, "zz.mjs"), "export const answer = 42;\n");
for (const hook of ["lint", "format"]) {
  const times = [[], []];
  for (let round = 0; round < 16; round += 1) {
    for (const side of round % 2 ? [1, 0] : [0, 1]) {
      const start = process.hrtime.bigint();
      runHook(repos[side], hook, ["zz.mjs"]);
      if (round > 0) times[side].push(Number(process.hrtime.bigint() - start) / 1e6);
    }
  }
  const faster = times[0].filter((time, i) => times[1][i] < time).length;
  out(
    `time ${hook}-js, 15 pairs: old ${median(times[0]).toFixed(0)} ms, new ${median(times[1]).toFixed(0)} ms, new faster in ${faster}`,
  );
}
fs.rmSync(work, { recursive: true, force: true });
out(failures === 0 ? "RESULT equal" : `RESULT ${failures} different`);
process.exitCode = failures === 0 ? 0 : 1;
