import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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
const MANIFEST = "distribution/sync-manifest.yml";
const ORG_SUFFIX = ".org.yaml";
const COMMAND_KEYS = ["build-cmd", "test-cmd", "check-cmd", "fix-cmd", "code-fix-cmd"];
const SHELL_WORDS = new Set(
  "[ bash dirname done echo fi for git mktemp printf rm sed set sort test".split(" "),
);

const CHECKOUT = /\$\{(?:STANDARDS|CI_WORKFLOWS)_DIR:-\$\([^)]*\)\/github\.com\/[\w/-]+\}/gu;
const REPOSITORY_PATH =
  /(?:\$(?<variable>std|ciw)\/|melodic-software\/(?<repository>standards|ci-workflows)(?:\}\/| (?=[\w-]*[./]\w)))(?<file>\.?\w[\w./-]*)/gu;
const OWN_PATH = /(?<![\w./}-])(?:components|harness|distribution|\.github)\/[\w./-]+(?![\w*<])/gu;
const CONFIG_FILE =
  /(?<=\s)--?(?:config(?:-file|-path)?|rcfile|base|overlay)[= ](?<file>\.?\w[\w./-]*)/gu;
const CHECKOUT_WITHOUT_PATH = /\$(?<variable>std|ciw)\b(?!\/\.?\w)/gu;
const ENABLED_LINE = /^enabled: true$/mu;
const EXCLUSION = /\s--?exclude(?:-path)?\b/u;
const VERSION = /\d+(?:\.\d+)+/u;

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
const ORG_SCHEMA = { schema: "ecosystem", validate: ajv.compile(readSchema("ecosystem")) };
const { $id: orgSchemaId } = readSchema("ecosystem");
const TEAM_SCHEMA = {
  schema: "ecosystem-override",
  validate: ajv.compile({
    ...readSchema("ecosystem-override"),
    $id: new URL("ecosystem-override.schema.json", orgSchemaId).href,
  }),
};

function findSchemaProblems(record, { validate, schema }) {
  return validate(record)
    ? []
    : validate.errors.map(
        ({ instancePath, message }) =>
          `${instancePath || "the record"} ${message}. Fix: use a key and value that ${CONTRACT}/${schema}.schema.json in melodic-software/claude-code-plugins allows. Not a fix: dropping the check that the key held.`,
      );
}

function findSubsetProblems(text) {
  const file = path.join(scratch, "record.yaml");
  writeFileSync(file, text);
  const { error, status, stderr } = spawnSync("python3", ["-I", subsetReader, file], {
    encoding: "utf8",
  });
  if (error) {
    throw error;
  }
  return status === 0
    ? []
    : [
        `code-metrics cannot read it and ignores the file (${stderr.trim()}). Fix: write each value as one quoted string on its own line. Not a fix: moving globs to another file.`,
      ];
}

const REPOSITORY_OF = { std: "standards", ciw: "ci-workflows" };

