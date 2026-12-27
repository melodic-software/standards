import fs from "node:fs";
import path from "node:path";

import { parseAllDocuments } from "yaml";

import {
  canonicalGitRoot,
  die,
  lstatOrNull,
  prefetchIndexEntries,
  prefetchWorktreeHashes,
  requireCommand,
  resetIndexCache,
  trackedRegularMode,
} from "./sync-manifest-git.mjs";
import {
  parseTargetDestOverrides,
  pathsOverlap,
  validateTargetEffectiveDestinations,
} from "./sync-manifest-overrides.mjs";
import { assertSortedUnique, createYamlReader, validateRecordKeys } from "./sync-manifest-yaml.mjs";

export const DEFAULT_MANIFEST = "distribution/sync-manifest.yml";

const ROOT_KEYS = ["version", "components", "targets"];
const COMPONENT_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TARGET_REPO_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+$/;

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

function readSingleYamlDocument(manifest, manifestAbs) {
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
  return { manifestSource, manifestDoc: docs[0] };
}

function requireNonEmptyMapping(root, key, yaml) {
  const section = yaml.deref(yaml.findMapValue(root, key));
  if (!yaml.isMapShaped(section) || section.items.length === 0) {
    die(`${key} must be a non-empty mapping`);
  }
  return section;
}

function parseManifestRoot(manifest, manifestAbs) {
  const { manifestSource, manifestDoc } = readSingleYamlDocument(manifest, manifestAbs);
  const yaml = createYamlReader(manifestSource, manifestDoc);
  const root = yaml.deref(manifestDoc.contents);
  if (!yaml.isMapShaped(root)) die("manifest root must be a mapping");
  if (yaml.hasDuplicateMapKey(root)) die("manifest contains a duplicate mapping key");

  for (const item of root.items) {
    const key = yaml.scalarKeyString(item.key);
    if (!ROOT_KEYS.includes(key)) die(`manifest root contains unknown key '${key}'`);
  }
  for (const key of ROOT_KEYS) {
    if (!yaml.mapHasKey(root, key)) die(`manifest root is missing '${key}'`);
  }
  const versionNode = yaml.deref(yaml.findMapValue(root, "version"));
  if (yaml.tagOf(versionNode) !== "!!int" || versionNode.value !== 2) {
    die("manifest version must be the integer 2");
  }
  const componentsNode = requireNonEmptyMapping(root, "components", yaml);
  const targetsNode = requireNonEmptyMapping(root, "targets", yaml);
  return { yaml, componentsNode, targetsNode };
}

function registerComponentFiles(component, filesNode, yaml, destinationOwner) {
  if (!yaml.isMapShaped(filesNode) || filesNode.items.length === 0) {
    die(`component '${component}' files must be a non-empty mapping`);
  }
  const fileRows = yaml.sourceDestinationRows(`component '${component}'`, "file ", filesNode);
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
  return fileRows;
}

function parseComponentPrevious(component, node, keys, yaml) {
  if (!keys.includes("previous-destinations")) return [];
  const previous = yaml.stringSeq(
    yaml.findMapValue(node, "previous-destinations"),
    `component '${component}' previous-destinations must be a non-empty sequence when present`,
    `component '${component}' previous-destinations entries`,
    `component '${component}' previous-destinations`,
  );
  for (const previousPath of previous) {
    if (!isSafeRepoPath(previousPath)) {
      die(`component '${component}' has unsafe previous destination '${previousPath}'`);
    }
  }
  return previous;
}

function parseComponentRequires(component, node, keys, yaml, componentExists) {
  if (!keys.includes("requires")) return [];
  const dependencies = yaml.stringSeq(
    yaml.findMapValue(node, "requires"),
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
  return dependencies;
}

function validateComponents(componentsNode, yaml) {
  const componentNames = yaml.mapKeyValues("component names", componentsNode);
  const componentExists = new Set();
  assertSortedUnique("component names", componentNames);
  for (const component of componentNames) {
    if (!COMPONENT_NAME_RE.test(component)) {
      die(`invalid component name '${component}' (expected lowercase kebab-case)`);
    }
    componentExists.add(component);
  }

  const destinationOwner = new Map();
  const filesByComponent = new Map();
  const previousByComponent = new Map();
  const requiresByComponent = new Map();

  for (const item of componentsNode.items) {
    const component = yaml.deref(item.key).value;
    const { node, keys } = yaml.checkRecordShell("component", component, item.value);
    validateRecordKeys(
      `component '${component}'`,
      "files",
      ["previous-destinations", "requires"],
      keys,
    );
    const filesNode = yaml.deref(yaml.findMapValue(node, "files"));
    filesByComponent.set(
      component,
      registerComponentFiles(component, filesNode, yaml, destinationOwner),
    );
    previousByComponent.set(component, parseComponentPrevious(component, node, keys, yaml));
    requiresByComponent.set(
      component,
      parseComponentRequires(component, node, keys, yaml, componentExists),
    );
  }

  return {
    componentNames,
    componentExists,
    destinationOwner,
    filesByComponent,
    previousByComponent,
    requiresByComponent,
  };
}

function validatePreviousDestinations(componentNames, previousByComponent, destinationOwner) {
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
}

function validateTrackedSources(sourceRoot, manifest, componentNames, filesByComponent) {
  const sourceModes = new Map();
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
      sourceModes.set(
        source,
        trackedRegularMode(sourceRoot, source, `component '${component}' source`),
      );
    }
  }
  return sourceModes;
}

