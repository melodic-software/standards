import { die } from "./sync-manifest-git.mjs";

export function pathsOverlap(a, b) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function parseTargetDestOverrides({
  target,
  overridesNode,
  managedComponents,
  componentExists,
  filesByComponent,
  helpers,
}) {
  const {
    assertSortedUnique,
    deref,
    isMapShaped,
    isSafeRepoPath,
    mapKeyValues,
    sourceDestinationRows,
    tagOf,
  } = helpers;

  const node = deref(overridesNode);
  if (!isMapShaped(node) || node.items.length === 0) {
    die(`target '${target}' dest-overrides must be a non-empty mapping`);
  }
  if (node.items.some((item) => tagOf(item.key) === "!!merge")) {
    die(`target '${target}' dest-overrides merge keys are not supported`);
  }

  const managedSet = new Set(managedComponents);
  const overrideComponents = mapKeyValues(`target '${target}' dest-overrides components`, node);
  assertSortedUnique(`target '${target}' dest-overrides components`, overrideComponents);

  const byComponent = new Map();
  for (const item of node.items) {
    const component = deref(item.key).value;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(component)) {
      die(
        `target '${target}' dest-overrides has invalid component name '${component}' (expected lowercase kebab-case)`,
      );
    }
    if (!componentExists.has(component)) {
      die(`target '${target}' dest-overrides references unknown component '${component}'`);
    }
    if (!managedSet.has(component)) {
      die(
        `target '${target}' dest-overrides component '${component}' is not managed by this target`,
      );
    }

    const filesNode = deref(item.value);
    if (!isMapShaped(filesNode) || filesNode.items.length === 0) {
      die(`target '${target}' dest-overrides component '${component}' must be a non-empty mapping`);
    }
    if (filesNode.items.some((entry) => tagOf(entry.key) === "!!merge")) {
      die(
        `target '${target}' dest-overrides component '${component}' merge keys are not supported`,
      );
    }

    const rows = sourceDestinationRows(
      `target '${target}' dest-overrides component '${component}'`,
      "",
      filesNode,
    );

    const defaults = new Map(filesByComponent.get(component));
    const componentOverrides = new Map();
    for (const [source, destination] of rows) {
      if (!isSafeRepoPath(source)) {
        die(
          `target '${target}' dest-overrides component '${component}' has unsafe source path '${source}'`,
        );
      }
      if (!isSafeRepoPath(destination)) {
        die(
          `target '${target}' dest-overrides component '${component}' has unsafe destination path '${destination}'`,
        );
      }
      if (!defaults.has(source)) {
        die(
          `target '${target}' dest-overrides component '${component}' references unknown source '${source}'`,
        );
      }
      if (defaults.get(source) === destination) {
        die(
          `target '${target}' dest-overrides component '${component}' source '${source}' matches default destination '${destination}'`,
        );
      }
      componentOverrides.set(source, destination);
    }
    byComponent.set(component, componentOverrides);
  }
  return byComponent;
}

export function resolveComponentFiles(target, component, filesByComponent, destOverridesByTarget) {
  const overrides = destOverridesByTarget.get(target)?.get(component);
  const rows = filesByComponent.get(component);
  if (!overrides) return rows;
  return rows.map(([source, destination]) => [source, overrides.get(source) ?? destination]);
}

export function validateTargetEffectiveDestinations({
  target,
  managedComponents,
  locallyOwnedComponents,
  filesByComponent,
  previousByComponent,
  destOverridesByTarget,
}) {
  const ownerByDest = new Map();
  for (const component of locallyOwnedComponents) {
    for (const [, destination] of filesByComponent.get(component)) {
      ownerByDest.set(destination, { component, locallyOwned: true });
    }
  }
  for (const component of managedComponents) {
    for (const [, destination] of resolveComponentFiles(
      target,
      component,
      filesByComponent,
      destOverridesByTarget,
    )) {
      const existingOwner = ownerByDest.get(destination);
      if (existingOwner) {
        if (existingOwner.locallyOwned) {
          die(
            `target '${target}' destination '${destination}' in '${component}' overlaps locally-owned component '${existingOwner.component}'`,
          );
        }
        die(
          `target '${target}' destination '${destination}' is owned by both '${existingOwner.component}' and '${component}'`,
        );
      }
      for (const [existing, owner] of ownerByDest) {
        if (pathsOverlap(destination, existing)) {
          const ownerLabel = owner.locallyOwned
            ? `locally-owned '${owner.component}'`
            : `'${owner.component}'`;
          die(
            `target '${target}' destination '${destination}' in '${component}' has a file/directory conflict with '${existing}' in ${ownerLabel}`,
          );
        }
      }
      ownerByDest.set(destination, { component, locallyOwned: false });
    }
  }

  for (const component of managedComponents) {
    for (const previousPath of previousByComponent.get(component)) {
      for (const [destination, owner] of ownerByDest) {
        if (pathsOverlap(destination, previousPath)) {
          die(
            `target '${target}' previous destination '${previousPath}' in '${component}' overlaps effective destination '${destination}' in '${owner.component}'`,
          );
        }
      }
    }
  }
}
