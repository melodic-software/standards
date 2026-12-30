import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

export const MANIFEST = "shared-files.json";
export const STARTER = "shared-files.mjs";
const START_COMMAND = import.meta.main ? `node ${process.argv[1]}` : `node ${STARTER}`;
const RECORD = ".fetched.json";
const TOOL_FOLDER = ".shared-files/.tool";
const PREVIOUS_FOLDER = `${TOOL_FOLDER}/previous`;
const UNFINISHED_FOLDER = `${TOOL_FOLDER}/unfinished`;
const UPDATE_PREFIX = ".shared-files-";
const FOLDERS_THAT_TOOLS_ADD = ["node_modules", "__pycache__"];
const GIT_FOLDER = /^(?:\.git|git~1)$/iu;

const MANIFEST_KEYS = ["homes"];
const OPTIONAL_MANIFEST_KEYS = ["tool"];
const TOOL_KEYS = ["repository", "commit", "path"];
const HOME_KEYS = ["repository", "commit", "to", "paths"];
const OPTIONAL_HOME_KEYS = ["digest"];
const WHOLE_REPOSITORY = ".";
const COMMIT = /^[0-9a-f]{40}$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const HOME_PROTOCOLS = ["https:", "file:"];

const PLAIN_FILE_MODE = "100644";
const PROGRAM_FILE_MODE = "100755";
const FILE_PERMISSIONS = { [PLAIN_FILE_MODE]: 0o644, [PROGRAM_FILE_MODE]: 0o755 };

const FETCH_ATTEMPTS = 3;
const FETCH_TIMEOUT_MS = 5 * 60 * 1000;
const FIRST_RETRY_PAUSE_MS = 1000;
const UNFINISHED_IS_ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
const IgnoreStatus = { IGNORED: 0, NOT_IGNORED: 1 };
const ExitCode = { OK: 0, FAILED: 1, WRONG_ARGUMENTS: 2 };

const GIT_ENVIRONMENT = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
const NO_REPOSITORY_FROM_A_HOOK = { GIT_DIR: undefined, GIT_WORK_TREE: undefined };
const LOGIN_OF_GH = "credential.helper=!gh auth git-credential";
const DEFAULT_BRANCH = "HEAD";
const FETCHED_HEAD = "FETCH_HEAD";
const SNAPSHOTS = "--depth=1";
const HISTORY_ONLY = "--filter=tree:0";
const PLAIN_DIFF = ["--no-ext-diff", "--no-textconv", "--no-color"];
const NO_CHANGES = "No recorded commit changes.";
const JSON_STRING = /"(?:[^"\\]|\\.)*"/u;
const STRING_FIELD = new RegExp(
  `(${JSON_STRING.source})(?:(\\s*:\\s*)${JSON_STRING.source})?`,
  "gu",
);

const USAGE = `Usage: ${START_COMMAND} [fetch | check-files | check-commits | changes <ref> | update]

  fetch          puts the files that ${MANIFEST} names in their folders; the default
  check-files    fetches none of those files; fails when one is missing, old or edited
  check-commits  for CI; fails when a recorded commit is not on its home's default branch,
                 or when ${STARTER} differs from the original
  changes <ref>  shows what would change from the working ${MANIFEST} to the one at <ref>
  update         records the newest default branch commit where the listed files differ;
                 only reports a home with a digest, because its files need a review

Exit codes: 0 all is right, 1 something is wrong, 2 wrong arguments.
`;

const sha256 = (content) => createHash("sha256").update(content).digest("hex");
const byName = (left, right) => (left < right ? -1 : Number(left > right));
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value !== "";
const samePaths = (left, right) => JSON.stringify(left.paths) === JSON.stringify(right.paths);

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const INVISIBLE_IN_TEXT = new RegExp(`(?![\\t\\n]|\\r\\n)${INVISIBLE.source}`, "gu");

function printable(text) {
  return text.replace(
    INVISIBLE_IN_TEXT,
    (character) => `\\u{${character.codePointAt(0).toString(16)}}`,
  );
}

