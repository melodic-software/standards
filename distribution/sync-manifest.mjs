#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parseAllDocuments } from "yaml";

import {
  canonicalGitRoot,
  die,
  gitToplevel,
  isRegularMode,
  lstatOrNull,
  prefetchIndexEntries,
  prefetchWorktreeHashes,
  readExactIndexEntries,
  realPath,
  requireCommand,
  resetIndexCache,
  runGit,
  SyncManifestError,
  trackedRegularMode,
} from "./sync-manifest-git.mjs";
import {
  parseTargetDestOverrides,
  pathsOverlap,
  resolveComponentFiles,
  validateTargetEffectiveDestinations,
} from "./sync-manifest-overrides.mjs";
import { assertSortedUnique, createYamlReader, validateRecordKeys } from "./sync-manifest-yaml.mjs";

const DEFAULT_MANIFEST = "distribution/sync-manifest.yml";
const SCRIPT_DIR = realPath(path.dirname(fileURLToPath(import.meta.url)));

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
  mappings    Print Markdown bullets for one target's managed mappings.
  dest-paths  Print one managed destination path per line for machine use.
              Unknown targets exit 0 with no output (reusable PR-check no-op).
  retired-paths
              Print one previous destination path per line that apply deletes
              for one target. Unknown targets exit 0 with no output.
  apply       Copy one target's managed components, reproduce Git modes, and
              delete each managed component's tracked previous destinations.

