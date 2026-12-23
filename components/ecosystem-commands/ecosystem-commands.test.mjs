import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../distribution/package.json", import.meta.url));
const Ajv2020 = require("ajv/dist/2020").default;
const { parse } = require("yaml");

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SOURCES = "components/ecosystem-commands";
const RECORDS = "docs/conventions/ecosystems";
const CONTRACT = "docs/contracts/ecosystem-commands";
const SUBSET_READER = "plugins/code-metrics/scripts/yaml_subset.py";
const ORG_SUFFIX = ".org.yaml";
const COMMAND_KEYS = ["build-cmd", "test-cmd", "check-cmd", "fix-cmd", "code-fix-cmd"];
const SHELL_WORDS = new Set("[ done echo fi for git mktemp printf rm set test".split(" "));

const CHECKOUT = /\$\{(?:STANDARDS|CI_WORKFLOWS)_DIR:-\$\([^)]*\)\/github\.com\/[\w/-]+\}/gu;
const REPOSITORY_PATH =
  /(?:\$(?<variable>std|ciw)\/|melodic-software\/(?<repository>standards|ci-workflows)(?:\}\/| (?=[\w-]*[./]\w)))(?<file>\.?\w[\w./-]*)/gu;
const OWN_PATH = /(?<![\w./}-])(?:components|harness|distribution|\.github)\/[\w./-]+(?![\w*<])/gu;
const VERSION = /\d+\.\d+\.\d+/u;

const readRoot = (file) => readFileSync(path.join(ROOT, file), "utf8");
const listYaml = (folder) =>
  readdirSync(path.join(ROOT, folder)).filter((name) => name.endsWith(".yaml"));

function findCheckout(repository, variable, needed) {
  const configured = process.env[variable];
  const ghqRoot = () => {
    try {
      return execFileSync("git", ["config", "--path", "--get", "ghq.root"], {
        encoding: "utf8",
      }).trim();
    } catch {
      return path.join(os.homedir(), "ghq");
    }
  };
  const folder = configured || path.join(ghqRoot(), "github.com/melodic-software", repository);
  assert.ok(
    existsSync(path.join(folder, needed)),
    `${folder} has no ${needed}, so the records cannot be compared with their owners. Fix: update that checkout to main, or set ${variable} to a checkout of melodic-software/${repository} at main. Not a fix: skipping this test.`,
  );
  return folder;
}

const roots = {
  standards: ROOT,
  "ci-workflows": findCheckout("ci-workflows", "CI_WORKFLOWS_DIR", ".github/actions/ruff"),
};
const plugins = findCheckout(
  "claude-code-plugins",
  "CLAUDE_CODE_PLUGINS_DIR",
  `${CONTRACT}/ecosystem-override.schema.json`,
);

const subsetReader = path.join(plugins, SUBSET_READER);
const scratch = mkdtempSync(path.join(os.tmpdir(), "ecosystem-commands-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const ajv = new Ajv2020({ allErrors: true, strictTypes: false });
const readSchema = (name) =>
  JSON.parse(readFileSync(path.join(plugins, CONTRACT, `${name}.schema.json`), "utf8"));
const validateOrg = ajv.compile(readSchema("ecosystem"));
const { $id: orgSchemaId } = readSchema("ecosystem");
const validateTeam = ajv.compile({
  ...readSchema("ecosystem-override"),
  $id: new URL("ecosystem-override.schema.json", orgSchemaId).href,
});

function findSchemaProblems(record, validate) {
  return validate(record)
    ? []
    : validate.errors.map(
        ({ instancePath, message }) =>
          `${instancePath || "the record"} ${message}. Fix: use a key and value that ${CONTRACT}/ecosystem.schema.json in melodic-software/claude-code-plugins allows. Not a fix: dropping the check that the key held.`,
      );
}

function findSubsetProblems(text) {
  const file = path.join(scratch, "record.yaml");
  writeFileSync(file, text);
  const { error, status, stderr } = spawnSync("python3", ["-I", subsetReader, file], {
    encoding: "utf8",
  });
  if (error) throw error;
  return status === 0
    ? []
    : [
        `code-metrics cannot read it and ignores the file (${stderr.trim()}). Fix: write each value as one quoted string on its own line. Not a fix: moving globs to another file.`,
      ];
}

const REPOSITORY_OF = { std: "standards", ciw: "ci-workflows" };

const findRepositoryPaths = (text) =>
  [...text.matchAll(REPOSITORY_PATH)].map(({ groups }) => ({
    repository: groups.repository ?? REPOSITORY_OF[groups.variable],
    file: groups.file.replace(/\.$/u, ""),
  }));

const findOwnPaths = (text) =>
  [...text.matchAll(OWN_PATH)].map(([file]) => ({
    repository: "standards",
    file: file.replace(/\.$/u, ""),
  }));

const findDeadPaths = (paths) =>
  paths
    .filter(({ repository, file }) => !existsSync(path.join(roots[repository], file)))
    .map(
      ({ repository, file }) =>
        `melodic-software/${repository} has no ${file}. Fix: name the path as it is on main now. For a configuration file, the tool's action in ci-workflows shows it. Not a fix: leaving the tool out of the record.`,
    );

const simplify = (command) =>
  command
    .replace(CHECKOUT, "checkout")
    .replace(/\$\{\w+:-(?<fallback>[\w-]+)\}/gu, "$<fallback>")
    .replace(/'[^']*'/gu, "''");

function findTool(statement) {
  const words = statement
    .trim()
    .replace(/^(?:(?:if|then|else|do)\s+)+/u, "")
    .replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|\S*)\s+)+/u, "")
    .replace(/^xargs -0\s+/u, "");
  const [first] = words.split(/\s/u);
  return path.posix.basename(first.replaceAll('"', ""));
}