const normalizeCheckouts = (text) =>
  text.replace(/\$\{(std|ciw)\}/gu, "$$$1").replace(/\\?"(?=\/)/gu, "");

const findRepositoryPaths = (text) =>
  [...normalizeCheckouts(text).matchAll(REPOSITORY_PATH)].map(({ groups }) => ({
    repository: groups.repository ?? REPOSITORY_OF[groups.variable],
    file: groups.file.replace(/\.$/u, ""),
  }));

const findOwnPaths = (text) =>
  [...text.matchAll(OWN_PATH)].map(([file]) => ({
    repository: "standards",
    file: file.replace(/\.$/u, ""),
  }));

const findConfigFiles = (text) =>
  [...text.matchAll(CONFIG_FILE)].map(({ groups }) => ({
    repository: "standards",
    file: groups.file,
  }));

const findUnreadPaths = (text) =>
  [...normalizeCheckouts(text).matchAll(CHECKOUT_WITHOUT_PATH)].map(
    ({ groups }) =>
      `$${groups.variable} has no path directly after it, so this test cannot tell which file the command reads. Fix: write the file as "$${groups.variable}/<path>". Not a fix: another variable for the same checkout.`,
  );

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

function findOwnerProblems(record, findPaths = findRepositoryPaths) {
  const lines = (record["install-hint"] ?? "").split("\n").filter(Boolean);
  const hints = new Map(lines.map((line) => [line.split(":", 1)[0], line]));
  const isUsedBy =
    (tool) =>
    ({ repository, file }) => {
      const owner = path.join(roots[repository], file);
      const isFile = statSync(owner, { throwIfNoEntry: false })?.isFile() ?? false;
      return isFile && readFileSync(owner, "utf8").includes(tool);
    };
  const withoutHint = [...listTools(record)]
    .filter((tool) => !hints.has(tool))
    .map(
      (tool) =>
        `a command runs ${tool}, but no install-hint line starts with "${tool}:". Fix: add the line, and name in it the file that pins or runs ${tool} for shared CI, as "melodic-software/ci-workflows <path>". Not a fix: a version number in the line.`,
    );
  const withoutOwner = [...hints]
    .filter(([tool, line]) => !findPaths(line).some(isUsedBy(tool)))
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

const findExclusionProblems = (text) =>
  EXCLUSION.test(text)
    ? [
        "a command excludes files, so it can pass on a file that shared CI reads. Fix: delete the option; the caller chooses <files>. Not a fix: a narrower pattern.",
      ]
    : [];

const findEnabledProblems = (text) =>
  ENABLED_LINE.test(text)
    ? []
    : [
        `does not hold "enabled: true". A repository that gets the file can require the key: tests/workspace-contract.test.mjs in melodic-software/songwriting does. Fix: add the line "enabled: true". Not a fix: taking that repository out of ${MANIFEST}.`,
      ];

const locate = (file, problems) => problems.map((problem) => `${file}: ${problem}`);

function findOrgProblems(file, text) {
  const record = parse(text);
  return locate(file, [
    ...findSubsetProblems(text),
    ...findSchemaProblems(record, ORG_SCHEMA),
    ...findEnabledProblems(text),
    ...findDeadPaths(findRepositoryPaths(text)),
    ...findUnreadPaths(text),
    ...findExclusionProblems(text),
    ...findOwnerProblems(record),
    ...findVersionProblems(record, text),
  ]);
}

const findTeamPaths = (text) => [...findRepositoryPaths(text), ...findOwnPaths(text)];

function readSharedRecord(ecosystem) {
  const source = `${SOURCES}/${ecosystem}${ORG_SUFFIX}`;
  return existsSync(path.join(ROOT, source)) ? parse(readRoot(source)) : {};
}

function findTeamProblems(file, text) {
  const record = parse(text);
  const resolved = { ...readSharedRecord(path.posix.basename(file, ".yaml")), ...record };
  return locate(file, [
    ...findSubsetProblems(text),
    ...findSchemaProblems(record, TEAM_SCHEMA),
    ...findDeadPaths([...findTeamPaths(text), ...findConfigFiles(text)]),
    ...findUnreadPaths(text),
    ...findOwnerProblems(resolved, findTeamPaths),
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
    name: "a dead path after a quoted variable",
    record: "yaml",
    change: ['$std/.yamllint.yaml"', '$std"/.yamllint.yml'],
    problem: /melodic-software\/standards has no \.yamllint\.yml\. Fix: /u,
  },
  {
    name: "a dead path after a variable in braces",
    record: "yaml",
    change: ["$std/.yamllint.yaml", `\${std}/.yamllint.yml`],
    problem: /melodic-software\/standards has no \.yamllint\.yml\. Fix: /u,
  },
  {
    name: "a checkout variable with no path that the test can read",
    record: "yaml",
    change: ["$std/.yamllint.yaml", "$std/$rules"],
    problem: /\$std has no path directly after it.*Fix: /u,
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
    name: "an owner that is a folder",
    record: "bash",
    change: [".github/actions/shfmt/action.yml", ".github/actions/shfmt"],
    problem: /no file that the install-hint line of shfmt names holds the word shfmt/u,
  },
  {
    name: "an exclusion",
    record: "python",
    change: ["--min-confidence 80", "--min-confidence 80 --exclude .git,vendor"],
    problem: /a command excludes files, so it can pass on a file that shared CI reads\. Fix: /u,
  },
  {
    name: "a record that leaves out enabled",
    record: "bash",
    change: ["enabled: true\n", ""],
    problem: /does not hold "enabled: true".*Fix: /u,
  },
  {
    name: "a copied version of two numbers",
    record: "python",
    change: ["vulture==<PINNED_VULTURE_VERSION in ", "vulture==2.16 (from "],
    problem: /holds the version 2\.16\. Fix: /u,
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

function plant(file, [original, planted]) {
  const text = readRoot(file);
  assert.ok(
    text.includes(original),
    `${file} no longer holds ${original}, so this planted fault changes nothing. Fix: plant the same fault in the current text. Not a fix: deleting the planted fault.`,
  );
  return text.replaceAll(original, () => planted);
}

for (const { name, record, change, problem } of FAULTS) {
  test(`rejects ${name}`, () => {
    const file = `${SOURCES}/${record}${ORG_SUFFIX}`;
    const problems = findOrgProblems(file, plant(file, change));
    assert.match(problems.join("\n"), problem);
  });
}

const OWN_FAULTS = [
  {
    name: "a value outside the schema",
    record: "go",
    change: ["check-cmd: null", "check-cmd: 1"],
    problem: /\/check-cmd must be .*ecosystem-commands\/ecosystem-override\.schema\.json/u,
  },
  {
    name: "a dead path",
    record: "go",
    change: ["go-analysis.test.sh", "gone.test.sh"],
    problem: /standards has no components\/go-analysis\/gone\.test\.sh/u,
  },
  {
    name: "a dead configuration file in the root folder",
    record: "yaml",
    change: ["--config-file .yamllint.yaml", "--config-file .yamllint.gone.yaml"],
    problem: /standards has no \.yamllint\.gone\.yaml/u,
  },
  {
    name: "a dead configuration file after an equals sign",
    record: "typescript",
    change: ["--config-path=biome.jsonc", "--config-path=gone.jsonc"],
    problem: /standards has no gone\.jsonc/u,
  },
  {
    name: "a dead configuration file after a single dash",
    record: "cross-cutting",
    change: ["-config .editorconfig-checker.json", "-config .editorconfig-gone.json"],
    problem: /standards has no \.editorconfig-gone\.json/u,
  },
  {
    name: "a tool with no owner",
    record: "cross-cutting",
    change: ["typos --config", "tyypos --config"],
    problem: /a command runs tyypos, but no install-hint line starts with "tyypos:"/u,
  },
];

for (const { name, record, change, problem } of OWN_FAULTS) {
  test(`rejects ${name} in this repository's own record`, () => {
    const file = `${RECORDS}/${record}.yaml`;
    const problems = findTeamProblems(file, plant(file, change));
    assert.match(problems.join("\n"), problem);
  });
}
