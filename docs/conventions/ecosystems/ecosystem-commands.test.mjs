import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const ROOT = path.dirname(findPackageJSON(import.meta.url));
const require = createRequire(path.join(ROOT, "distribution/package.json"));
const Ajv2020 = require("ajv/dist/2020").default;
const { isMap, parseDocument } = require("yaml");

const RECORDS = "docs/conventions/ecosystems";
const CONTRACT = "schemas/ecosystem-commands";
const SUBSET_READER = "plugins/code-metrics/scripts/yaml_subset.py";
const GATE_CHECK = "plugins/toolchain/scripts/check-record-gates.mjs";
const ORG_SUFFIX = ".org.yaml";
const PERSONAL_SUFFIX = ".local.yaml";
const RECORD_NAME = /^(?<ecosystem>[a-z\d-]+)(?<org>\.org)?\.yaml$/u;
const OTHER_FILES = new Set(["README.md", path.basename(import.meta.filename)]);
const SHELL_WORDS = new Set(
  "[ bash cd cp dirname done echo fi for git mkdir mktemp printf pwd rm sed set sh sort tar test".split(
    " ",
  ),
);

const CHECKOUT = /\$\{(?:STANDARDS|CI_WORKFLOWS)_DIR:-\$\([^)]*\)\/github\.com\/[\w/-]+\}/gu;
const REPOSITORY_PATH =
  /(?:\$(?<variable>std|ciw)\/|refs\/remotes\/origin\/HEAD:|melodic-software\/(?<repository>standards|ci-workflows)(?:\}\/| (?=[\w-]*[./]\w)))(?<file>\.?\w[\w./-]*)/gu;
const OWN_PATH = /(?<![\w./}-])(?:components|harness|distribution|\.github)\/[\w./-]+(?![\w*<])/gu;
const CONFIG_FILE =
  /(?<=\s)--?(?:config(?:-file|-path)?|rcfile|base|overlay)[= ](?<file>\.?\w[\w./-]*)/gu;
const CHECKOUT_WITHOUT_PATH = /\$(?<variable>std|ciw)\b(?!\/\.?\w)/gu;
const ENABLED_LINE = /^enabled: true$/mu;
const EXCLUSION = /\s--?(?:extend-)?exclude(?:-path)?\b/u;
const ACTION_FOLDER = /\.github\/actions\/(?<action>[\w-]+)\//gu;
const COMPONENT_SCRIPT = /\/components\/[\w-]+\/(?<script>[\w-]+)\.(?:sh|mjs)\b/gu;
const VERSION = /\d+(?:\.\d+)+/u;

const readRoot = (file) => readFileSync(path.join(ROOT, file), "utf8");
const holdsWord = (text, word) =>
  new RegExp(`(?<![\\w-])${RegExp.escape(word)}(?![\\w-])`, "u").test(text);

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
const plugins = findCheckout("claude-code-plugins", "CLAUDE_CODE_PLUGINS_DIR", GATE_CHECK);

