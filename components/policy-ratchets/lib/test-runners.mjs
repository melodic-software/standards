import { posix } from "node:path";

import { removeComments } from "./suppression-scanner.mjs";
import { readSteps, readYamlList } from "./workflow-steps.mjs";

const ROOT = ".";
const MAX_GLOB_LENGTH = 4096;
const CONTINUED_LINE_RE = /[\\`]\r?\n|(?<=[,[(])[ \t]*\r?\n/gu;
const EXCLUDED_NAME_RE = /(?:-not|!)\s+-(?:name|path)\s+(?:"[^"]*"|'[^']*'|\S+)/gu;
const EXPRESSION_RE = /\$\{\{.*?\}\}/gu;
const EXPRESSION_NAME = "$expression";
const TOKEN_RE = /[^\s"'`;()[\]=<>|&]+/gu;
const EXCLUDED_TOKEN_RE = /^[!:^]/u;
const PLACEHOLDER_SEGMENT_RE = /^(?:\.{0,2}|.*[$%~].*|\}+)$/u;
const VARIABLE_NAME_RE = /\$\{[^}]*\}|\$\w+/gu;
const TRAILING_PATTERN_RE = /\/(?:\.{3})?$/u;
const WILDCARD_RE = /[*?]/u;
const GLOB_SYNTAX_RE = /[*?[{(!+@]/u;
const TEST_GLOB_RE = /(?:^|\/)(?:tests?|specs?|__tests__)\/|(?:test|spec)[^/]*$/iu;
const VARIABLE_RE = /[$@]/u;

const LEFTHOOK_FILE_RE = /^(?:lefthook|\.lefthook\/repository)\.ya?ml$/u;
const WORKFLOW_FILE_RE = /(?:(?:^|\/)action|^\.github\/workflows\/[^/]+)\.ya?ml$/u;
const SCRIPT_FILE_RE = /\.(?:sh|bash|zsh|psm?1|[cm]?[jt]s|py)$/u;
const PROJECT_FILE_RE = /\.(?:csproj|slnx?)$/u;
const PACKAGE_MANAGER_RE = /\b(?:npm|pnpm|yarn)\b/u;
const ALL_WORKSPACES_RE =
  /\s(?:--workspaces|-ws)(?![\w-])|\bpnpm\b.*\s(?:-r|--recursive)(?![\w-])|\byarn\s+workspaces\b|\s(?:--filter|-F)[\s=]+["']?[^\s"']*(?:\*|\[|\.{3})/u;
const SCRIPT_HOOK_RE = /^(?:pre|post)/u;
const PYTEST_CONFIGS = ["pyproject.toml", "pytest.ini"];
const PYTEST_PATHS_RE = /^testpaths\s*=\s*(\[[^\]]*\]|.*)$/mu;
const COMMAND_END_RE = /&&|[;|]/u;
const CHANGE_FOLDER_RE = /\b(?:cd|pushd|Set-Location|Push-Location)\b/u;
const FILE_LISTING_RE = /\b(?:find|ls-files|r?glob|globSync|discover|Get-ChildItem)\b|-Filter\b/u;

const commandNamed = (name) =>
  new RegExp(String.raw`(?:^|&& |; |-m |\b(?:npx|run|exec) )${name}(?= |$)`, "u");
const TEST_COMMANDS = [
  { command: commandNamed("pytest"), names: ["test_*.py", "*_test.py"], readsPytestConfig: true },
  { command: commandNamed("unittest"), names: ["test*.py"] },
  { command: commandNamed("bats"), names: ["*.bats"] },
  { command: commandNamed("(?:vitest|jest)"), names: ["*.{test,spec}.*"] },
  { command: /\bgo test\b/u, names: ["*_test.go"] },
  { command: /\bdotnet test\b/u, names: ["*.cs"] },
  { command: /\bInvoke-Pester\b|\bNew-PesterConfiguration\b/u, names: ["*.Tests.ps1"] },
  { command: /\bnode\b.* --test\b/u, names: ["*.test.{cjs,mjs,js,cts,mts,ts}"] },
];

export function isLefthookFile(path) {
  return LEFTHOOK_FILE_RE.test(path);
}

function hasSteps(path) {
  return isLefthookFile(path) || WORKFLOW_FILE_RE.test(path);
}

function ancestorsOf(directory) {
  return directory === ROOT ? [ROOT] : [directory, ...ancestorsOf(posix.dirname(directory))];
}

function isInside(path, directory) {
  return directory === ROOT || path.startsWith(`${directory}/`);
}

function firstFilled(...lists) {
  return lists.find((list) => list.length > 0) ?? [];
}

function isUsableGlob(glob) {
  return typeof glob === "string" && glob.length <= MAX_GLOB_LENGTH;
}

function readPackage(path, content) {
  try {
    const { name, scripts, workspaces } = JSON.parse(content);
    return {
      directory: posix.dirname(path),
      name,
      scripts: Object.entries(scripts ?? {}).filter(([, text]) => typeof text === "string"),
      workspaces: [workspaces?.packages ?? workspaces ?? []].flat().filter(isUsableGlob),
    };
  } catch {
    return { directory: posix.dirname(path), scripts: [], workspaces: [] };
  }
}

function readStatements(text) {
  return text
    .replace(EXPRESSION_RE, EXPRESSION_NAME)
    .replace(CONTINUED_LINE_RE, " ")
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "");
}

function readTokens(text) {
  return (text.replace(EXCLUDED_NAME_RE, "").match(TOKEN_RE) ?? [])
    .flatMap((token) => (token.includes(",") && !token.includes("{") ? token.split(",") : token))
    .filter((token) => !EXCLUDED_TOKEN_RE.test(token));
}

function lastSegment(token) {
  return token.slice(Math.max(token.lastIndexOf("/"), token.lastIndexOf("\\")) + 1);
}

function readTarget(token) {
  const segments = token.replaceAll("\\", "/").split("/");
  const lastIndex = segments.length - 1;
  const firstNamed = segments.findIndex((segment) => !PLACEHOLDER_SEGMENT_RE.test(segment));
  const start = firstNamed < 0 ? lastIndex : firstNamed;
  const named = segments.slice(start).join("/").replace(VARIABLE_NAME_RE, "*");
  const target = /\w/u.test(named) ? posix.normalize(named).replace(TRAILING_PATTERN_RE, "") : "";
  const lead = segments.slice(0, start);
  const isRelative = lead.every((segment) => segment === "." || segment === "..");
  return { target, isRelative, written: isRelative ? posix.join(...lead, target) : target };
}

function indexPaths(paths) {
  return { known: new Set(paths), byName: Map.groupBy(paths, (path) => posix.basename(path)) };
}

function withSuffix({ byName }, target) {
  const named = byName.get(posix.basename(target)) ?? [];
  return named.filter((path) => path === target || path.endsWith(`/${target}`));
}

function joinAll(directories, target) {
  return [...directories].map((directory) => posix.join(directory, target));
}

function resolveFrom(base, target, index) {
  return withSuffix(index, target).filter((path) =>
    `${base}/`.startsWith(path.slice(0, -target.length)),
  );
}

function isReference({ isTestGlob, tests }) {
  return isTestGlob || tests.length > 0;
}

class RunnerReach {
  #contents;
  #tests;
  #files;
  #directories;
  #packages;
  #run = new Set();
  #calledScripts = new Set();
  #followed = new Map();
  #testsByGlob = new Map();
  #pendingTests = [];
  #pendingTexts = [];

  constructor(files, tests) {
    const paths = files.map(({ path }) => path);
    const testSet = new Set(tests);
    const parents = new Set(paths.map((path) => posix.dirname(path)));
    this.#contents = new Map(files.map(({ path, content }) => [path, content]));
    this.#tests = indexPaths(tests);
    this.#files = indexPaths(paths.filter((path) => !testSet.has(path)));
    this.#directories = indexPaths([...new Set([...parents].flatMap(ancestorsOf))]);
    this.#packages = (this.#files.byName.get("package.json") ?? []).map((path) =>
      readPackage(path, this.#contents.get(path)),
    );
  }

  findRunTests({ runners, listedRunners }) {
    for (const runner of runners) this.#readRunner(runner, { mayList: true });
    for (const runner of listedRunners) this.#readWholeFile(runner, { mayList: true });
    while (this.#pendingTexts.length > 0) {
      this.#readText(this.#pendingTexts.pop());
      while (this.#pendingTests.length > 0) this.#readTest(this.#pendingTests.pop());
    }
    return this.#run;
  }

  #markRun(tests) {
    for (const test of tests) {
      if (this.#run.has(test)) continue;
      this.#run.add(test);
      this.#pendingTests.push(test);
    }
  }

  #readTest(test) {
    const namesTest = (token) => this.#tests.byName.has(lastSegment(token));
    const content = this.#contents.get(test);
    if (!content.match(TOKEN_RE)?.some(namesTest)) return;
    const base = posix.dirname(test);
    const text = { base, from: new Set([ROOT, base]) };
    for (const token of new Set(removeComments(test, content).match(TOKEN_RE))) {
      if (namesTest(token)) this.#markRun(this.#findTests(readTarget(token), text));
    }
  }

  #isFollowed(path, { mayList, callerStarts }) {
    const seen = this.#followed.get(path) ?? new Map();
    this.#followed.set(path, seen);
    const unseen = [ROOT, ...callerStarts].filter(
      (start) => !(seen.get(start) || (seen.has(start) && !mayList)),
    );
    for (const start of unseen) seen.set(start, mayList);
    return unseen.length === 0;
  }

  #readRunner(path, { mayList, callerStarts = [] }) {
    if (this.#isFollowed(path, { mayList, callerStarts })) return;
    if (!hasSteps(path)) {
      this.#readWholeFile(path, { mayList, callerStarts });
      return;
    }
    const base = posix.dirname(path);
    for (const { code, context, directory } of readSteps(this.#contents.get(path))) {
      const start = this.#readStart({ context, directory, base });
      this.#pendingTexts.push({ ...start, content: code, context, base, mayList });
    }
  }

  #readWholeFile(path, { mayList, callerStarts = [] }) {
    const base = posix.dirname(path);
    const starts = this.#isRunner(path) ? [...new Set([ROOT, base, ...callerStarts])] : [base];
    const content = removeComments(path, this.#contents.get(path));
    this.#pendingTexts.push({ content, base, starts, callerStarts, mayList });
  }

  #readStart({ context, directory, base }) {
    const [token] = readTokens(directory.replace(EXPRESSION_RE, EXPRESSION_NAME));
    if (token === undefined) return { starts: [ROOT], isExact: true };
    if (!VARIABLE_RE.test(token)) return { starts: [readTarget(token).written], isExact: true };
    const text = { base, from: new Set([ROOT]) };
    const named = readTokens(context).flatMap((word) => this.#resolve(word, text));
    const starts = named.flatMap((reference) => reference.directories);
    return starts.length > 0 ? { starts, isExact: true } : { starts: [ROOT], isAnywhere: true };
  }

  #isRunner(path) {
    return SCRIPT_FILE_RE.test(path) || hasSteps(path) || this.#contents.get(path).startsWith("#!");
  }

  #readText({ content, context = "", ...text }) {
    const from = new Set(text.starts);
    const readCommand = (command, isListing) =>
      readTokens(command).flatMap((token) => {
        const references = this.#resolve(token, { ...text, from, isListing });
        for (const directory of references.flatMap(({ directories }) => directories)) {
          from.add(directory);
        }
        return references;
      });
    const readStatement = (line) => {
      const isListing = FILE_LISTING_RE.test(line);
      const commands = line
        .split(COMMAND_END_RE)
        .map((command) => ({ command, references: readCommand(command, isListing) }));
      return { line, commands, references: commands.flatMap(({ references }) => references) };
    };
    const contextStatements = readStatements(context).map(readStatement);
    const statements = readStatements(content).map(readStatement);
    const references = statements.flatMap((statement) => statement.references);
    const { starts, callerStarts = starts } = text;
    this.#followCommands([...contextStatements, ...statements], callerStarts);
    const directories = references.flatMap((reference) => reference.directories);
    this.#runPackageScripts(content, { ...text, directories });
    if (!text.mayList) return;
    for (const statement of statements) {
      this.#runDiscovery(statement, { directories, starts });
    }
  }

  #resolve(token, text) {
    const isGlob = WILDCARD_RE.test(token) || token.includes("$");
    const name = lastSegment(token);
    const indexes = [this.#tests, this.#files, this.#directories];
    if (!isGlob && /\w/u.test(name) && !indexes.some(({ byName }) => byName.has(name))) return [];
    const reading = readTarget(token);
    if (reading.target === "") return [];
    const isTestGlob = WILDCARD_RE.test(reading.target) && TEST_GLOB_RE.test(reading.target);
    const reference = {
      target: reading.target,
      isTestGlob,
      tests: isTestGlob ? this.#matchGlob(reading, text) : this.#findTests(reading, text),
      files: this.#locate(this.#files, reading, text),
      directories: this.#locate(this.#directories, reading, text),
    };
    return [reference];
  }

  #locate(index, { target, isRelative, written }, { base, from, isExact, isAnywhere }) {
    if (!index.byName.has(posix.basename(target))) return [];
    if (isAnywhere) return withSuffix(index, target);
    const joined = joinAll(from, written).filter((path) => index.known.has(path));
    if (isExact && isRelative && joined.length > 0) return joined;
    return [...new Set([...joined, ...resolveFrom(base, target, index)])];
  }

  #findTests(reading, text) {
    const located = this.#locate(this.#tests, reading, text);
    if (located.length > 0 || !reading.target.includes("/")) return located;
    const suffixed = withSuffix(this.#tests, reading.target);
    return suffixed.length === 1 ? suffixed : [];
  }

  #matchGlob({ target, isRelative, written }, { base, from, isExact, isAnywhere, isListing }) {
    if (isListing && !target.includes("/")) return [];
    if (isAnywhere) return this.#testsMatching(`**/${target}`);
    const joined = joinAll(from, written).flatMap((glob) => this.#testsMatching(glob));
    if (isExact && isRelative && joined.length > 0) return joined;
    const spread = joinAll(ancestorsOf(base), target).flatMap((glob) => this.#testsMatching(glob));
    return [...joined, ...spread];
  }

  #testsMatching(glob) {
    if (!isUsableGlob(glob)) return [];
    if (!this.#testsByGlob.has(glob)) {
      const folder = posix.dirname(glob.slice(0, glob.search(GLOB_SYNTAX_RE) + 1));
      const matched = [...this.#tests.known].filter(
        (test) => isInside(test, folder) && posix.matchesGlob(test, glob),
      );
      this.#testsByGlob.set(glob, matched);
    }
    return this.#testsByGlob.get(glob);
  }

  #followCommands(statements, starts) {
    const commands = statements.flatMap((statement) => statement.commands);
    const entered = commands
      .filter(({ command }) => CHANGE_FOLDER_RE.test(command))
      .flatMap(({ references }) => references.flatMap(({ directories }) => directories));
    const callerStarts = [...new Set([...starts, ...entered])];
    for (const { references } of commands) this.#followReferences(references, callerStarts);
  }

  #followReferences(references, callerStarts) {
    for (const [index, { tests, files, directories }] of references.entries()) {
      this.#markRun(tests);
      const next = references[index + 1];
      const mayList = next === undefined || !isReference(next);
      for (const file of files.filter((path) => this.#isRunner(path))) {
        this.#readRunner(file, { mayList, callerStarts });
      }
      const actions = directories.flatMap((directory) =>
        ["action.yml", "action.yaml"].map((name) => `${directory}/${name}`),
      );
      for (const action of actions.filter((path) => this.#contents.has(path))) {
        this.#readRunner(action, { mayList: true });
      }
    }
  }

  #runPackageScripts(content, { starts, directories, isAnywhere }) {
    if (!PACKAGE_MANAGER_RE.test(content)) return;
    const words = new Set(readTokens(content));
    const named = this.#packages.filter(({ name }) => words.has(name));
    const roots = [...starts, ...directories, ...named.map(({ directory }) => directory)];
    const members = ALL_WORKSPACES_RE.test(content) ? roots.flatMap(this.#findMembers, this) : [];
    const called = new Set([...roots, ...members]);
    for (const { directory, scripts } of this.#packages) {
      if (!isAnywhere && !called.has(directory)) continue;
      for (const [name, script] of scripts) {
        if (words.has(name) || words.has(name.replace(SCRIPT_HOOK_RE, ""))) {
          this.#runPackageScript(script, directory, name);
        }
      }
    }
  }

  #runPackageScript(script, directory, name) {
    const id = `${directory}\0${name}`;
    if (this.#calledScripts.has(id)) return;
    this.#calledScripts.add(id);
    const content = removeComments("script.sh", script);
    const starts = [directory];
    this.#pendingTexts.push({ content, base: directory, starts, isExact: true, mayList: true });
  }

  #findMembers(root) {
    const declared = this.#packages.find(({ directory }) => directory === root)?.workspaces ?? [];
    const pnpmConfig = this.#contents.get(posix.join(root, "pnpm-workspace.yaml")) ?? "";
    const globs = [...declared, ...readYamlList(pnpmConfig, "packages")]
      .flatMap(readTokens)
      .map((glob) => posix.join(root, glob));
    return this.#packages
      .map(({ directory }) => directory)
      .filter((directory) => globs.some((glob) => posix.matchesGlob(directory, glob)));
  }

  #runNames(names, directories) {
    this.#markRun(
      [...this.#tests.known].filter(
        (test) =>
          directories.some((directory) => isInside(test, directory)) &&
          names.some((name) => posix.matchesGlob(posix.basename(test), name)),
      ),
    );
  }

  #runDiscovery({ line, references }, { directories, starts }) {
    const named = references.flatMap((reference) => [
      ...reference.directories,
      ...reference.files.filter((file) => PROJECT_FILE_RE.test(file)).map(posix.dirname),
    ]);
    const nameGlobs = references
      .filter(({ isTestGlob, target }) => isTestGlob && !target.includes("/"))
      .map(({ target }) => target);
    if (nameGlobs.length > 0 && FILE_LISTING_RE.test(line)) {
      this.#runNames(nameGlobs, firstFilled(named, directories, starts));
    }
    if (references.some(isReference)) return;
    const command = line.replace(/["',()[\]\s]+/gu, " ").trim();
    for (const { command: pattern, names, readsPytestConfig } of TEST_COMMANDS) {
      const match = pattern.exec(command);
      if (!match) continue;
      const configured = readsPytestConfig ? this.#readPytestPaths() : [];
      const fallback = VARIABLE_RE.test(command.slice(match.index)) ? [] : starts;
      this.#runNames(names, firstFilled(named, configured, directories, fallback));
    }
  }

  #readPytestPaths() {
    const config = PYTEST_CONFIGS.map((name) => this.#contents.get(name) ?? "").join("\n");
    const paths = PYTEST_PATHS_RE.exec(config)?.[1] ?? "";
    return readTokens(paths)
      .map((token) => readTarget(token).target)
      .filter(Boolean);
  }
}

export function findRunTests({ files, tests, runners, listedRunners }) {
  return new RunnerReach(files, tests).findRunTests({ runners, listedRunners });
}