function git(store, args, options = {}) {
  const flags = ["--no-pager", "-c", "core.hooksPath=/dev/null"];
  if (store) flags.push(`--git-dir=${store}`);
  return execFileSync("git", [...flags, ...args], {
    env: { ...GIT_ENVIRONMENT, ...NO_REPOSITORY_FROM_A_HOOK },
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: "pipe",
    ...options,
  });
}

function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function fetchFromHome(
  store,
  repository,
  refs,
  { scope = SNAPSHOTS, deadline = Number.POSITIVE_INFINITY } = {},
) {
  git(store, ["init", "--quiet", "--template="]);
  const fetch = ["-c", LOGIN_OF_GH, "fetch", "--quiet", "--no-tags", "--no-auto-maintenance"];
  for (let attempt = 1; ; attempt += 1) {
    const timeout = Math.min(FETCH_TIMEOUT_MS, deadline - Date.now());
    if (timeout <= 0) throw new Error(`Ran out of time fetching from ${repository}. Try again.`);
    try {
      git(store, [...fetch, scope, "--", repository, ...refs], { timeout });
      return;
    } catch (error) {
      if (attempt === FETCH_ATTEMPTS) {
        const answer = String(error.stderr ?? "").trim() || error.message;
        throw new Error(`Git could not fetch from ${repository}. Check the network and the recorded
commit, and for a private home your login (gh auth status). Git said:
${answer}`);
      }
      pause(FIRST_RETRY_PAUSE_MS * attempt);
    }
  }
}

function staysInside(relativePath) {
  return (
    !path.posix.isAbsolute(relativePath) &&
    !path.win32.isAbsolute(relativePath) &&
    !relativePath.split(/[\\/]/u).includes("..")
  );
}

function covers(folder, file) {
  return folder === WHOLE_REPOSITORY || file === folder || file.startsWith(`${folder}/`);
}

function requireKeys(name, value, required, optional = []) {
  const wrong = (problem) => new Error(`${MANIFEST}: ${name} ${problem}`);
  if (!isObject(value)) throw wrong("must be an object");
  const missing = required.filter((key) => !(key in value));
  if (missing.length > 0) throw wrong(`lacks ${missing.join(", ")}`);
  const unknown = Object.keys(value).filter((key) => ![...required, ...optional].includes(key));
  if (unknown.length > 0) throw wrong(`has unknown keys: ${unknown.join(", ")}`);
}

function requireSource(name, { repository, commit }) {
  const wrong = (problem) => new Error(`${MANIFEST}: ${name} ${problem}`);
  if (!isText(repository) || !URL.canParse(repository)) {
    throw wrong("needs a full address as its repository");
  }
  const { protocol, username, password, href } = new URL(repository);
  if (!HOME_PROTOCOLS.includes(protocol)) throw wrong("needs a repository address with https");
  if (username || password) throw wrong("must not hold a login in its repository address");
  if (href !== repository) throw wrong(`needs its repository address written as ${href}`);
  if (!isText(commit) || !COMMIT.test(commit)) {
    throw wrong("needs a full commit ID of 40 characters as its commit");
  }
}

const isCleanPath = (value) =>
  isText(value) &&
  !INVISIBLE.test(value) &&
  staysInside(value) &&
  path.posix.join(value, WHOLE_REPOSITORY) === value;

function requireHome(name, home) {
  const wrong = (problem) => new Error(`${MANIFEST}: ${name} ${problem}`);
  requireKeys(name, home, HOME_KEYS, OPTIONAL_HOME_KEYS);
  requireSource(name, home);
  const { to, paths, digest } = home;
  if (!isCleanPath(to) || to === WHOLE_REPOSITORY) {
    throw wrong(`needs a folder beside ${MANIFEST} as its to, such as .shared-files/parts`);
  }
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every(isCleanPath)) {
    throw wrong("needs files or folders of the home as its paths, without a slash at the end");
  }
  if (digest !== undefined && (!isText(digest) || !DIGEST.test(digest))) {
    throw wrong("needs sha256: and 64 characters as its digest");
  }
}