function assertAcyclicDependencies(componentNames, requiresByComponent) {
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
}

function parseTargetAutomerge(target, node, keys, yaml) {
  if (!keys.includes("automerge")) return "true";
  const automergeNode = yaml.deref(yaml.findMapValue(node, "automerge"));
  if (yaml.tagOf(automergeNode) !== "!!bool") {
    die(`target '${target}' automerge must be a boolean`);
  }
  const raw = yaml.rawScalarText(automergeNode);
  if (raw !== "true" && raw !== "false") {
    die(`target '${target}' automerge must be the literal true or false`);
  }
  return raw;
}

function collectSelectedComponents(target, managed, locallyOwned, componentExists) {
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
  return selected;
}

function assertTargetDependenciesSelected(target, managed, selected, requiresByComponent) {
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

function validateTargets(targetsNode, yaml, catalog) {
  const { componentExists, filesByComponent, previousByComponent, requiresByComponent } = catalog;
  const targetNames = yaml.mapKeyValues("target names", targetsNode);
  const targetExists = new Set();
  assertSortedUnique("target names", targetNames);
  for (const target of targetNames) {
    if (!TARGET_REPO_RE.test(target)) {
      die(`invalid target repository '${target}' (expected lowercase owner/repo)`);
    }
    targetExists.add(target);
  }

  const managedByTarget = new Map();
  const localByTarget = new Map();
  const automergeByTarget = new Map();
  const destOverridesByTarget = new Map();

  for (const item of targetsNode.items) {
    const target = yaml.deref(item.key).value;
    const { node, keys } = yaml.checkRecordShell("target", target, item.value);
    validateRecordKeys(
      `target '${target}'`,
      "managed",
      ["locally-owned", "automerge", "dest-overrides"],
      keys,
    );
    const managed = yaml.stringSeq(
      yaml.findMapValue(node, "managed"),
      `target '${target}' managed must be a non-empty sequence`,
      `target '${target}' managed entries`,
      `target '${target}' managed components`,
    );
    const locallyOwned = keys.includes("locally-owned")
      ? yaml.locallyOwnedComponents(target, yaml.findMapValue(node, "locally-owned"))
      : [];
    automergeByTarget.set(target, parseTargetAutomerge(target, node, keys, yaml));
    const selected = collectSelectedComponents(target, managed, locallyOwned, componentExists);
    managedByTarget.set(target, managed);
    localByTarget.set(target, locallyOwned);

    if (keys.includes("dest-overrides")) {
      destOverridesByTarget.set(
        target,
        parseTargetDestOverrides({
          target,
          overridesNode: yaml.findMapValue(node, "dest-overrides"),
          managedComponents: managed,
          componentExists,
          filesByComponent,
          helpers: {
            assertSortedUnique,
            deref: yaml.deref,
            isMapShaped: yaml.isMapShaped,
            isSafeRepoPath,
            mapKeyValues: yaml.mapKeyValues,
            sourceDestinationRows: yaml.sourceDestinationRows,
            tagOf: yaml.tagOf,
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
    assertTargetDependenciesSelected(target, managed, selected, requiresByComponent);
  }

  return {
    targetNames,
    targetExists,
    managedByTarget,
    localByTarget,
    automergeByTarget,
    destOverridesByTarget,
  };
}

function assertAllComponentsReachable({
  componentNames,
  targetNames,
  managedByTarget,
  localByTarget,
  requiresByComponent,
}) {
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
}

function validateManifest(sourceRoot, manifest, manifestAbs) {
  const { yaml, componentsNode, targetsNode } = parseManifestRoot(manifest, manifestAbs);
  const catalog = validateComponents(componentsNode, yaml);
  validatePreviousDestinations(
    catalog.componentNames,
    catalog.previousByComponent,
    catalog.destinationOwner,
  );
  const sourceModes = validateTrackedSources(
    sourceRoot,
    manifest,
    catalog.componentNames,
    catalog.filesByComponent,
  );
  assertAcyclicDependencies(catalog.componentNames, catalog.requiresByComponent);
  const targets = validateTargets(targetsNode, yaml, catalog);
  assertAllComponentsReachable({
    componentNames: catalog.componentNames,
    targetNames: targets.targetNames,
    managedByTarget: targets.managedByTarget,
    localByTarget: targets.localByTarget,
    requiresByComponent: catalog.requiresByComponent,
  });

  return Object.freeze({
    sourceRoot,
    manifest,
    componentNames: Object.freeze(catalog.componentNames),
    targetNames: Object.freeze(targets.targetNames),
    componentExists: catalog.componentExists,
    targetExists: targets.targetExists,
    filesByComponent: catalog.filesByComponent,
    previousByComponent: catalog.previousByComponent,
    sourceModes,
    requiresByComponent: catalog.requiresByComponent,
    managedByTarget: targets.managedByTarget,
    localByTarget: targets.localByTarget,
    automergeByTarget: targets.automergeByTarget,
    destOverridesByTarget: targets.destOverridesByTarget,
  });
}

export function loadValidatedManifest({ sourceRoot = "", manifest = DEFAULT_MANIFEST } = {}) {
  requireCommand("git");
  resetIndexCache();
  const canonicalRoot = canonicalGitRoot(sourceRoot);
  if (!isSafeRepoPath(manifest)) die(`unsafe manifest path '${manifest}'`);
  const manifestAbs = path.join(canonicalRoot, manifest);
  return validateManifest(canonicalRoot, manifest, manifestAbs);
}
