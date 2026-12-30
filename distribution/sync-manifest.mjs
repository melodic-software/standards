#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  MANIFEST as SHARED_FILES,
  STARTER,
  update,
} from "../components/shared-files/fetch-shared-files.mjs";
import {
  INDEX_RELATIVE_PATH,
  lookupRetiredCopies,
  readDestPathsIndex,
} from "./dest-paths-index.mjs";
import {
  canonicalGitRoot,
  die,
  gitToplevel,
  isRegularMode,
  lstatOrNull,
  prefetchIndexEntries,
  readExactIndexEntries,
  realPath,
  runGit,
  SyncManifestError,
  trackedRegularMode,
} from "./sync-manifest-git.mjs";
import { pathsOverlap, resolveComponentFiles } from "./sync-manifest-overrides.mjs";
import {
  DEFAULT_MANIFEST,
  isSafeRepoPath,
  loadValidatedManifest as loadValidatedManifestFromRoot,
} from "./sync-manifest-validate.mjs";

const SCRIPT_DIR = realPath(path.dirname(fileURLToPath(import.meta.url)));
const SHARED_REPOSITORIES = new Set([
  "https://github.com/melodic-software/standards",
  "https://github.com/melodic-software/ci-workflows",
  "https://github.com/melodic-software/tools",
]);
const UPDATED_FILES = "STANDARDS_SYNC_SHARED_FILES";
const REMOVED_COPIES = "STANDARDS_SYNC_REMOVED_COPIES";
const KEPT_COPIES = "STANDARDS_SYNC_KEPT_COPIES";

export { SyncManifestError };

const USAGE = `Usage:
  sync-manifest.sh validate [--source-root DIR] [--manifest PATH]
  sync-manifest.sh matrix   [--source-root DIR] [--manifest PATH] [--targets CSV]
  sync-manifest.sh plan     [--source-root DIR] [--manifest PATH] [--targets CSV]
  sync-manifest.sh mappings   [--source-root DIR] [--manifest PATH] --target OWNER/REPO
  sync-manifest.sh dest-paths [--source-root DIR] [--manifest PATH] --target OWNER/REPO
  sync-manifest.sh retired-paths [--source-root DIR] [--manifest PATH] --target OWNER/REPO
  sync-manifest.sh apply      [--source-root DIR] [--manifest PATH] --target OWNER/REPO --target-root DIR

Commands:
  validate    Validate the schema, catalog, sources, and adoption graph.
  matrix      Emit only the filtered GitHub Actions matrix JSON.
  plan        Print the filtered, human-readable dry-run plan.
  mappings    Print one target's managed mappings and shared file updates for its pull request.
  dest-paths  Print one managed destination path per line for machine use.
              Unknown targets exit 0 with no output (reusable PR-check no-op).
  retired-paths
              Print one path per line that the sync once wrote to one target and
              no longer manages. Unknown targets exit 0 with no output.
  apply       Copy one target's managed components, reproduce Git modes, and
              delete each retired copy that the target has not changed.
  update-shared-files
              Record the newest commits in the target's root ${SHARED_FILES}.

PATH is relative to source-root. --targets is a comma-separated exact
allowlist; empty selects every target in manifest order.
`;

function usage(stream) {
  stream.write(USAGE);
}

function trim(value) {
  return value.replace(/^[ \t\n\v\f\r]+/, "").replace(/[ \t\n\v\f\r]+$/, "");
}

export function loadValidatedManifest({
  sourceRoot = gitToplevel(SCRIPT_DIR) ?? "",
  manifest = DEFAULT_MANIFEST,
} = {}) {
  return loadValidatedManifestFromRoot({ sourceRoot, manifest });
}

function selectTargets(validated, filter) {
  if (!filter) return [...validated.targetNames];
  const requested = new Set();
  for (const rawToken of filter.split(",")) {
    const token = trim(rawToken);
    if (!token) die("targets filter contains an empty repository name");
    if (!validated.targetExists.has(token)) {
      die(`targets filter names unknown manifest target '${token}'`);
    }
    if (requested.has(token)) die(`targets filter contains duplicate '${token}'`);
    requested.add(token);
  }
  return validated.targetNames.filter((target) => requested.has(target));
}