PATH is relative to source-root. --targets is a comma-separated exact
allowlist; empty selects every target in manifest order.
`;

function usage(stream) {
  stream.write(USAGE);
}

function trim(value) {
  return value.replace(/^[ \t\n\v\f\r]+/, "").replace(/[ \t\n\v\f\r]+$/, "");
}

function isSafeRepoPath(p) {
  if (!p) return false;
  return p
    .split("/")
    .every(
      (segment) =>
        /^[A-Za-z0-9._-]+$/.test(segment) &&
        segment !== "." &&
        segment !== ".." &&
        segment.toLowerCase() !== ".git",
    );
}

function validateManifest(sourceRoot, manifest, manifestAbs) {
  const shape = lstatOrNull(manifestAbs);
  if (!shape?.isFile() || shape.isSymbolicLink()) {
    die(`manifest must exist as a non-symlink regular worktree file: ${manifest}`);
  }

  const manifestSource = fs.readFileSync(manifestAbs, "utf8");
  const docs = parseAllDocuments(manifestSource, {
    version: "1.2",
    schema: "core",
    merge: false,
    uniqueKeys: false,
  });
  const parseErrors = docs.flatMap((doc) => doc.errors);
  if (docs.length !== 1 || parseErrors.length > 0) {
    die("manifest must be valid, single-document YAML");
  }
  const manifestDoc = docs[0];
  const yaml = createYamlReader(manifestSource, manifestDoc);
  const {
    checkRecordShell,
    deref,
    findMapValue,
    hasDuplicateMapKey,
    isMapShaped,
    locallyOwnedComponents,
    mapHasKey,
    mapKeyValues,
    rawScalarText,
    scalarKeyString,
    sourceDestinationRows,
    stringSeq,
    tagOf,
  } = yaml;

  const componentNames = [];
  const targetNames = [];
  const componentExists = new Set();
  const targetExists = new Set();
  const filesByComponent = new Map();
  const previousByComponent = new Map();
  const sourceModes = new Map();
  const requiresByComponent = new Map();
  const managedByTarget = new Map();
  const localByTarget = new Map();
  const automergeByTarget = new Map();
  const destOverridesByTarget = new Map();

  const root = deref(manifestDoc.contents);
  if (!isMapShaped(root)) die("manifest root must be a mapping");
  if (hasDuplicateMapKey(root)) die("manifest contains a duplicate mapping key");

  const rootKeys = ["version", "components", "targets"];
  for (const item of root.items) {
    const key = scalarKeyString(item.key);
    if (!rootKeys.includes(key)) die(`manifest root contains unknown key '${key}'`);
  }
  for (const key of rootKeys) {
    if (!mapHasKey(root, key)) die(`manifest root is missing '${key}'`);
  }
  const versionNode = deref(findMapValue(root, "version"));
  if (tagOf(versionNode) !== "!!int" || versionNode.value !== 2) {
    die("manifest version must be the integer 2");
  }
  const componentsNode = deref(findMapValue(root, "components"));
  if (!isMapShaped(componentsNode) || componentsNode.items.length === 0) {
    die("components must be a non-empty mapping");
  }
  const targetsNode = deref(findMapValue(root, "targets"));
  if (!isMapShaped(targetsNode) || targetsNode.items.length === 0) {
    die("targets must be a non-empty mapping");
  }
  componentNames.push(...mapKeyValues("component names", componentsNode));
  targetNames.push(...mapKeyValues("target names", targetsNode));

  assertSortedUnique("component names", componentNames);
  for (const component of componentNames) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(component)) {
      die(`invalid component name '${component}' (expected lowercase kebab-case)`);
    }
    componentExists.add(component);
  }

  const destinationOwner = new Map();
  for (const item of componentsNode.items) {
    const component = deref(item.key).value;
    const { node, keys } = checkRecordShell("component", component, item.value);
    validateRecordKeys(
      `component '${component}'`,
      "files",
      ["previous-destinations", "requires"],
      keys,
    );

    const filesNode = deref(findMapValue(node, "files"));
    if (!isMapShaped(filesNode) || filesNode.items.length === 0) {
      die(`component '${component}' files must be a non-empty mapping`);
    }
    const fileRows = sourceDestinationRows(`component '${component}'`, "file ", filesNode);
    for (const [source, destination] of fileRows) {
      if (!isSafeRepoPath(source)) {
        die(`component '${component}' has unsafe source path '${source}'`);
      }
      if (!isSafeRepoPath(destination)) {
        die(`component '${component}' has unsafe destination path '${destination}'`);
      }
      if (destinationOwner.has(destination)) {
        die(
          `destination '${destination}' is owned by both '${destinationOwner.get(destination)}' and '${component}'`,
        );
      }
      for (const [existing, owner] of destinationOwner) {
        if (pathsOverlap(destination, existing)) {
          die(
            `destination '${destination}' in '${component}' has a file/directory conflict with '${existing}' in '${owner}'`,
          );
        }
      }
      destinationOwner.set(destination, component);
    }
    filesByComponent.set(component, fileRows);

    let previous = [];
    if (keys.includes("previous-destinations")) {
      previous = stringSeq(
        findMapValue(node, "previous-destinations"),
        `component '${component}' previous-destinations must be a non-empty sequence when present`,
        `component '${component}' previous-destinations entries`,
        `component '${component}' previous-destinations`,
      );
      for (const previousPath of previous) {
        if (!isSafeRepoPath(previousPath)) {
          die(`component '${component}' has unsafe previous destination '${previousPath}'`);
        }
      }
    }
    previousByComponent.set(component, previous);

    let dependencies = [];
    if (keys.includes("requires")) {
      dependencies = stringSeq(
        findMapValue(node, "requires"),
        `component '${component}' requires must be a non-empty sequence`,
        `component '${component}' dependencies`,
        `component '${component}' dependencies`,
      );
      for (const dependency of dependencies) {
        if (!componentExists.has(dependency)) {
          die(`component '${component}' requires unknown component '${dependency}'`);
        }
        if (dependency === component) {
          die(`component '${component}' may not require itself`);
        }
      }
    }
    requiresByComponent.set(component, dependencies);
  }

  const previousOwner = new Map();
  for (const component of componentNames) {
    for (const previousPath of previousByComponent.get(component)) {
      if (previousOwner.has(previousPath)) {
        die(
          `previous destination '${previousPath}' is listed by both '${previousOwner.get(previousPath)}' and '${component}'`,
        );
      }
      previousOwner.set(previousPath, component);
      for (const [destination, owner] of destinationOwner) {
        if (pathsOverlap(destination, previousPath)) {
          die(
            `previous destination '${previousPath}' in '${component}' overlaps current destination '${destination}' in '${owner}'`,
          );
        }
      }
    }
  }

  const uniqueSources = [
    ...new Set(
      componentNames.flatMap((component) =>
        filesByComponent.get(component).map(([source]) => source),
      ),
    ),
  ];
  if (!prefetchIndexEntries(sourceRoot, [manifest, ...uniqueSources])) {
    die(`could not inspect Git index path: ${manifest}`);
  }
  const hashPaths = [manifest];
  for (const source of uniqueSources) {
    const stat = lstatOrNull(path.join(sourceRoot, source));
    if (stat?.isFile() && !stat.isSymbolicLink()) hashPaths.push(source);
  }
  if (!prefetchWorktreeHashes(sourceRoot, hashPaths)) {
    die(`could not hash manifest worktree file: ${manifest}`);
  }
  trackedRegularMode(sourceRoot, manifest, "manifest");
  for (const component of componentNames) {
    for (const [source] of filesByComponent.get(component)) {
      const mode = trackedRegularMode(sourceRoot, source, `component '${component}' source`);
      sourceModes.set(source, mode);
    }
  }

  const visitState = new Map();
  const visitPath = [];
  const visitComponent = (component) => {
    const state = visitState.get(component);
    if (state === "done") return;
    if (state === "visiting") {
      die(`component dependency cycle: ${visitPath.join(" ")} -> ${component}`);
    }
    visitState.set(component, "visiting");
    visitPath.push(component);
    for (const dependency of requiresByComponent.get(component)) {
      visitComponent(dependency);
    }
    visitPath.pop();
    visitState.set(component, "done");
  };
  for (const component of componentNames) visitComponent(component);

  assertSortedUnique("target names", targetNames);
  for (const target of targetNames) {
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/.test(target)) {
      die(`invalid target repository '${target}' (expected lowercase owner/repo)`);
    }
    targetExists.add(target);
  }

  for (const item of targetsNode.items) {
    const target = deref(item.key).value;
    const { node, keys } = checkRecordShell("target", target, item.value);
    validateRecordKeys(
      `target '${target}'`,
      "managed",
      ["locally-owned", "automerge", "dest-overrides"],
      keys,
    );

    const managed = stringSeq(
      findMapValue(node, "managed"),
      `target '${target}' managed must be a non-empty sequence`,
      `target '${target}' managed entries`,
      `target '${target}' managed components`,
    );

    let locallyOwned = [];
    if (keys.includes("locally-owned")) {
      locallyOwned = locallyOwnedComponents(target, findMapValue(node, "locally-owned"));
    }

    let automergeValue = "true";
    if (keys.includes("automerge")) {
      const automergeNode = deref(findMapValue(node, "automerge"));
      if (tagOf(automergeNode) !== "!!bool") {
        die(`target '${target}' automerge must be a boolean`);
      }
      const raw = rawScalarText(automergeNode);
      if (raw !== "true" && raw !== "false") {
        die(`target '${target}' automerge must be the literal true or false`);
      }
      automergeValue = raw;
    }
    automergeByTarget.set(target, automergeValue);

    const selected = new Set();
    for (const component of managed) {
      if (!componentExists.has(component)) {
        die(`target '${target}' manages unknown component '${component}'`);
      }
      selected.add(component);
    }
    for (const component of locallyOwned) {
      if (!componentExists.has(component)) {
        die(`target '${target}' locally owns unknown component '${component}'`);
      }
      if (selected.has(component)) {
        die(`target '${target}' lists '${component}' as both managed and locally-owned`);
      }
      selected.add(component);
    }
    managedByTarget.set(target, managed);
    localByTarget.set(target, locallyOwned);

    if (keys.includes("dest-overrides")) {
      destOverridesByTarget.set(
        target,
        parseTargetDestOverrides({
          target,
          overridesNode: findMapValue(node, "dest-overrides"),
          managedComponents: managed,
          componentExists,
          filesByComponent,
          helpers: {
            assertSortedUnique,
            deref,
            isMapShaped,
            isSafeRepoPath,
            mapKeyValues,
            sourceDestinationRows,
            tagOf,
          },
        }),
      );
    }

    validateTargetEffectiveDestinations({
      target,
      managedComponents: managed,
      locallyOwnedComponents: locallyOwned,
      filesByComponent,
      previousByComponent,
      destOverridesByTarget,
    });

    for (const component of managed) {
      for (const dependency of requiresByComponent.get(component)) {
        if (!selected.has(dependency)) {
          die(
            `target '${target}' manages '${component}' but does not select required '${dependency}'`,
          );
        }
      }
    }
  }

  const reachable = new Set();
  const reachableQueue = targetNames.flatMap((target) => [
    ...managedByTarget.get(target),
    ...localByTarget.get(target),
  ]);
  while (reachableQueue.length > 0) {
    const component = reachableQueue.pop();
    if (reachable.has(component)) continue;
    reachable.add(component);
    reachableQueue.push(...requiresByComponent.get(component));
  }
  for (const component of componentNames) {
    if (!reachable.has(component)) {
      die(
        `component '${component}' is referenced by no target, directly or through a selected component's dependency closure`,
      );
    }
  }

  return Object.freeze({
    sourceRoot,
    manifest,
    componentNames: Object.freeze(componentNames),
    targetNames: Object.freeze(targetNames),
    componentExists,
    targetExists,
    filesByComponent,
    previousByComponent,
    sourceModes,
    requiresByComponent,
    managedByTarget,
    localByTarget,
    automergeByTarget,
    destOverridesByTarget,
  });
}