const isAssignment = (statement) => /^\s*[A-Za-z_]\w*=(?:"[^"]*"?|\S*)\s*$/u.test(statement);

function listTools(record) {
  const commands = [
    ...COMMAND_KEYS.map((key) => record[key]),
    ...(record.gates ?? []).map(({ cmd }) => cmd),
  ];
  const tools = commands
    .filter((command) => typeof command === "string")
    .flatMap((command) => simplify(command).split(/\n|&&|\|\||[|;]|\$\(/u))
    .filter((statement) => !isAssignment(statement))
    .map(findTool)
    .filter((word) => word && !SHELL_WORDS.has(word));
  return new Set(tools);
}

function findOwnerProblems(record) {
  const lines = (record["install-hint"] ?? "").split("\n").filter(Boolean);
  const hints = new Map(lines.map((line) => [line.split(":", 1)[0], line]));
  const isUsedBy =
    (tool) =>
    ({ repository, file }) => {
      const owner = path.join(roots[repository], file);
      return existsSync(owner) && readFileSync(owner, "utf8").includes(tool);
    };
  const withoutHint = [...listTools(record)]
    .filter((tool) => !hints.has(tool))
    .map(
      (tool) =>
        `a command runs ${tool}, but no install-hint line starts with "${tool}:". Fix: add the line, and name in it the file that pins or runs ${tool} for shared CI, as "melodic-software/ci-workflows <path>". Not a fix: a version number in the line.`,
    );
  const withoutOwner = [...hints]
    .filter(([tool, line]) => !findRepositoryPaths(line).some(isUsedBy(tool)))
    .map(
      ([tool]) =>
        `no file that the install-hint line of ${tool} names holds the word ${tool}. Fix: name the file that pins or runs ${tool} for shared CI. If shared CI no longer runs ${tool}, delete the line and the command. Not a fix: a file that only happens to hold the word.`,
    );
  return [...withoutHint, ...withoutOwner];
}

function findVersionProblems(record, text) {
  const version = VERSION.exec(text)?.[0];
  return [version && `holds the version ${version}`, record["tool-pin"] && "sets tool-pin"]
    .filter(Boolean)
    .map(
      (problem) =>
        `${problem}. Fix: delete it and name the file that pins the version in install-hint. Not a fix: updating the number.`,
    );
}

const locate = (file, problems) => problems.map((problem) => `${file}: ${problem}`);

function findOrgProblems(file, text) {
  const record = parse(text);
  return locate(file, [
    ...findSubsetProblems(text),
    ...findSchemaProblems(record, validateOrg),
    ...findDeadPaths(findRepositoryPaths(text)),
    ...findOwnerProblems(record),
    ...findVersionProblems(record, text),
  ]);
}

function findTeamProblems(file, text) {
  const record = parse(text);
  return locate(file, [
    ...findSubsetProblems(text),
    ...findSchemaProblems(record, validateTeam),
    ...findDeadPaths([...findRepositoryPaths(text), ...findOwnPaths(text)]),
    ...findVersionProblems(record, text),
  ]);
}

const sources = listYaml(SOURCES);

test("every org record follows its owners", () => {
  assert.notEqual(sources.length, 0);
  const problems = sources.flatMap((name) =>
    findOrgProblems(`${SOURCES}/${name}`, readRoot(`${SOURCES}/${name}`)),
  );
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("this repository's own records name only what exists", () => {
  const problems = listYaml(RECORDS)
    .filter((name) => !name.endsWith(ORG_SUFFIX))
    .flatMap((name) => findTeamProblems(`${RECORDS}/${name}`, readRoot(`${RECORDS}/${name}`)));
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("this repository holds a copy of every org record", () => {
  const copies = listYaml(RECORDS).filter((name) => name.endsWith(ORG_SUFFIX));
  assert.deepEqual(
    copies,
    sources,
    `${RECORDS} and ${SOURCES} hold different ${ORG_SUFFIX} files. Fix: copy a missing file from ${SOURCES}, and delete a copy that has no file there. Not a fix: a new file in ${RECORDS} only.`,
  );
  for (const name of sources) {
    assert.equal(
      readRoot(`${RECORDS}/${name}`),
      readRoot(`${SOURCES}/${name}`),
      `${RECORDS}/${name} differs from its source. Fix: make the change in ${SOURCES}/${name}, then copy that file over this one. Not a fix: an edit in ${RECORDS} only.`,
    );
  }
});

const FAULTS = [
  {
    name: "a dead path in this repository",
    record: "yaml",
    change: ["$std/.yamllint.yaml", "$std/.yamllint.yml"],
    problem: /melodic-software\/standards has no \.yamllint\.yml\. Fix: /u,
  },
  {
    name: "a dead path in ci-workflows",
    record: "yaml",
    change: ["$ciw/.github/actions/resolve-zizmor-config/", "$ciw/.github/actions/zizmor-config/"],
    problem: /melodic-software\/ci-workflows has no \.github\/actions\/zizmor-config\//u,
  },
  {
    name: "a dead path in a prerequisite",
    record: "markdown",
    change: ["/standards}/.markdownlint-cli2.jsonc", "/standards}/.markdownlint.jsonc"],
    problem: /melodic-software\/standards has no \.markdownlint\.jsonc/u,
  },
  {
    name: "a dead owner",
    record: "bash",
    change: [".github/actions/shfmt/action.yml", ".github/actions/shfmt/pins.yml"],
    problem: /melodic-software\/ci-workflows has no \.github\/actions\/shfmt\/pins\.yml/u,
  },
  {
    name: "a tool with no owner",
    record: "python",
    change: ["vulture --min-confidence", "deadcode --min-confidence"],
    problem: /a command runs deadcode, but no install-hint line starts with "deadcode:"/u,
  },
  {
    name: "an owner that does not use the tool",
    record: "bash",
    change: [".github/actions/shfmt/action.yml", ".github/actions/typos/action.yml"],
    problem: /no file that the install-hint line of shfmt names holds the word shfmt/u,
  },
  {
    name: "a copied version",
    record: "bash",
    change: ["brew install shfmt", "brew install shfmt@3.0.0"],
    problem: /holds the version 3\.0\.0\. Fix: /u,
  },
  {
    name: "a value that code-metrics cannot read",
    record: "bash",
    change: ["test-cmd: null", "test-cmd: |\n  bats tests"],
    problem: /code-metrics cannot read it and ignores the file \(.*block scalars.*\)\. Fix: /u,
  },
  {
    name: "a record outside the schema",
    record: "bash",
    change: ["test-cmd: null", "test-cmd: 1"],
    problem: /\/test-cmd must be string,null\. Fix: /u,
  },
];

for (const { name, record, change, problem } of FAULTS) {
  test(`rejects ${name}`, () => {
    const text = readRoot(`${SOURCES}/${record}${ORG_SUFFIX}`);
    const [original, planted] = change;
    assert.ok(text.includes(original), `${record}${ORG_SUFFIX} no longer holds ${original}`);
    const problems = findOrgProblems(record, text.replaceAll(original, planted));
    assert.match(problems.join("\n"), problem);
  });
}

test("rejects a dead path in this repository's own record", () => {
  const problems = findTeamProblems("go", 'test-cmd: "bash components/go-analysis/gone.test.sh"\n');
  assert.match(problems.join("\n"), /standards has no components\/go-analysis\/gone\.test\.sh/u);
});