function requireTool(tool) {
  requireKeys("tool", tool, TOOL_KEYS);
  requireSource("tool", tool);
  if (!isCleanPath(tool.path) || tool.path === WHOLE_REPOSITORY) {
    throw new Error(`${MANIFEST}: tool needs a file as its path`);
  }
}

function readManifest(contents) {
  let manifest;
  try {
    manifest = JSON.parse(contents);
  } catch {
    throw new Error(`${MANIFEST}: invalid JSON`);
  }
  requireKeys("the file", manifest, MANIFEST_KEYS, OPTIONAL_MANIFEST_KEYS);
  const { tool, homes } = manifest;
  if ("tool" in manifest) requireTool(tool);
  if (!Array.isArray(homes)) throw new Error(`${MANIFEST}: homes must be a list`);
  for (const [index, home] of homes.entries()) requireHome(`homes[${index}]`, home);
  const folders = [TOOL_FOLDER, ...homes.map(({ to }) => to)].sort(byName);
  const shared = folders.find((folder, index) =>
    folders.some((other, place) => place !== index && covers(other, folder)),
  );
  if (shared) throw new Error(`${MANIFEST}: ${shared} lies inside the folder of another home`);
  return { ...manifest, contents };
}

function readSharedFiles(root) {
  return readManifest(fs.readFileSync(path.join(root, MANIFEST), "utf8"));
}

function listFiles(folder, prefix = "") {
  return fs.readdirSync(path.join(folder, prefix), { withFileTypes: true }).flatMap((entry) => {
    const name = `${prefix}${entry.name}`;
    if (FOLDERS_THAT_TOOLS_ADD.includes(entry.name) || name === RECORD) return [];
    return entry.isDirectory() ? listFiles(folder, `${name}/`) : [name];
  });
}

function hashFiles(folder) {
  const hashOf = (name) => {
    const file = path.join(folder, name);
    return fs.lstatSync(file).isFile() ? sha256(fs.readFileSync(file)) : "not a plain file";
  };
  return Object.fromEntries(listFiles(folder).map((name) => [name, hashOf(name)]));
}

function digestOf(files) {
  const lines = Object.keys(files)
    .sort(byName)
    .map((name) => `${files[name]}  ${name}\n`);
  return `sha256:${sha256(lines.join(""))}`;
}

function readRecord(folder) {
  const file = path.join(folder, RECORD);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
}

function refuseEdits(folder, { to, repository }, recorded) {
  const found = hashFiles(folder);
  const edits = [
    ...Object.keys(recorded)
      .filter((name) => !Object.hasOwn(found, name))
      .map((name) => `  deleted: ${name}`),
    ...Object.keys(found)
      .filter((name) => found[name] !== recorded[name])
      .map((name) => `  ${Object.hasOwn(recorded, name) ? "changed" : "added"}: ${name}`),
  ];
  if (edits.length === 0) return;
  throw new Error(`Files in ${to} were edited by hand, and nobody else gets those edits:
${edits.join("\n")}
Make the change in ${repository}. Then delete the folder ${to} and run ${START_COMMAND}.`);
}

function refuseWrongDigest({ digest, to, repository, commit }, files) {
  const found = digestOf(files);
  if (digest === undefined || digest === found) return;
  throw new Error(`The files for ${to} from ${repository} at ${commit} have the wrong digest:
  recorded: ${digest}
  found:    ${found}
Review the files, then record the digest that was found in ${MANIFEST}.`);
}

function refuseTrackedFolder(root, folder) {
  const { status, stderr } = spawnSync(
    "git",
    ["-C", root, "check-ignore", "--quiet", `${folder}/`],
    {
      encoding: "utf8",
      env: { ...GIT_ENVIRONMENT, ...NO_REPOSITORY_FROM_A_HOOK },
    },
  );
  if (status === IgnoreStatus.IGNORED) return;
  if (status !== IgnoreStatus.NOT_IGNORED) {
    throw new Error(`Git could not say whether it ignores ${folder}: ${stderr.trim()}`);
  }
  throw new Error(`Git does not ignore ${folder}, so the files could be committed as a copy.
Add this line to the .gitignore beside ${MANIFEST}: /${folder}/`);
}

