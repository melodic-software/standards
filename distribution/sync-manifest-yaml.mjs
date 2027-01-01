import { isAlias, isMap, isScalar, isSeq } from "yaml";

import { CONTROL_RE, die } from "./sync-manifest-git.mjs";

const YAML_STANDARD_TAG_PREFIX = "tag:yaml.org,2002:";
const INT_LITERAL_RE = /^(?:[+-]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+)$/;

export function assertSortedUnique(label, values) {
  const seen = new Set();
  let previous = "";
  for (const value of values) {
    if (!value) die(`${label} contains an empty element`);
    if (seen.has(value)) die(`${label} contains duplicate '${value}'`);
    seen.add(value);
    if (previous > value) {
      die(`${label} must be sorted ('${previous}' appears before '${value}')`);
    }
    previous = value;
  }
}

export function validateRecordKeys(label, required, optional, keys) {
  for (const key of keys) {
    if (![...required, ...optional].includes(key)) die(`${label} contains unknown key '${key}'`);
  }
  for (const key of required) {
    if (!keys.includes(key)) die(`${label} is missing required key '${key}'`);
  }
}

function scalarTagOf(node, rawText) {
  const { value } = node;
  const quoted = node.type !== undefined && node.type !== "PLAIN";
  if (!quoted && typeof value === "string" && rawText === "<<") return "!!merge";
  if (value === null) return "!!null";
  if (typeof value === "boolean") return "!!bool";
  if (typeof value === "bigint") return "!!int";
  if (typeof value === "number") return INT_LITERAL_RE.test(rawText) ? "!!int" : "!!float";
  return "!!str";
}

export function createYamlReader(manifestSource, manifestDoc) {
  function deref(node) {
    let current = node;
    while (isAlias(current)) current = current.resolve(manifestDoc);
    return current;
  }

  function rawScalarText(node) {
    if (typeof node.source === "string") return node.source;
    if (Array.isArray(node.range)) {
      return manifestSource.slice(node.range[0], node.range[1]);
    }
    return String(node.value);
  }

  function tagOf(node) {
    const n = deref(node);
    if (n === null || n === undefined) return "!!null";
    if (typeof n.tag === "string" && n.tag.startsWith(YAML_STANDARD_TAG_PREFIX)) {
      return `!!${n.tag.slice(YAML_STANDARD_TAG_PREFIX.length)}`;
    }
    if (isMap(n)) return "!!map";
    if (isSeq(n)) return "!!seq";
    if (!isScalar(n)) return "!!null";
    return scalarTagOf(n, rawScalarText(n));
  }

  function isMapShaped(node) {
    return isMap(node) && tagOf(node) === "!!map";
  }

  function isSeqShaped(node) {
    return isSeq(node) && tagOf(node) === "!!seq";
  }

  function scalarKeyString(node) {
    const n = deref(node);
    return isScalar(n) ? String(n.value) : String(n);
  }

  function findMapValue(mapNode, name) {
    for (const item of deref(mapNode).items) {
      const key = deref(item.key);
      if (isScalar(key) && key.value === name) return item.value;
    }
    return undefined;
  }

  function mapHasKey(mapNode, name) {
    return findMapValue(mapNode, name) !== undefined;
  }

  function keyIdentity(keyNode) {
    const key = deref(keyNode);
    return isScalar(key)
      ? `${tagOf(key)} ${String(key.value)}`
      : `complex ${JSON.stringify(key.toJSON())}`;
  }

  function mapHasDuplicateKey(mapNode) {
    const seen = new Set();
    for (const item of mapNode.items) {
      const identity = keyIdentity(item.key);
      if (seen.has(identity)) return true;
      seen.add(identity);
      if (hasDuplicateMapKey(item.key) || hasDuplicateMapKey(item.value)) return true;
    }
    return false;
  }

  function hasDuplicateMapKey(node) {
    const n = deref(node);
    if (isMap(n)) return mapHasDuplicateKey(n);
    if (isSeq(n)) return n.items.some(hasDuplicateMapKey);
    return false;
  }

  function stringValues(label, nodes) {
    if (!nodes.every((node) => tagOf(node) === "!!str")) die(`${label} must be strings`);
    if (nodes.some((node) => CONTROL_RE.test(node.value))) {
      die(`${label} may not contain control characters`);
    }
    return nodes.map((node) => node.value);
  }

  function mapKeyValues(label, mapNode) {
    return stringValues(
      label,
      mapNode.items.map((item) => deref(item.key)),
    );
  }

  function stringSeq(seqNode, shapeMessage, entriesLabel, sortedLabel) {
    const node = deref(seqNode);
    if (!isSeqShaped(node) || node.items.length === 0) die(shapeMessage);
    const values = stringValues(
      entriesLabel,
      node.items.map((item) => deref(item)),
    );
    assertSortedUnique(sortedLabel, values);
    return values;
  }

  function sourceDestinationRows(owner, qualifier, mapNode) {
    const entries = mapNode.items.map((entry) => [deref(entry.key), deref(entry.value)]);
    if (!entries.flat().every((node) => tagOf(node) === "!!str")) {
      die(`${owner} ${qualifier}sources and destinations must be strings`);
    }
    if (entries.flat().some((node) => CONTROL_RE.test(node.value))) {
      die(`${owner} ${qualifier}paths may not contain control characters`);
    }
    const rows = entries.map(([source, destination]) => [source.value, destination.value]);
    const sources = rows.map(([source]) => source);
    if (sources.includes("")) die(`${owner} has unsafe source path ''`);
    assertSortedUnique(`${owner} ${qualifier}sources`, sources);
    return rows;
  }

  function checkRecordShell(kind, name, valueNode) {
    const node = deref(valueNode);
    if (!isMapShaped(node)) die(`${kind} '${name}' must be a mapping`);
    if (node.items.some((item) => tagOf(item.key) === "!!merge")) {
      die(`${kind} '${name}' merge keys are not supported`);
    }
    return { node, keys: mapKeyValues(`${kind} '${name}' keys`, node) };
  }

  function locallyOwnedComponents(target, mapNode) {
    const label = `target '${target}' locally-owned`;
    const node = deref(mapNode);
    if (!isMapShaped(node) || node.items.length === 0) {
      die(`${label} must be a non-empty mapping when present`);
    }
    const components = mapKeyValues(`${label} components`, node);
    assertSortedUnique(`${label} components`, components);
    for (const component of components) {
      const entry = checkRecordShell(
        `${label} component`,
        component,
        findMapValue(node, component),
      );
      const entryLabel = `${label} component '${component}'`;
      validateRecordKeys(entryLabel, ["reason"], [], entry.keys);
      const reason = deref(findMapValue(entry.node, "reason"));
      if (tagOf(reason) !== "!!str" || !/\S/u.test(reason.value) || CONTROL_RE.test(reason.value)) {
        die(
          `${entryLabel} needs a reason in words, on one line or as a folded (>-) block. Fix: say why the repository does without the component or keeps its own copy, or delete this entry and let the component be managed. Not a fix: a placeholder.`,
        );
      }
    }
    return components;
  }

  return {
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
  };
}