const subsetReader = path.join(plugins, SUBSET_READER);
const scratch = mkdtempSync(path.join(os.tmpdir(), "ecosystem-commands-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const ajv = new Ajv2020({ allErrors: true, strictTypes: false });
const readSchema = (name) =>
  JSON.parse(readFileSync(path.join(plugins, CONTRACT, `${name}.schema.json`), "utf8"));
const orgSchema = readSchema("ecosystem");
const ORG_SCHEMA = { schema: "ecosystem", validate: ajv.compile(orgSchema) };
const COMMAND_KEYS = Object.keys(orgSchema.$defs.layer.properties).filter((key) =>
  key.endsWith("-cmd"),
);
const CHECKING_KEYS = COMMAND_KEYS.filter((key) => !key.endsWith("fix-cmd"));
const TEAM_SCHEMA = {
  schema: "ecosystem-override",
  validate: ajv.compile({
    ...readSchema("ecosystem-override"),
    $id: new URL("ecosystem-override.schema.json", orgSchema.$id).href,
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

function readRecord(text, schema) {
  const document = parseDocument(text);
  const [error] = document.errors;
  if (error || !isMap(document.contents)) {
    const reason = error?.message.split("\n", 1)[0].replace(/:$/u, "") ?? "it holds no keys";
    return {
      problems: [
        `is not a YAML mapping (${reason}). Fix: correct the YAML there, so that the file holds keys and values that ${CONTRACT}/${schema.schema}.schema.json in melodic-software/claude-code-plugins allows. Not a fix: deleting the file.`,
      ],
    };
  }
  const record = document.toJS();
  const problems = findSchemaProblems(record, schema);
  return problems.length > 0 ? { problems } : { record, problems };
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
  text
    .replace(/\$\{(std|ciw)\}/gu, "$$$1")
    .replace(
      /\bgit --git-dir="\$ciw\/\.git" (?<read>cat-file [\w-]+) "refs\/remotes\/origin\/HEAD:/gu,
      "git $<read> $$ciw/",
    )
    .replace(/\bgit --git-dir="\$(?:std|clone|ciw|ci_clone)\/\.git"/gu, "git")
    .replace(/\\?"(?=\/)/gu, "");

const findRepositoryPaths = (text) =>
  [...normalizeCheckouts(text).matchAll(REPOSITORY_PATH)].map(({ groups }) => ({
    repository: groups.repository ?? REPOSITORY_OF[groups.variable ?? "std"],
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
    .replace(/^xargs (?:-0\s+)?/u, "");
  const [first] = words.split(/\s/u);
  return path.posix.basename(first.replaceAll('"', ""));
}

const isAssignment = (statement) => /^\s*[A-Za-z_]\w*=(?:"[^"]*"?|\S*)\s*$/u.test(statement);

const listCommands = (record, keys) =>
  [...keys.map((key) => record[key]), ...(record.gates ?? []).map(({ cmd }) => cmd)].filter(
    (command) => typeof command === "string",
  );

function listTools(commands) {
  const tools = commands
    .flatMap((command) => simplify(command).split(/\n|&&|\|\||[|;]|\$\(/u))
    .filter((statement) => !isAssignment(statement))
    .map(findTool)
    .filter((word) => word && !SHELL_WORDS.has(word));
  return new Set(tools);
}

function readHints(record) {
  const lines = (record["install-hint"] ?? "").split("\n").filter(Boolean);
  return new Map(lines.map((line) => [line.split(":", 1)[0], line]));
}

function findDroppedTools(record) {
  const commands = listCommands(record, CHECKING_KEYS);
  const actions = commands.flatMap((command) =>
    [...command.matchAll(ACTION_FOLDER)].map(({ groups }) => groups.action),
  );
  const scripts = commands.flatMap((command) =>
    [...command.matchAll(COMPONENT_SCRIPT)].map(({ groups }) => groups.script),
  );
  const used = new Set(
    [...listTools(commands), ...actions, ...scripts].map((name) => name.toLowerCase()),
  );
  return [...readHints(record).keys()]
    .filter((tool) => !used.has(tool.toLowerCase()))
    .map(
      (tool) =>
        `install-hint has a line for ${tool}, but none of its check commands runs ${tool}. Fix: run ${tool} again in check-cmd, or in the build-cmd, test-cmd or gate that ran it. If shared CI no longer runs ${tool}, delete the line. Not a fix: running ${tool} only in fix-cmd or code-fix-cmd, or deleting the line while shared CI still runs ${tool}.`,
    );
}

const findMissingCheck = (record) =>
  record["check-cmd"]
    ? []
    : [
        "sets no check-cmd, so a local check passes on what shared CI rejects. Fix: set it to the commands that shared CI runs for this language. Not a fix: a command that checks nothing.",
      ];

function findOwnerProblems(record, findPaths = findRepositoryPaths) {
  const hints = readHints(record);
  const isUsedBy =
    (tool) =>
    ({ repository, file }) => {
      const owner = path.join(roots[repository], file);
      const isFile = statSync(owner, { throwIfNoEntry: false })?.isFile() ?? false;
      return isFile && holdsWord(readFileSync(owner, "utf8"), tool);
    };
  const withoutHint = [...listTools(listCommands(record, COMMAND_KEYS))]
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
        `does not hold "enabled: true", so "enabled: false" in a user-global file would turn the language off for that user. Fix: add the line "enabled: true". Not a fix: the key in <ecosystem>.yaml, which only one repository reads.`,
      ];

const SHARED_START = `rc=0; clone="\${STANDARDS_DIR:-$(git config --path --get ghq.root || printf '%s' "$HOME/ghq")/github.com/melodic-software/standards}"; std="$clone"; merged="$(mktemp -d)"; if git --git-dir="$clone/.git" rev-parse -q --verify "refs/remotes/origin/HEAD^{commit}" >/dev/null 2>&1; then git --git-dir="$clone/.git" archive --output="$merged/standards.tar" refs/remotes/origin/HEAD && tar -xf "$merged/standards.tar" -C "$merged" && std="$(cd "$merged" && pwd -P)" || rc=1; fi; `;
const OWN_START = 'rc=0; merged="$(mktemp -d)"; ';
const SHARED_END = ' rm -rf -- "$merged"; test "$rc" -eq 0';

const CI_WORKFLOWS_START = `ci_clone="\${CI_WORKFLOWS_DIR:-$(git config --path --get ghq.root || printf '%s' "$HOME/ghq")/github.com/melodic-software/ci-workflows}"; ciw="$ci_clone"; if git --git-dir="$ci_clone/.git" rev-parse -q --verify "refs/remotes/origin/HEAD^{commit}" >/dev/null 2>&1; then mkdir "$merged/ci-workflows" && git --git-dir="$ci_clone/.git" archive --output="$merged/ci-workflows.tar" refs/remotes/origin/HEAD && tar -xf "$merged/ci-workflows.tar" -C "$merged/ci-workflows" && ciw="$(cd "$merged/ci-workflows" && pwd -P)" || rc=1; fi; `;

const PACKAGES_IN_CLONE = '"$clone/components/$policy/node_modules"';
const CLONE = /\$\{?(?:clone|ci_clone|STANDARDS_DIR|CI_WORKFLOWS_DIR)\b/u;

function readsOnlyMergedFiles(command, start) {
  if (!command.startsWith(start) || !command.endsWith(SHARED_END)) return false;
  const body = command.slice(start.length, -SHARED_END.length);
  const ownBody = body.startsWith(CI_WORKFLOWS_START)
    ? body.slice(CI_WORKFLOWS_START.length)
    : body;
  return !CLONE.test(ownBody.replaceAll(PACKAGES_IN_CLONE, ""));
}

const findUnsharedReads = (record, start = SHARED_START) =>
  COMMAND_KEYS.filter((key) => /STANDARDS_DIR|CI_WORKFLOWS_DIR/u.test(record[key] ?? ""))
    .filter((key) => !readsOnlyMergedFiles(record[key], start))
    .map(
      (key) =>
        `${key} reads a clone in its own way, so it can use the files of an old branch. Fix: start and end it as ${start === OWN_START ? "OWN_START" : "SHARED_START"} and SHARED_END in ${path.basename(import.meta.filename)} say, with CI_WORKFLOWS_START second if it reads ci-workflows, and read each file from "$std/<path>" or "$ciw/<path>", never from "$clone" or "$ci_clone". Not a fix: changing those texts for one record.`,
    );

const locate = (file, problems) => problems.map((problem) => `${file}: ${problem}`);

function findOrgProblems(file, text) {
  const { record, problems } = readRecord(text, ORG_SCHEMA);
  if (!record) {
    return locate(file, problems);
  }
  return locate(file, [
    ...findSubsetProblems(text),
    ...findEnabledProblems(text),
    ...findDeadPaths(findRepositoryPaths(text)),
    ...findUnreadPaths(text),
    ...findUnsharedReads(record),
    ...findExclusionProblems(text),
    ...findMissingCheck(record),
    ...findDroppedTools(record),
    ...findOwnerProblems(record),
    ...findVersionProblems(record, text),
  ]);
}

const findTeamPaths = (text) => [...findRepositoryPaths(text), ...findOwnPaths(text)];

function findTeamProblems(file, text) {
  const { record, problems } = readRecord(text, TEAM_SCHEMA);
  if (!record) {
    return locate(file, problems);
  }
  const sharedFile = `${RECORDS}/${path.posix.basename(file, ".yaml")}${ORG_SUFFIX}`;
  const shared = readRecord(readRoot(sharedFile), ORG_SCHEMA);
  if (!shared.record) {
    return locate(sharedFile, shared.problems);
  }
  return locate(file, [
    ...findSubsetProblems(text),
    ...findDeadPaths([...findTeamPaths(text), ...findConfigFiles(text)]),
    ...findUnreadPaths(text),
    ...findUnsharedReads(record, OWN_START),
    ...findOwnerProblems({ ...shared.record, ...record }, findTeamPaths),
    ...findVersionProblems(record, text),
  ]);
}

function findFolderProblems(names) {
  const records = names
    .filter((name) => !OTHER_FILES.has(name))
    .map((name) => ({ name, groups: RECORD_NAME.exec(name)?.groups }));
  const unread = records
    .filter(({ groups }) => !groups)
    .map(
      ({ name }) =>
        `${RECORDS}/${name}: no reader opens a file of this name. Fix: name an organization record <ecosystem>.org.yaml and this repository's own record <ecosystem>.yaml, and move any other file out of this folder. Not a fix: adding the name to this test.`,
    );
  const withoutOrg = records
    .filter(({ groups }) => groups && !groups.org)
    .map(({ groups }) => `${groups.ecosystem}${ORG_SUFFIX}`)
    .filter((name) => !names.includes(name))
    .map(
      (name) =>
        `${RECORDS}/${name}: is missing, so this language has no shared commands in any repository. Fix: restore it from Git, or write it for a new language. Not a fix: deleting this repository's own record.`,
    );
  return [...unread, ...withoutOrg];
}

const folder = readdirSync(path.join(ROOT, RECORDS)).filter(
  (name) => !name.endsWith(PERSONAL_SUFFIX),
);
const orgRecords = folder.filter((name) => RECORD_NAME.exec(name)?.groups.org);
const ownRecords = folder.filter((name) => RECORD_NAME.test(name) && !orgRecords.includes(name));

test("the folder holds an org record for each language and nothing that no reader opens", () => {
  const problems = findFolderProblems(folder);
  assert.deepEqual(problems, [], problems.join("\n"));
});

for (const ecosystem of ["dotnet", "go"]) {
  test(`rejects a deleted org record of ${ecosystem}`, () => {
    const problems = findFolderProblems(folder.filter((name) => name !== `${ecosystem}.org.yaml`));
    assert.match(
      problems.join("\n"),
      new RegExp(`${ecosystem}\\.org\\.yaml: is missing.*Fix: `, "u"),
    );
  });
}

test("rejects a renamed org record", () => {
  const renamed = folder.map((name) => name.replace("powershell.org.yaml", "powershell.org.yml"));
  assert.match(
    findFolderProblems(renamed).join("\n"),
    /powershell\.org\.yml: no reader opens a file of this name\. Fix: /u,
  );
});

test("every org record follows its owners", () => {
  const problems = orgRecords.flatMap((name) =>
    findOrgProblems(`${RECORDS}/${name}`, readRoot(`${RECORDS}/${name}`)),
  );
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("this repository's own records name only what exists", () => {
  const problems = ownRecords
    .filter((name) => folder.includes(name.replace(".yaml", ORG_SUFFIX)))
    .flatMap((name) => findTeamProblems(`${RECORDS}/${name}`, readRoot(`${RECORDS}/${name}`)));
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("rejects an empty org record", () => {
  assert.match(
    findOrgProblems("go.org.yaml", "").join("\n"),
    /^go\.org\.yaml: is not a YAML mapping \(it holds no keys\)\. Fix: /u,
  );
});

function runGateCheck(root) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [path.join(plugins, GATE_CHECK), root],
    { encoding: "utf8" },
  );
  return { status, output: stdout + stderr };
}

test("no record holds a gate that no skill runs", () => {
  const { status, output } = runGateCheck(ROOT);
  assert.equal(status, 0, output);
});

test("rejects a gate in an org record that no skill runs", () => {
  const repository = mkdtempSync(path.join(scratch, "gates-"));
  const file = `${RECORDS}/yaml${ORG_SUFFIX}`;
  mkdirSync(path.join(repository, RECORDS), { recursive: true });
  writeFileSync(
    path.join(repository, file),
    `${readRoot(file)}gates:\n  - name: planted\n    cmd: "true"\n`,
  );
  const { status, output } = runGateCheck(repository);
  assert.equal(status, 1, output);
  assert.match(output, /yaml\.org\.yaml: gate planted never runs\..*Fix: .*Not a fix: /u);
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
    change: ["HEAD:.markdownlint-cli2.jsonc", "HEAD:.markdownlint.jsonc"],
    problem: /melodic-software\/standards has no \.markdownlint\.jsonc/u,
  },
  {
    name: "a command that reads the checked-out files",
    record: "python",
    change: [' && std="$(cd "$merged" && pwd -P)"', ""],
    problem: /fix-cmd reads a clone in its own way.*Fix: /u,
  },
  {
    name: "a command that reads one file from the clone",
    record: "cross-cutting",
    change: ['typos --config "$std/', 'typos --config "$clone/'],
    problem: /check-cmd reads a clone in its own way.*never from "\$clone"/u,
  },
  {
    name: "a command that reads the checked-out files of ci-workflows",
    record: "powershell",
    change: [' && ciw="$(cd "$merged/ci-workflows" && pwd -P)"', ""],
    problem: /check-cmd reads a clone in its own way.*Fix: /u,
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
    change: ["ty check --force-exclude", "deadcode check --force-exclude"],
    problem: /a command runs deadcode, but no install-hint line starts with "deadcode:"/u,
  },
  {
    name: "an owner that does not use the tool",
    record: "bash",
    change: [".github/actions/shfmt/action.yml", ".github/actions/typos/action.yml"],
    problem: /no file that the install-hint line of shfmt names holds the word shfmt/u,
  },
  {
    name: "an owner that holds the tool only inside other words",
    record: "python",
    change: [
      ".github/actions/check-static-analysis/tools/ty.mjs",
      ".github/actions/shfmt/action.yml",
    ],
    problem: /no file that the install-hint line of ty names holds the word ty\./u,
  },
  {
    name: "a lint-cmd tool with no owner",
    record: "bash",
    change: ["\nfix-cmd:", '\nlint-cmd: "nosuchtool -- <files>"\nfix-cmd:'],
    problem: /a command runs nosuchtool, but no install-hint line starts with "nosuchtool:"/u,
  },
  {
    name: "a check that no longer runs a tool",
    record: "cross-cutting",
    change: [" lychee --offline --no-progress ", " : "],
    problem: /has a line for lychee, but none of its check commands runs lychee\. Fix: /u,
  },
  {
    name: "a check that no longer runs the script of a tool",
    record: "powershell",
    change: [
      '/.github/actions/psscriptanalyzer/Invoke-Pssa.ps1" -Settings',
      '/gone.ps1" -Settings',
    ],
    problem: /has a line for PSScriptAnalyzer, but none of its check commands runs/u,
  },
  {
    name: "a check that no longer runs a policy script",
    record: "workflow-policies",
    change: ["/concurrency-policy.mjs", "/THREAT-MODEL.md"],
    problem: /has a line for concurrency-policy, but none of its check commands runs/u,
  },
  {
    name: "a check that no longer runs the shared script of a tool",
    record: "typescript",
    change: ["/biome.sh", "/biome.json"],
    problem: /has a line for biome, but none of its check commands runs biome\. Fix: /u,
  },
  {
    name: "a tool that only a fix still runs",
    record: "markdown",
    change: ["\ncheck-cmd: ", "\ncheck-cmd: null # "],
    problem: /has a line for markdownlint-cli2, but none of its check commands runs/u,
  },
  {
    name: "a record with no check-cmd",
    record: "dotnet",
    change: ["\ncheck-cmd: ", "\ncheck-cmd: null # "],
    problem: /sets no check-cmd.*Fix: /u,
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
    change: ["ty check --force-exclude", "ty check --force-exclude --exclude vendor"],
    problem: /a command excludes files, so it can pass on a file that shared CI reads\. Fix: /u,
  },
  {
    name: "an exclusion that extends the shared one",
    record: "python",
    change: ["--extend-select C901", "--extend-exclude vendor --extend-select C901"],
    problem: /a command excludes files, so it can pass on a file that shared CI reads\. Fix: /u,
  },
  {
    name: "a record with a syntax error",
    record: "go",
    change: ["globs: [", "globs: x: ["],
    problem: /go\.org\.yaml: is not a YAML mapping \(.*line 2.*\)\. Fix: /u,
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
    change: ["ty==<PINNED_TY_VERSION in ", "ty==2.16 (from "],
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
  assert.ok(
    existsSync(path.join(ROOT, file)),
    `${file} is missing, so its commands reach no reader. Fix: restore it from Git. Not a fix: deleting the planted faults that use it.`,
  );
  const text = readRoot(file);
  assert.ok(
    text.includes(original),
    `${file} no longer holds ${original}, so this planted fault changes nothing. Fix: plant the same fault in the current text. Not a fix: deleting the planted fault.`,
  );
  return text.replaceAll(original, () => planted);
}

for (const { name, record, change, problem } of FAULTS) {
  test(`rejects ${name}`, () => {
    const file = `${RECORDS}/${record}${ORG_SUFFIX}`;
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
  {
    name: "a script of whatever ci-workflows has checked out",
    record: "yaml",
    change: ['node "$ciw/', 'node "$ci_clone/'],
    problem: /check-cmd reads a clone in its own way.* Fix: start and end it as OWN_START /u,
  },
];

for (const { name, record, change, problem } of OWN_FAULTS) {
  test(`rejects ${name} in this repository's own record`, () => {
    const file = `${RECORDS}/${record}.yaml`;
    const problems = findTeamProblems(file, plant(file, change));
    assert.match(problems.join("\n"), problem);
  });
}

const STARTED_TOOLS = ["actionlint", "check-jsonschema", "node", "yamllint", "zizmor"];
const PRINT_COMMAND = '#!/bin/sh\necho "$(basename "$0") $*"\n';

function listStartedCommands(ecosystem, workflow = "") {
  const command = readOrgRecord(ecosystem)["check-cmd"];
  const stubbing = { stubs: STARTED_TOOLS, stub: PRINT_COMMAND, workflow };
  const { status, read, stderr } = runWithStandards(command, makeFolderWithoutRemote(), stubbing);
  assert.equal(status, 0, stderr);
  return read;
}

const ZIZMOR_PATHS = `options-json: '{"zizmor-paths":".github src"}'`;

for (const { name, workflow, paths } of [
  {
    name: "the paths that a workflow sets",
    workflow: `    ${ZIZMOR_PATHS}\n`,
    paths: ".github src",
  },
  {
    name: "the repository if the paths are in a comment",
    workflow: `  # ${ZIZMOR_PATHS}\n`,
    paths: ".",
  },
  { name: "the repository if no workflow sets paths", workflow: "", paths: "." },
]) {
  test(`the yaml record audits ${name}`, () => {
    const audit = listStartedCommands("yaml", workflow).find((line) => line.startsWith("zizmor "));
    assert.equal(audit.split(" -- ")[1], paths);
  });
}

test("the workflow-policies record blocks on a naming finding, as shared CI does", () => {
  const isEnforcing = (line) => /^node \S+\/naming-lint\.mjs .*--mode enforcing$/u.test(line);
  assert.ok(listStartedCommands("workflow-policies").some(isEnforcing));
});

const POLICY_FILES = [
  "components/runner-policy/runner-policy.mjs",
  "components/concurrency-policy/concurrency-policy.mjs",
  "components/github-actions-conventions/naming-lint.mjs",
];
const SHARED_FILES = {
  bash: [".shellcheckrc"],
  markdown: [".markdownlint-cli2.jsonc"],
  "cross-cutting": ["_typos.toml", ".gitleaks.toml", ".editorconfig-checker.json", "lychee.toml"],
  yaml: [".yamllint.yaml", ".github/actionlint.yaml", ".github/zizmor.yaml"],
  python: ["components/ruff/ruff.sh", "components/ty/ty.toml"],
  typescript: ["components/biome/biome.sh"],
  powershell: ["PSScriptAnalyzerSettings.psd1"],
  "workflow-policies": POLICY_FILES,
};
const CI_WORKFLOWS_FILES = {
  yaml: [".github/actions/resolve-zizmor-config/merge-config.mjs"],
  powershell: [".github/actions/psscriptanalyzer/Invoke-Pssa.ps1"],
};
const ACTIONLINT_BUILD = "fixture";
const STUBBED_TOOLS = [
  ...STARTED_TOOLS,
  "editorconfig-checker",
  "gitleaks",
  "lychee",
  "markdownlint-cli2",
  "pwsh",
  "shellcheck",
  "shfmt",
  "ty",
  "typos",
];
const STUBS_BESIDE_NODE = STUBBED_TOOLS.filter((tool) => tool !== "node");
const PRINT_FILES = `#!/bin/sh
for argument in "$@" "$XDG_CONFIG_HOME/ty/ty.toml"; do
  file="\${argument#--*=}"
  case "$file" in
    "$STANDARDS_DIR"/* | "$CI_WORKFLOWS_DIR"/* | "$TMPDIR"/*) [ ! -f "$file" ] || cat "$file" ;;
  esac
done
: vcs.revision=${ACTIONLINT_BUILD} vcs.modified=false
`;

function git(folder, ...args) {
  const identity = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com"];
  const settings = [...identity, "-c", "commit.gpgsign=false", "-c", "core.hooksPath="];
  execFileSync("git", ["-C", folder, ...settings, ...args], { stdio: "pipe" });
}

function writeFixture(folder, name, text) {
  mkdirSync(path.join(folder, path.dirname(name)), { recursive: true });
  writeFileSync(path.join(folder, name), text);
}

function writePolicyManifests(folder, dependency = "fixture") {
  for (const file of POLICY_FILES) {
    const manifest = JSON.stringify({ dependencies: { [dependency]: "1.0.0" } });
    writeFixture(folder, path.join(path.dirname(file), "package.json"), manifest);
  }
}

function writeSharedFiles(folder, text) {
  for (const name of Object.values(SHARED_FILES).flat()) {
    const line = `${name} ${text}`;
    writeFixture(folder, name, name.endsWith(".sh") ? `echo "${line}"\n` : `${line}\n`);
  }
  writePolicyManifests(folder);
}

function writeCiWorkflowsFiles(folder, text) {
  for (const name of Object.values(CI_WORKFLOWS_FILES).flat()) {
    writeFixture(folder, name, `${name} ${text}\n`);
  }
  const attestation = JSON.stringify({ sourceDigest: ACTIONLINT_BUILD });
  writeFixture(folder, ".github/actions/actionlint/attestation.json", attestation);
}

function installPolicyPackages(folder) {
  for (const file of POLICY_FILES) {
    const installed = path.join(folder, path.dirname(file), "node_modules/fixture");
    mkdirSync(installed, { recursive: true });
    writeFileSync(path.join(installed, "index.js"), 'module.exports = "installed";\n');
    writeFixture(installed, "package.json", '{"name":"fixture","version":"1.0.0"}');
  }
}

function makeFolderWithoutRemote(folder = mkdtempSync(path.join(scratch, "standards-"))) {
  writeSharedFiles(folder, "checked out");
  installPolicyPackages(folder);
  return folder;
}

function makeCiWorkflowsWithoutRemote() {
  const folder = mkdtempSync(path.join(scratch, "ci-workflows-"));
  writeCiWorkflowsFiles(folder, "checked out");
  return folder;
}

function makeFolderInAnotherClone() {
  const folder = path.join(makeCloneOnOldBranch(), "standards");
  mkdirSync(folder);
  return makeFolderWithoutRemote(folder);
}

function makeCloneOnOldBranch(writeFiles = writeSharedFiles) {
  const origin = mkdtempSync(path.join(scratch, "origin-"));
  const clone = path.join(mkdtempSync(path.join(scratch, "clone-")), "standards");
  git(origin, "init", "--quiet", "--initial-branch=main");
  git(origin, "commit", "--quiet", "--allow-empty", "--message=old");
  git(origin, "branch", "old");
  writeFiles(origin, "merged");
  git(origin, "add", "--all");
  git(origin, "commit", "--quiet", "--message=merged");
  git(origin, "clone", "--quiet", ".", clone);
  git(clone, "checkout", "--quiet", "old");
  installPolicyPackages(clone);
  return clone;
}

function runWithStandards(
  command,
  standardsDir,
  {
    ciWorkflowsDir = roots["ci-workflows"],
    stubs = STUBBED_TOOLS,
    stub = PRINT_FILES,
    workflow = "",
    temporary = mkdtempSync(path.join(scratch, "temporary-")),
  } = {},
) {
  const tools = mkdtempSync(path.join(scratch, "tools-"));
  const repository = mkdtempSync(path.join(scratch, "repository-"));
  writeFixture(repository, ".github/workflows/checks.yml", workflow);
  for (const tool of stubs) {
    writeFileSync(path.join(tools, tool), stub, { mode: 0o755 });
  }
  const { status, stdout, stderr } = spawnSync(
    "sh",
    ["-c", command.replaceAll("<files>", "file")],
    {
      cwd: repository,
      encoding: "utf8",
      env: {
        ...process.env,
        CI_WORKFLOWS_DIR: ciWorkflowsDir,
        EC_BIN: "",
        NODE_DISABLE_COMPILE_CACHE: "1",
        PATH: `${tools}${path.delimiter}${process.env.PATH}`,
        STANDARDS_DIR: standardsDir,
        TMPDIR: temporary,
        XDG_CONFIG_HOME: "",
      },
    },
  );
  return { status, read: stdout.trim().split("\n"), stderr, left: readdirSync(temporary) };
}

const readOrgRecord = (ecosystem) =>
  readRecord(readRoot(`${RECORDS}/${ecosystem}${ORG_SUFFIX}`), ORG_SCHEMA).record;

for (const [ecosystem, names] of Object.entries(SHARED_FILES)) {
  const record = readOrgRecord(ecosystem);
  const commands = COMMAND_KEYS.filter((key) => record[key]?.includes("STANDARDS_DIR"));
  const probes = Object.values(record.requires)
    .flatMap((needs) => needs.map(({ probe }) => probe))
    .filter((probe) => probe.includes("refs/remotes/origin/HEAD:"));

  test(`the ${ecosystem} record reads the merged files, else those of a folder without a remote`, () => {
    for (const [standardsDir, ciWorkflowsDir, text] of [
      [makeCloneOnOldBranch(), makeCloneOnOldBranch(writeCiWorkflowsFiles), "merged"],
      [makeFolderWithoutRemote(), makeCiWorkflowsWithoutRemote(), "checked out"],
      [makeFolderInAnotherClone(), makeCiWorkflowsWithoutRemote(), "checked out"],
    ]) {
      for (const key of commands) {
        const files = [
          ...(key === "check-cmd" ? names : names.slice(0, 1)),
          ...(CI_WORKFLOWS_FILES[ecosystem] ?? []),
        ];
        const { stderr, read, ...result } = runWithStandards(record[key], standardsDir, {
          ciWorkflowsDir,
        });
        assert.deepEqual(result, { status: 0, left: [] }, stderr);
        assert.deepEqual(new Set(read), new Set(files.map((name) => `${name} ${text}`)));
      }
      for (const probe of probes) {
        const probing = { ciWorkflowsDir, stubs: STUBS_BESIDE_NODE };
        const { status, left } = runWithStandards(probe, standardsDir, probing);
        assert.deepEqual({ status, left }, { status: 0, left: [] }, probe);
      }
    }
  });

  test(`the ${ecosystem} record asks for a checkout that holds none of its files`, () => {
    const empty = mkdtempSync(path.join(scratch, "empty-"));
    for (const probe of probes) {
      const { status } = runWithStandards(probe, empty, { ciWorkflowsDir: empty });
      assert.notEqual(status, 0, probe);
    }
  });
}

test("the workflow-policies record asks for a package that only the merged package.json names", () => {
  const clone = makeCloneOnOldBranch((folder) => writePolicyManifests(folder, "added"));
  const [{ probe }] = readOrgRecord("workflow-policies").requires["check-cmd"];
  assert.notEqual(runWithStandards(probe, clone, { stubs: STUBS_BESIDE_NODE }).status, 0);
});

test("the yaml record merges the zizmor rules in a temporary folder behind a link", () => {
  const useMerged = (root, file) =>
    makeCloneOnOldBranch((folder) => cpSync(path.join(root, file), path.join(folder, file)));
  const temporary = path.join(scratch, "linked");
  symlinkSync(mkdtempSync(path.join(scratch, "temporary-")), temporary);
  const standardsDir = useMerged(ROOT, ".github/zizmor.yaml");
  const { read } = runWithStandards(readOrgRecord("yaml")["check-cmd"], standardsDir, {
    ciWorkflowsDir: useMerged(roots["ci-workflows"], ...CI_WORKFLOWS_FILES.yaml),
    stubs: STUBS_BESIDE_NODE,
    temporary,
  });
  assert.ok(read.includes("rules:"));
});

test("the merged workflow policies find the npm packages that the clone has installed", () => {
  const clone = makeCloneOnOldBranch((folder) => {
    for (const file of POLICY_FILES) {
      mkdirSync(path.join(folder, path.dirname(file)), { recursive: true });
      writeFileSync(
        path.join(folder, file),
        `import text from "fixture";\nconsole.log("${file}", text);\n`,
      );
    }
  });
  const command = readOrgRecord("workflow-policies")["check-cmd"];
  const { status, read, stderr } = runWithStandards(command, clone, { stubs: [] });
  assert.equal(status, 0, stderr);
  assert.deepEqual(
    read,
    POLICY_FILES.map((file) => `${file} installed`),
  );
});