function holdsWhatIsWanted(record, home) {
  return (
    record.repository === home.repository &&
    record.commit === home.commit &&
    samePaths(record, home)
  );
}

function listFilesAt(store, commit) {
  return git(store, ["ls-tree", "-r", "-z", commit], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [facts] = line.split("\t", 1);
      const name = line.slice(facts.length + 1);
      const [mode, , id] = facts.split(" ");
      return { mode, id, name };
    });
}

function refuseAbsentPaths(files, { repository, commit, paths }) {
  const absent = paths.filter((wanted) => !files.some(({ name }) => covers(wanted, name)));
  if (absent.length > 0) {
    throw new Error(`${repository} at ${commit} does not have: ${absent.join(", ")}`);
  }
}

function listWantedFiles(store, { repository, commit, paths }) {
  const files = listFilesAt(store, commit);
  refuseAbsentPaths(files, { repository, commit, paths });
  const wantedFiles = files.filter(({ name }) => paths.some((wanted) => covers(wanted, name)));
  const unusable = wantedFiles.filter(
    ({ mode, name }) =>
      !Object.hasOwn(FILE_PERMISSIONS, mode) ||
      !staysInside(name) ||
      name
        .split("/")
        .some((part) => FOLDERS_THAT_TOOLS_ADD.includes(part) || GIT_FOLDER.test(part)),
  );
  if (unusable.length > 0) {
    throw new Error(`${repository} at ${commit} has files that cannot be fetched:
${unusable.map(({ name }) => `  ${name}`).join("\n")}
Links, submodules and files in .git, ${FOLDERS_THAT_TOOLS_ADD.join(" or ")} are refused. Name other paths in ${MANIFEST}.`);
  }
  return wantedFiles;
}

function writeFiles(store, files, folder) {
  const input = files.map(({ id }) => `${id}\n`).join("");
  const output = git(store, ["cat-file", "--batch"], { input });
  let start = 0;
  for (const { mode, name } of files) {
    const endOfHeader = output.indexOf("\n", start);
    const [, , size] = output.toString("utf8", start, endOfHeader).split(" ");
    const startOfContent = endOfHeader + 1;
    const endOfContent = startOfContent + Number(size);
    const file = path.join(folder, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, output.subarray(startOfContent, endOfContent), {
      mode: FILE_PERMISSIONS[mode],
    });
    start = endOfContent + 1;
  }
}