function emitMatrix(validated, selected) {
  const rows = selected.map((target) => {
    const [owner, repo] = target.split("/");
    return `{"repo":"${target}","repo_owner":"${owner}","repo_name":"${repo}","automerge":${validated.automergeByTarget.get(target)}}`;
  });
  process.stdout.write(`{"include":[${rows.join(",")}]}\n`);
}

export function resolveManagedFiles(validated, target, component) {
  return resolveComponentFiles(
    target,
    component,
    validated.filesByComponent,
    validated.destOverridesByTarget,
  );
}

function sortedUnique(paths) {
  return [...new Set(paths)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function managedDestPaths(validated, target) {
  if (!validated.targetExists.has(target)) return [];
  const destinations = validated.managedByTarget
    .get(target)
    .flatMap((component) => resolveManagedFiles(validated, target, component))
    .map(([, destination]) => destination);
  return sortedUnique(destinations);
}

function emitManagedMappings(validated, target) {
  for (const component of validated.managedByTarget.get(target)) {
    for (const [source, destination] of resolveManagedFiles(validated, target, component)) {
      const mode = validated.sourceModes.get(source);
      process.stdout.write(
        `- **${component}**: \`${source}\` → \`${destination}\` (mode \`${mode}\`)\n`,
      );
    }
  }
  const updated = process.env[UPDATED_FILES]?.split(",");
  if (updated?.includes(SHARED_FILES)) {
    const starter = updated.includes(STARTER) ? ` and refreshes \`${STARTER}\`` : "";
    process.stdout.write(`\nAlso updates the recorded commits in \`${SHARED_FILES}\`${starter}.\n`);
  }
  const removed = process.env[REMOVED_COPIES]?.split(",") ?? [];
  if (removed.length > 0) {
    const list = removed.map((file) => `- \`${file}\`\n`).join("");
    process.stdout.write(
      `\nRemoves copies that standards no longer sends:\n\n${list}\nIf a check fails because a file is missing, point its reader at the original first. The copy stays on the default branch until this pull request merges.\n`,
    );
  }
  const kept = process.env[KEPT_COPIES]?.split(",") ?? [];
  if (kept.length > 0) process.stdout.write(`\n${describeKeptCopies(kept)}`);
}

function describeKeptCopies(files) {
  const list = files.map((file) => `- \`${file}\`\n`).join("");
  return `Copies that standards no longer sends, kept because the target repository changed them:\n\n${list}\nFor each one, point its readers at the original and delete it. If the repository needs its own version, record the component under \`locally-owned\` in \`distribution/sync-manifest.yml\` of standards; then this note stops.\n`;
}

function emitManagedDestPaths(validated, target) {
  for (const destination of managedDestPaths(validated, target)) {
    process.stdout.write(`${destination}\n`);
  }
}

function readRetiredCopies(validated, target) {
  const { sourceRoot } = validated;
  if (!lstatOrNull(path.join(sourceRoot, INDEX_RELATIVE_PATH))) return [];
  trackedRegularMode(sourceRoot, INDEX_RELATIVE_PATH, "destination index");
  let retired;
  try {
    retired = lookupRetiredCopies(readDestPathsIndex(sourceRoot), target);
  } catch (error) {
    die(error.message);
  }
  const managed = managedDestPaths(validated, target);
  for (const { destination } of retired) {
    if (!isSafeRepoPath(destination)) die(`unsafe retired path '${destination}'`);
    const current = managed.find((file) => pathsOverlap(file, destination));
    if (current)
      die(
        `retired path '${destination}' overlaps current destination '${current}'. Run: node distribution/dest-paths.mjs write`,
      );
  }
  return retired;
}

function emitPlan(validated, selected) {
  process.stdout.write("Distribution plan:\n");
  process.stdout.write(
    `  Check ${SHARED_FILES} at each repository root and update commits only for changed files.\n`,
  );
  for (const target of selected) {
    process.stdout.write(`## ${target}\n`);
    process.stdout.write(`  automerge: ${validated.automergeByTarget.get(target)}\n`);
    for (const component of validated.managedByTarget.get(target)) {
      process.stdout.write(`  managed ${component}:\n`);
      for (const [source, destination] of resolveManagedFiles(validated, target, component)) {
        const mode = validated.sourceModes.get(source);
        process.stdout.write(`    ${mode} ${source} -> ${destination}\n`);
      }
    }
    for (const component of validated.localByTarget.get(target)) {
      process.stdout.write(`  locally-owned ${component} (not modified)\n`);
    }
  }
}

function verifyTargetIdentity(targetRoot, expected) {
  const result = runGit(["-C", targetRoot, "remote", "get-url", "--all", "origin"]);
  if (result.error || result.status !== 0) {
    die(`target checkout has no readable origin remote: ${expected}`);
  }
  const urls = result.stdout.split("\n").filter((line) => line !== "");
  if (urls.length !== 1) {
    die(`target checkout must have exactly one origin URL: ${expected}`);
  }
  const url = urls[0];
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/?$/.exec(url) ??
    /^git@github\.com:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(url) ??
    /^ssh:\/\/git@github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(url);
  if (!match) die(`target origin is not an approved GitHub repository URL: ${url}`);
  const identity = `${match[1]}/${match[2]}`.replace(/\.git$/, "");
  if (identity.toLowerCase() !== expected) {
    die(`target origin identifies '${identity}', expected '${expected}'`);
  }
}

function parentPrefixes(destination) {
  const segments = destination.split("/").slice(0, -1);
  return segments.map((_, i) => segments.slice(0, i + 1).join("/"));
}

function preflightParents(targetRoot, destination) {
  for (const prefix of parentPrefixes(destination)) {
    const stat = lstatOrNull(path.join(targetRoot, prefix));
    if (stat?.isSymbolicLink()) {
      die(`destination parent is a symlink: ${prefix}`);
    }
    if (stat && !stat.isDirectory()) {
      die(`destination parent is not a directory: ${prefix}`);
    }
    const entries = readExactIndexEntries(targetRoot, prefix);
    if (entries.length !== 0) {
      die(`destination parent is a tracked non-directory entry: ${prefix}`);
    }
  }
}

function preflightDestination(targetRoot, destination) {
  preflightParents(targetRoot, destination);
  const stat = lstatOrNull(path.join(targetRoot, destination));
  if (stat?.isSymbolicLink()) die(`destination is a symlink: ${destination}`);
  const entries = readExactIndexEntries(targetRoot, destination);
  if (entries.length > 1) {
    die(`destination has multiple Git index entries: ${destination}`);
  }
  if (stat) {
    if (!stat.isFile()) {
      die(`destination exists but is not a regular file: ${destination}`);
    }
    if (entries.length !== 1) {
      die(`refusing to overwrite untracked destination: ${destination}`);
    }
    const [mode, , stage] = entries[0];
    if (stage !== "0" || !isRegularMode(mode)) {
      die(`existing destination is not a tracked stage-0 regular file: ${destination}`);
    }
  } else if (entries.length !== 0) {
    die(`tracked destination is missing from the worktree: ${destination}`);
  }
}

function isUnchangedCopy(targetRoot, { destination, versions }) {
  const [mode, blob, stage] = readExactIndexEntries(targetRoot, destination)[0];
  if (stage !== "0" || !isRegularMode(mode) || !versions.includes(blob)) return false;
  if (!lstatOrNull(path.join(targetRoot, destination))?.isFile()) {
    die(`retired copy is not a regular file in the worktree: ${destination}`);
  }
  return true;
}

function reportForPullRequest(name, files, target) {
  if (files.length === 0 || !process.env.GITHUB_ENV) return;
  try {
    fs.appendFileSync(process.env.GITHUB_ENV, `${name}=${files.join(",")}\n`);
  } catch {
    process.stderr.write(
      `::warning::${target} could not list ${files.join(", ")} in the pull request text. Check the changed files.\n`,
    );
  }
}

function updateSharedFiles(targetRoot, target) {
  if (!lstatOrNull(path.join(targetRoot, SHARED_FILES))) return;
  const warn = (message) => process.stderr.write(`::warning::${target} ${message}\n`);
  const mayFetch = (repository, entry) => {
    if (SHARED_REPOSITORIES.has(repository)) return true;
    warn(
      `skipped ${entry} in ${SHARED_FILES}. Its repository is outside the sync allowlist. Update it by hand.`,
    );
    return false;
  };
  let files;
  try {
    preflightDestination(targetRoot, SHARED_FILES);
    preflightDestination(targetRoot, STARTER);
    const updated = update(targetRoot, { mayFetch });
    files = updated.files;
    for (const { entry } of updated.problems) {
      warn(
        `did not update ${entry} in ${SHARED_FILES}. Its repository no longer has a listed path. Run 'node ${STARTER} update' there to see which.`,
      );
    }
    for (const { entry, state } of updated.notices) {
      warn(`${entry} in ${SHARED_FILES} ${state}. Run 'node ${STARTER} update' there for details.`);
    }
  } catch {
    warn(
      `could not update ${SHARED_FILES}. Check the root files, recorded commits and read access, then retry the sync.`,
    );
    return;
  }
  for (const file of files) process.stdout.write(`updated ${file}\n`);
  reportForPullRequest(UPDATED_FILES, files, target);
}

function applyTarget(validated, target, targetRootRequested) {
  const { sourceRoot } = validated;
  const targetRoot = canonicalGitRoot(targetRootRequested);
  verifyTargetIdentity(targetRoot, target);
  const components = validated.managedByTarget.get(target);

  const mappings = components.flatMap((component) =>
    resolveManagedFiles(validated, target, component),
  );
  const retired = readRetiredCopies(validated, target);
  const indexPaths = [
    ...new Set([
      ...mappings.flatMap(([, destination]) => [...parentPrefixes(destination), destination]),
      ...retired.map(({ destination }) => destination),
    ]),
  ];
  if (!prefetchIndexEntries(targetRoot, indexPaths)) {
    die(`could not inspect Git index path: ${indexPaths[0]}`);
  }
  for (const [, destination] of mappings) preflightDestination(targetRoot, destination);
  const copies = retired.filter(
    ({ destination }) => readExactIndexEntries(targetRoot, destination).length > 0,
  );
  const removed = copies
    .filter((copy) => isUnchangedCopy(targetRoot, copy))
    .map(({ destination }) => destination);
  const kept = copies
    .map(({ destination }) => destination)
    .filter((destination) => !removed.includes(destination));
  for (const [source, destination] of mappings) {
    const mode = validated.sourceModes.get(source);
    const destinationAbs = path.join(targetRoot, destination);
    fs.mkdirSync(path.dirname(destinationAbs), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, source), destinationAbs);
    if (mode === "100644") fs.chmodSync(destinationAbs, 0o644);
    else if (mode === "100755") fs.chmodSync(destinationAbs, 0o755);
    else die(`internal error: unsupported validated mode '${mode}'`);
    process.stdout.write(`synced ${source} -> ${destination} (${mode})\n`);
  }
  for (const file of removed) {
    fs.unlinkSync(path.join(targetRoot, file));
    process.stdout.write(`removed retired copy ${file}\n`);
  }
  reportForPullRequest(REMOVED_COPIES, removed, target);
  for (const file of kept) process.stdout.write(`kept ${file}: this repository changed it\n`);
  reportForPullRequest(KEPT_COPIES, kept, target);
  if (kept.length > 0 && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, describeKeptCopies(kept));
  }
}

