import { die } from "./sync-manifest-git.mjs";

export function pathsOverlap(a, b) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function assertPlainMapping(label, node, { isMapShaped, tagOf }) {
  if (!isMapShaped(node) || node.items.length === 0) {
    die(`${label} must be a non-empty mapping`);
  }
  if (node.items.some((item) => tagOf(item.key) === "!!merge")) {
    die(`${label} merge keys are not supported`);
  }
}

function assertManagedComponent(target, component, { componentExists, managedSet }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(component)) {
    die(
      `target '${target}' dest-overrides has invalid component name '${component}' (expected lowercase kebab-case)`,
    );
  }
  if (!componentExists.has(component)) {
    die(`target '${target}' dest-overrides references unknown component '${component}'`);
  }
  if (!managedSet.has(component)) {
    die(`target '${target}' dest-overrides component '${component}' is not managed by this target`);
  }
}

function assertOverrideRow(label, [source, destination], defaults, { isSafeRepoPath }) {
  if (!isSafeRepoPath(source)) {
    die(`${label} has unsafe source path '${source}'`);
  }
  if (!isSafeRepoPath(destination)) {
    die(`${label} has unsafe destination path '${destination}'`);
  }
  if (!defaults.has(source)) {
    die(`${label} references unknown source '${source}'`);
  }
  if (defaults.get(source) === destination) {
    die(`${label} source '${source}' matches default destination '${destination}'`);
  }
}

function parseComponentOverrides(label, filesNode, defaults, helpers) {
  assertPlainMapping(label, filesNode, helpers);
  const componentOverrides = new Map();
  for (const row of helpers.sourceDestinationRows(label, "", filesNode)) {
    assertOverrideRow(label, row, defaults, helpers);
    componentOverrides.set(...row);
  }
  return componentOverrides;
}

export function parseTargetDestOverrides({
  target,
  overridesNode,
  managedComponents,
  componentExists,
  filesByComponent,
  helpers,
}) {
  const { assertSortedUnique, deref, mapKeyValues } = helpers;
  const node = deref(overridesNode);
  assertPlainMapping(`target '${target}' dest-overrides`, node, helpers);

  const managedSet = new Set(managedComponents);
  const overrideComponents = mapKeyValues(`target '${target}' dest-overrides components`, node);
  assertSortedUnique(`target '${target}' dest-overrides components`, overrideComponents);

  const byComponent = new Map();
  for (const item of node.items) {
    const component = deref(item.key).value;
    assertManagedComponent(target, component, { componentExists, managedSet });
    byComponent.set(
      component,
      parseComponentOverrides(
        `target '${target}' dest-overrides component '${component}'`,
        deref(item.value),
        new Map(filesByComponent.get(component)),
        helpers,
      ),
    );
  }
  return byComponent;
}

export function resolveComponentFiles(target, component, filesByComponent, destOverridesByTarget) {
  const overrides = destOverridesByTarget.get(target)?.get(component);
  const rows = filesByComponent.get(component);
  if (!overrides) return rows;
  return rows.map(([source, destination]) => [source, overrides.get(source) ?? destination]);
}

function assertUnclaimedDestination(target, component, destination, ownerByDest) {
  const existingOwner = ownerByDest.get(destination);
  if (existingOwner?.locallyOwned) {
    die(
      `target '${target}' destination '${destination}' in '${component}' overlaps locally-owned component '${existingOwner.component}'`,
    );
  }
  if (existingOwner) {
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
}

function assertPreviousPathReleased(target, component, previousPath, ownerByDest) {
  for (const [destination, owner] of ownerByDest) {
    if (pathsOverlap(destination, previousPath)) {
      die(
        `target '${target}' previous destination '${previousPath}' in '${component}' overlaps effective destination '${destination}' in '${owner.component}'`,
      );
    }
  }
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
      assertUnclaimedDestination(target, component, destination, ownerByDest);
      ownerByDest.set(destination, { component, locallyOwned: false });
    }
  }
  for (const component of managedComponents) {
    for (const previousPath of previousByComponent.get(component)) {
      assertPreviousPathReleased(target, component, previousPath, ownerByDest);
    }
  }
}