export function loadValidatedManifest({
  sourceRoot = gitToplevel(SCRIPT_DIR) ?? "",
  manifest = DEFAULT_MANIFEST,
} = {}) {
  requireCommand("git");
  resetIndexCache();
  const canonicalRoot = canonicalGitRoot(sourceRoot);
  if (!isSafeRepoPath(manifest)) die(`unsafe manifest path '${manifest}'`);
  const manifestAbs = path.join(canonicalRoot, manifest);
  return validateManifest(canonicalRoot, manifest, manifestAbs);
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
}

function emitManagedDestPaths(validated, target) {
  for (const destination of managedDestPaths(validated, target)) {
    process.stdout.write(`${destination}\n`);
  }
}

export function retiredPathsForTarget(validated, target) {
  if (!validated.targetExists.has(target)) return [];
  return sortedUnique(
    validated.managedByTarget.get(target).flatMap((c) => validated.previousByComponent.get(c)),
  );
}

function emitPlan(validated, selected) {
  process.stdout.write("Distribution plan:\n");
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

function preflightDestination(targetRoot, destination) {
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

function retiredPathPresent(targetRoot, retired) {
  const stat = lstatOrNull(path.join(targetRoot, retired));
  const entries = readExactIndexEntries(targetRoot, retired);
  if (!stat && entries.length === 0) return false;
  if (stat?.isSymbolicLink()) die(`previous destination is a symlink: ${retired}`);
  if (!stat) die(`tracked previous destination is missing from the worktree: ${retired}`);
  if (!stat.isFile()) die(`previous destination is not a regular file: ${retired}`);
  if (entries.length !== 1) {
    die(`refusing to delete untracked previous destination: ${retired}`);
  }
  const [mode, , stage] = entries[0];
  if (stage !== "0" || !isRegularMode(mode)) {
    die(`previous destination is not a tracked stage-0 regular file: ${retired}`);
  }
  return true;
}

function applyTarget(validated, target, targetRootRequested) {
  const { sourceRoot } = validated;
  const targetRoot = canonicalGitRoot(targetRootRequested);
  verifyTargetIdentity(targetRoot, target);
  const components = validated.managedByTarget.get(target);

  const mappings = components.flatMap((component) =>
    resolveManagedFiles(validated, target, component),
  );
  const retired = retiredPathsForTarget(validated, target);
  const indexPaths = [
    ...new Set([
      ...mappings.flatMap(([, destination]) => [...parentPrefixes(destination), destination]),
      ...retired,
    ]),
  ];
  if (!prefetchIndexEntries(targetRoot, indexPaths)) {
    die(`could not inspect Git index path: ${indexPaths[0]}`);
  }
  for (const [, destination] of mappings) preflightDestination(targetRoot, destination);
  const toDelete = retired.filter((p) => retiredPathPresent(targetRoot, p));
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
  for (const retiredPath of toDelete) {
    fs.unlinkSync(path.join(targetRoot, retiredPath));
    process.stdout.write(`removed previous destination ${retiredPath}\n`);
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
      for (const retired of retiredPathsForTarget(validated, target)) {
        process.stdout.write(`${retired}\n`);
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
};

function main(rawArgv = process.argv.slice(2)) {
  const argv = [...rawArgv];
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
  const { rejects, requires, run } = COMMANDS[command];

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
  const manifest = options["--manifest"];

  for (const option of rejects) {
    if (options[option]) die(`${command} does not accept ${optionList.format(rejects)}`);
  }
  for (const [option, value] of Object.entries(requires)) {
    if (!options[option]) die(`${command} requires ${option} ${value}`);
  }

  const validated = loadValidatedManifest({
    sourceRoot: options["--source-root"],
    manifest,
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