const optionList = new Intl.ListFormat("en", { type: "disjunction" });

const COMMANDS = {
  validate: {
    rejects: ["--targets", "--target", "--target-root"],
    requires: {},
    run({ validated }) {
      process.stdout.write(
        `Manifest valid: ${validated.componentNames.length} components, ${validated.targetNames.length} targets\n`,
      );
    },
  },
  matrix: {
    rejects: ["--target", "--target-root"],
    requires: {},
    run({ validated, targetsFilter }) {
      emitMatrix(validated, selectTargets(validated, targetsFilter));
    },
  },
  plan: {
    rejects: ["--target", "--target-root"],
    requires: {},
    run({ validated, targetsFilter }) {
      emitPlan(validated, selectTargets(validated, targetsFilter));
    },
  },
  mappings: {
    rejects: ["--targets", "--target-root"],
    requires: { "--target": "OWNER/REPO" },
    run({ validated, target }) {
      if (!validated.targetExists.has(target)) die(`unknown manifest target '${target}'`);
      emitManagedMappings(validated, target);
    },
  },
  "dest-paths": {
    rejects: ["--targets", "--target-root"],
    requires: { "--target": "OWNER/REPO" },
    run({ validated, target }) {
      if (validated.targetExists.has(target)) emitManagedDestPaths(validated, target);
    },
  },
  "retired-paths": {
    rejects: ["--targets", "--target-root"],
    requires: { "--target": "OWNER/REPO" },
    run({ validated, target }) {
      if (!validated.targetExists.has(target)) return;
      for (const { destination } of readRetiredCopies(validated, target)) {
        process.stdout.write(`${destination}\n`);
      }
    },
  },
  apply: {
    rejects: ["--targets"],
    requires: { "--target": "OWNER/REPO", "--target-root": "DIR" },
    run({ validated, target, targetRoot }) {
      if (!validated.targetExists.has(target)) die(`unknown manifest target '${target}'`);
      applyTarget(validated, target, targetRoot);
    },
  },
  "update-shared-files": {
    rejects: ["--targets"],
    requires: { "--target": "OWNER/REPO", "--target-root": "DIR" },
    run({ validated, target, targetRoot }) {
      if (!validated.targetExists.has(target)) die(`unknown manifest target '${target}'`);
      const checkout = canonicalGitRoot(targetRoot);
      verifyTargetIdentity(checkout, target);
      updateSharedFiles(checkout, target);
    },
  },
};