function inUnfinishedFolder(root, work) {
  const parent = path.join(root, UNFINISHED_FOLDER);
  fs.mkdirSync(parent, { recursive: true });
  for (const name of fs.readdirSync(parent)) {
    const leftover = path.join(parent, name);
    const age = Date.now() - (fs.statSync(leftover, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    if (age > UNFINISHED_IS_ABANDONED_AFTER_MS)
      fs.rmSync(leftover, { recursive: true, force: true });
  }
  return inTemporaryFolder(path.join(parent, "fetch-"), work);
}

function inTemporaryFolder(prefix, work) {
  const unfinished = fs.mkdtempSync(prefix);
  try {
    return work(unfinished);
  } finally {
    fs.rmSync(unfinished, { recursive: true, force: true });
  }
}

function restoreAfterInterruption(folder, previous) {
  if (!fs.existsSync(previous)) return;
  if (fs.existsSync(folder)) fs.rmSync(previous, { recursive: true, force: true });
  else fs.renameSync(previous, folder);
}

function replaceFolder(folder, previous, complete) {
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  if (fs.existsSync(folder)) {
    fs.mkdirSync(path.dirname(previous), { recursive: true });
    fs.renameSync(folder, previous);
  }
  try {
    fs.renameSync(complete, folder);
  } finally {
    restoreAfterInterruption(folder, previous);
  }
}

function refuseLostFiles({ repository, commit }, wantedFiles, files) {
  const lost = wantedFiles.filter(({ name }) => !Object.hasOwn(files, name));
  if (lost.length === 0) return;
  throw new Error(`${repository} at ${commit} has files that cannot be kept here, because their
names differ only in case or are used by this tool:
${lost.map(({ name }) => `  ${name}`).join("\n")}`);
}

function describe({ to, commit }, files) {
  return `${to}: ${Object.keys(files).length} files at ${commit}, ${digestOf(files)}`;
}

function fetchHome(root, home) {
  refuseTrackedFolder(root, home.to);
  const folder = path.join(root, home.to);
  const previous = path.join(root, PREVIOUS_FOLDER, home.to);
  restoreAfterInterruption(folder, previous);
  const record = readRecord(folder);
  if (record) {
    refuseEdits(folder, home, record.files);
    if (holdsWhatIsWanted(record, home)) {
      refuseWrongDigest(home, record.files);
      return describe(home, record.files);
    }
  } else if (fs.existsSync(folder)) {
    throw new Error(`${home.to} holds files that this tool did not fetch. Move them away.`);
  }
  return inUnfinishedFolder(root, (unfinished) => {
    const store = path.join(unfinished, "store");
    const complete = path.join(unfinished, "complete");
    const { repository, commit, paths } = home;
    fetchFromHome(store, repository, [commit]);
    const wantedFiles = listWantedFiles(store, home);
    writeFiles(store, wantedFiles, complete);
    const files = hashFiles(complete);
    refuseLostFiles(home, wantedFiles, files);
    refuseWrongDigest(home, files);
    const newRecord = { repository, commit, paths, files };
    fs.writeFileSync(path.join(complete, RECORD), `${JSON.stringify(newRecord, null, 2)}\n`);
    replaceFolder(folder, previous, complete);
    return describe(home, files);
  });
}

function checkHome(root, home) {
  refuseTrackedFolder(root, home.to);
  const folder = path.join(root, home.to);
  const record = readRecord(folder);
  if (!record) throw new Error(`${home.to} is not there. Run ${START_COMMAND}.`);
  refuseEdits(folder, home, record.files);
  if (!holdsWhatIsWanted(record, home)) {
    throw new Error(
      `${home.to} is from ${record.commit}, but ${MANIFEST} names other files or commit ${home.commit}. Run ${START_COMMAND}.`,
    );
  }
  refuseWrongDigest(home, record.files);
  return describe(home, record.files);
}

const historyOf = (store, commit) =>
  new Set(git(store, ["rev-list", commit], { encoding: "utf8" }).split("\n"));

function refuseOlderCommits(store, repository, sources, earlier) {
  for (const [folder, { commit }] of sources) {
    const recorded = earlier.get(folder);
    if (recorded?.repository !== repository || recorded.commit === commit) continue;
    if (!historyOf(store, commit).has(recorded.commit)) {
      throw new Error(`${folder}: ${commit} does not come after ${recorded.commit}`);
    }
  }
}

function checkCommits(root, repository, sources, earlier) {
  return inUnfinishedFolder(root, (store) => {
    fetchFromHome(store, repository, [DEFAULT_BRANCH], { scope: HISTORY_ONLY });
    const merged = historyOf(store, FETCHED_HEAD);
    const commits = new Set(sources.map(([, { commit }]) => commit));
    const unmerged = [...commits].filter((commit) => !merged.has(commit));
    if (unmerged.length > 0) {
      throw new Error(`Not on the default branch of ${repository}: ${unmerged.join(", ")}
Merge the change there, then record the commit that the merge made.`);
    }
    refuseOlderCommits(store, repository, sources, earlier);
    return `${repository}: every recorded commit is on the default branch`;
  });
}

const starterPath = (tool) => path.posix.join(path.posix.dirname(tool.path), STARTER);

function checkStarter(root, tool) {
  if (!tool) {
    if (!fs.existsSync(path.join(root, STARTER))) return `${STARTER}: not used here`;
    throw new Error(`${STARTER} is here, but ${MANIFEST} names no tool for it. Delete the file, or
record the tool that it starts.`);
  }
  const original = `${tool.commit}:${starterPath(tool)}`;
  const expected = inUnfinishedFolder(root, (store) => {
    fetchFromHome(store, tool.repository, [tool.commit]);
    return git(store, ["show", original], { encoding: "utf8" });
  });
  if (matchesStarter(root, expected)) return `${STARTER}: same as the original`;
  throw new Error(`${STARTER} differs from the original. Copy it again from ${tool.repository}, at
${original}`);
}

function matchesStarter(root, expected) {
  const file = path.join(root, STARTER);
  return (
    fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
    fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n") === expected
  );
}

function manifestAt(root, ref) {
  if (!ref || ref.startsWith(":")) {
    throw new Error(`Invalid ref for ${MANIFEST}: ${JSON.stringify(ref)}`);
  }
  try {
    const contents = git(
      null,
      ["show", ...PLAIN_DIFF, "--end-of-options", `${ref}:./${MANIFEST}`, "--"],
      { cwd: root, encoding: "utf8" },
    );
    return readManifest(contents);
  } catch (error) {
    const reason = error.stderr ? `cannot read ${MANIFEST}: ${error.stderr.trim()}` : error.message;
    throw new Error(printable(`${ref}: ${reason}`.replace(/[\r\n]+/gu, " ")));
  }
}

function sourcesByFolder({ tool, homes }) {
  const sources = homes.map((home) => [home.to, home]);
  if (!tool) return new Map(sources);
  const source = { ...tool, to: "tool", paths: [tool.path, starterPath(tool)] };
  return new Map([[TOOL_FOLDER, source], ...sources]);
}

function sourceHeading(before, after) {
  const { to, repository } = before ?? after;
  const oldCommit = before?.commit ?? "(added)";
  const newCommit = after?.commit ?? "(removed)";
  const heading = `${to}: ${repository} ${oldCommit} -> ${newCommit}`;
  if (!before || !after || samePaths(before, after)) return heading;
  return `${heading}\npaths: ${before.paths.join(", ")} -> ${after.paths.join(", ")}`;
}

function writeTreeOf(store, source) {
  const inOwnIndex = {
    env: {
      ...GIT_ENVIRONMENT,
      ...NO_REPOSITORY_FROM_A_HOOK,
      GIT_INDEX_FILE: path.join(store, `index-${randomUUID()}`),
    },
  };
  if (source) {
    const { commit, paths } = source;
    refuseAbsentPaths(listFilesAt(store, commit), source);
    const wanted = paths.includes(WHOLE_REPOSITORY) ? [] : paths;
    const entries = git(store, [
      "--literal-pathspecs",
      ...["ls-tree", "-r", "-z", "--full-tree", commit, "--", ...wanted],
    ]);
    git(store, ["update-index", "-z", "--index-info"], { ...inOwnIndex, input: entries });
  }
  return git(store, ["write-tree"], { ...inOwnIndex, encoding: "utf8" }).trim();
}

function diffSource(root, before, after) {
  const sources = [before, after].filter(Boolean);
  const [{ repository }] = sources;
  const commits = new Set(sources.map((source) => source.commit));
  return inUnfinishedFolder(root, (store) => {
    fetchFromHome(store, repository, commits);
    const trees = [before, after].map((source) => writeTreeOf(store, source));
    const diff = git(store, ["diff", ...PLAIN_DIFF, ...trees], { encoding: "utf8" });
    return `${sourceHeading(before, after)}\n${diff}`.replace(/\n$/u, "");
  });
}

const hostOf = ({ repository }) => {
  const { protocol, host } = new URL(repository);
  return `${protocol}//${host}`;
};

function requireKnownHosts(ref, { tool, homes }, proposed) {
  const known = new Set([tool, ...homes].map(hostOf));
  for (const source of [proposed.tool, ...proposed.homes]) {
    if (known.has(hostOf(source))) continue;
    throw new Error(`${ref}: ${MANIFEST} names ${source.repository}, on a host that your list does not
name, so nothing was fetched. Look at that repository yourself. To compare it here, first add it to
your own ${MANIFEST}.`);
  }
}

function changes(root, manifest, ref) {
  const proposed = manifestAt(root, ref);
  requireKnownHosts(ref, manifest, proposed);
  const oldSources = sourcesByFolder(manifest);
  const newSources = sourcesByFolder(proposed);
  const steps = [];
  for (const folder of new Set([...oldSources.keys(), ...newSources.keys()])) {
    const before = oldSources.get(folder);
    const after = newSources.get(folder);
    if (before && after && holdsWhatIsWanted(before, after)) continue;
    if (before && after && before.repository !== after.repository) {
      steps.push(
        () => diffSource(root, before),
        () => diffSource(root, undefined, after),
      );
    } else {
      steps.push(() => diffSource(root, before, after));
    }
  }
  return steps.length ? steps : [() => NO_CHANGES];
}

function withNewCommits(contents, manifest, commits) {
  const entries = Object.values(manifest).flat();
  let index = 0;
  const updated = contents.replace(STRING_FIELD, (field, key, separator) => {
    if (!separator || JSON.parse(key) !== "commit") return field;
    const next = commits.get(entries[index++]?.to ?? TOOL_FOLDER);
    return next ? key + separator + JSON.stringify(next) : field;
  });
  if (index !== entries.length) throw new Error(`Remove duplicate keys from ${MANIFEST}.`);
  return updated;
}

function replaceRecords(root, folder, contents, starter) {
  const stage = (name, data) => {
    const staged = path.join(folder, name);
    const { mode } = fs.lstatSync(path.join(root, name));
    fs.writeFileSync(staged, data, { mode, flush: true });
    return staged;
  };
  const manifest = stage(MANIFEST, contents);
  const original = path.join(root, STARTER);
  const backup = path.join(folder, "previous");
  if (starter) {
    fs.copyFileSync(original, backup);
    fs.renameSync(stage(STARTER, starter), original);
  }
  try {
    fs.renameSync(manifest, path.join(root, MANIFEST));
  } catch (error) {
    if (starter) fs.renameSync(backup, original);
    throw error;
  }
}

function newStarter(root, store, tool, latest) {
  if (!fs.existsSync(path.join(root, STARTER))) return;
  const read = (commit) => git(store, ["cat-file", "blob", `${commit}:${starterPath(tool)}`]);
  const before = read(tool.commit);
  if (!matchesStarter(root, before.toString("utf8"))) return;
  const after = read(latest);
  if (!before.equals(after)) return after;
}

function* changedSources(folder, sources, deadline) {
  const byRepository = Map.groupBy(sources, ([, source]) => source.repository);
  for (const [repository, entries] of byRepository) {
    const store = path.join(folder, randomUUID());
    const recorded = new Set(entries.map(([, source]) => source.commit));
    fetchFromHome(store, repository, [DEFAULT_BRANCH, ...recorded], { deadline });
    const commit = git(store, ["rev-parse", FETCHED_HEAD], { encoding: "utf8" }).trim();
    for (const [destination, source] of entries) {
      if (commit === source.commit) continue;
      const latest = { ...source, commit };
      try {
        if (writeTreeOf(store, source) === writeTreeOf(store, latest)) continue;
      } catch ({ message }) {
        yield { destination, problem: message };
        continue;
      }
      yield { destination, source, latest, store };
    }
  }
}

const isReviewed = ([, { digest }]) => digest !== undefined;

const unchecked = (to, reason) => ({
  to,
  state: "could not be compared with its home",
  detail: `Not compared: ${to}: ${reason}`,
});

const behind = (to, source, latest) => ({
  to,
  state: "is behind its home and needs a review",
  detail: `Behind, not updated: ${sourceHeading(source, latest)}
Review the changed files, then record the commit and the new digest in ${MANIFEST}.`,
});

function reviewNotices(folder, reviewed, deadline) {
  const byRepository = Map.groupBy(reviewed, ([, { repository }]) => repository);
  return [...byRepository.values()].flatMap((sources) => {
    try {
      return Array.from(
        changedSources(folder, sources, deadline),
        ({ destination, source, latest, problem }) =>
          problem ? unchecked(destination, problem) : behind(destination, source, latest),
      );
    } catch ({ message }) {
      return sources.map(([to]) => unchecked(to, message));
    }
  });
}

export function update(
  root,
  {
    list = readSharedFiles(root),
    mayFetch = () => true,
    deadline = Date.now() + FETCH_TIMEOUT_MS,
  } = {},
) {
  const { contents, ...manifest } = list;
  const entries = new Map([
    [TOOL_FOLDER, "tool"],
    ...manifest.homes.map(({ to }, index) => [to, `homes[${index}]`]),
  ]);
  const sources = [...sourcesByFolder(manifest)].filter(([folder, { repository }]) =>
    mayFetch(repository, entries.get(folder)),
  );
  return inTemporaryFolder(path.join(root, UPDATE_PREFIX), (folder) => {
    const commits = new Map();
    const summary = [];
    const problems = [];
    let starter;
    const [reviewed, moving] = [sources.filter(isReviewed), sources.filter((s) => !isReviewed(s))];
    for (const change of changedSources(folder, moving, deadline)) {
      const { destination, source, latest, store, problem } = change;
      if (problem) {
        problems.push({ entry: entries.get(destination), message: `${destination}: ${problem}` });
        continue;
      }
      commits.set(destination, latest.commit);
      summary.push(sourceHeading(source, latest));
      if (destination === TOOL_FOLDER) starter = newStarter(root, store, source, latest.commit);
    }
    const files = [];
    if (commits.size) {
      replaceRecords(root, folder, withNewCommits(contents, manifest, commits), starter);
      files.push(MANIFEST, ...(starter ? [STARTER] : []));
    }
    const notices = reviewNotices(folder, reviewed, deadline).map(({ to, ...notice }) => ({
      entry: entries.get(to),
      ...notice,
    }));
    return { files, summary: summary.join("\n") || NO_CHANGES, problems, notices };
  });
}

function reportUpdate(root, list) {
  const { summary, problems, notices } = update(root, { list });
  const details = [
    ...notices.map(({ detail }) => detail),
    ...problems.map(({ message }) => message),
  ];
  const report = [summary, ...details].join("\n");
  if (problems.length > 0) throw new Error(report);
  return report;
}

const COMMANDS = {
  changes,
  update: (root, list) => [() => reportUpdate(root, list)],
  fetch: (root, { homes }) => homes.map((home) => () => fetchHome(root, home)),
  "check-files": (root, { homes }) => homes.map((home) => () => checkHome(root, home)),
  "check-commits": (root, manifest, earlier) => {
    const byRepository = Map.groupBy(sourcesByFolder(manifest), ([, { repository }]) => repository);
    return [
      () => checkStarter(root, manifest.tool),
      ...[...byRepository].map(
        ([repository, sources]) =>
          () =>
            checkCommits(root, repository, sources, earlier),
      ),
    ];
  },
};

export function run(root, [command = "fetch", ...rest], { earlierList } = {}) {
  if (command === "--help" && rest.length === 0) {
    process.stdout.write(USAGE);
    return ExitCode.OK;
  }
  if (!Object.hasOwn(COMMANDS, command) || rest.length !== (command === "changes" ? 1 : 0)) {
    process.stderr.write(USAGE);
    return ExitCode.WRONG_ARGUMENTS;
  }
  let exitCode = ExitCode.OK;
  const manifest = readSharedFiles(root);
  if (command === "check-commits") {
    rest.push(earlierList ? sourcesByFolder(readManifest(earlierList)) : new Map());
  }
  const report = (action) => {
    try {
      return action();
    } catch (error) {
      process.stderr.write(printable(`${error.message}\n`));
      exitCode = ExitCode.FAILED;
      return [];
    }
  };
  for (const step of report(() => COMMANDS[command](root, manifest, ...rest))) {
    report(() => process.stdout.write(printable(`${step()}\n`)));
  }
  return exitCode;
}

if (import.meta.main) process.exitCode = run(process.cwd(), process.argv.slice(2));