function readCommand(argv) {
  if (argv.length === 0) {
    usage(process.stderr);
    process.exit(2);
  }
  const command = argv.shift() ?? "";
  if (command === "-h" || command === "--help") {
    usage(process.stdout);
    process.exit(0);
  }
  if (!Object.hasOwn(COMMANDS, command)) {
    usage(process.stderr);
    die(`unknown command '${command}'`);
  }
  return command;
}

function readOptions(argv) {
  const options = {
    "--source-root": gitToplevel(SCRIPT_DIR) ?? "",
    "--manifest": DEFAULT_MANIFEST,
    "--targets": "",
    "--target": "",
    "--target-root": "",
  };
  while (argv.length > 0) {
    const argument = argv.shift() ?? "";
    if (Object.hasOwn(options, argument)) {
      if (argv.length < 1) die(`${argument} requires a value`);
      options[argument] = argv.shift() ?? "";
    } else if (argument === "-h" || argument === "--help") {
      usage(process.stdout);
      process.exit(0);
    } else {
      die(`unknown argument '${argument}'`);
    }
  }
  return options;
}

function main(rawArgv = process.argv.slice(2)) {
  const argv = [...rawArgv];
  const command = readCommand(argv);
  const { rejects, requires, run } = COMMANDS[command];
  const options = readOptions(argv);
  for (const option of rejects) {
    if (options[option]) die(`${command} does not accept ${optionList.format(rejects)}`);
  }
  for (const [option, value] of Object.entries(requires)) {
    if (!options[option]) die(`${command} requires ${option} ${value}`);
  }

  const validated = loadValidatedManifest({
    sourceRoot: options["--source-root"],
    manifest: options["--manifest"],
  });
  run({
    validated,
    targetsFilter: options["--targets"],
    target: options["--target"],
    targetRoot: options["--target-root"],
  });
}

export function runSyncManifestCli(argv = process.argv.slice(2)) {
  try {
    main(argv);
  } catch (error) {
    if (error instanceof SyncManifestError) {
      process.stderr.write(`error: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realPath(process.argv[1])).href) {
  runSyncManifestCli();
}
