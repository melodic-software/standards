import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";

export class WorkflowYamlError extends Error {
  constructor(message, lineNumber) {
    super(lineNumber === undefined ? message : `line ${lineNumber}: ${message}`);
    this.name = "WorkflowYamlError";
    this.lineNumber = lineNumber;
  }
}

const DOCUMENT_MARKER = /^(?:---|\.\.\.)(?:\s|$)/u;
const UNSAFE_LINE_BREAK = /[\r\u0085\u2028\u2029]/u;
const TAB_INDENTATION = /^ *\t/u;
const MAX_EXPANDED_NODES = 50000;

function setKey(mapping, key, value) {
  Object.defineProperty(mapping, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function validateRawLines(normalized) {
  const lines = normalized.split(/\r?\n/u);
  for (const [index, line] of lines.entries()) {
    if (UNSAFE_LINE_BREAK.test(line)) {
      throw new WorkflowYamlError("unsupported line break", index + 1);
    }
    if (TAB_INDENTATION.test(line)) {
      throw new WorkflowYamlError("tab indentation", index + 1);
    }
    if (DOCUMENT_MARKER.test(line)) {
      throw new WorkflowYamlError("document markers are not supported", index + 1);
    }
  }
}

function lineOfNode(node, lineCounter) {
  if (!Array.isArray(node?.range) || node.range.length === 0) {
    return undefined;
  }
  return lineCounter.linePos(node.range[0]).line;
}

function lineOfDiagnostic(diagnostic, lineCounter) {
  if (!Array.isArray(diagnostic?.pos) || diagnostic.pos.length === 0) {
    return undefined;
  }
  return lineCounter.linePos(diagnostic.pos[0]).line;
}

function formatParserDiagnostic(diagnostic, lineCounter) {
  const line = lineOfDiagnostic(diagnostic, lineCounter);
  return new WorkflowYamlError(diagnostic.message, line);
}

function bumpExpandedNodes(state, line) {
  state.expandedNodes += 1;
  if (state.expandedNodes > MAX_EXPANDED_NODES) {
    throw new WorkflowYamlError("alias expansion limit exceeded", line);
  }
}

function cloneSafeValue(value, state, line) {
  bumpExpandedNodes(state, line);
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneSafeValue(item, state, line));
  }
  const copy = {};
  for (const key of Object.keys(value)) {
    setKey(copy, key, cloneSafeValue(value[key], state, line));
  }
  return copy;
}

function resolveKey(keyNode, lineCounter) {
  if (keyNode === null || keyNode === undefined) {
    return "";
  }
  const line = lineOfNode(keyNode, lineCounter);
  if (keyNode.anchor) {
    throw new WorkflowYamlError("anchored mapping keys are not supported", line);
  }
  if (isAlias(keyNode)) {
    throw new WorkflowYamlError("aliased mapping keys are not supported", line);
  }
  if (keyNode.tag) {
    throw new WorkflowYamlError(`unsupported node indicator in '${keyNode.tag}'`, line);
  }
  if (!isScalar(keyNode)) {
    throw new WorkflowYamlError("complex mapping keys are not supported", line);
  }
  if (keyNode.type === "PLAIN" && keyNode.value === "<<") {
    throw new WorkflowYamlError("merge keys are not supported", line);
  }
  return keyNode.value === null || keyNode.value === undefined ? "" : String(keyNode.value);
}

function resolveAlias(node, state) {
  const line = lineOfNode(node, state.lineCounter);
  if (state.activeAnchors.has(node.source)) {
    throw new WorkflowYamlError(`circular alias '*${node.source}'`, line);
  }
  if (!state.anchors.has(node.source)) {
    throw new WorkflowYamlError(`undefined alias '*${node.source}'`, line);
  }
  return cloneSafeValue(state.anchors.get(node.source), state, line);
}

function convertMap(node, state) {
  const mapping = {};
  for (const pair of node.items) {
    const key = resolveKey(pair.key, state.lineCounter);
    if (Object.hasOwn(mapping, key)) {
      throw new WorkflowYamlError(
        `duplicate key '${key}'`,
        lineOfNode(pair.key, state.lineCounter),
      );
    }
    setKey(mapping, key, convertNode(pair.value, state));
  }
  return mapping;
}

function convertNodeBody(node, state, line) {
  if (isScalar(node)) {
    return node.value;
  }
  if (isSeq(node)) {
    return node.items.map((item) => convertNode(item, state));
  }
  if (isMap(node)) {
    return convertMap(node, state);
  }
  throw new WorkflowYamlError("unsupported YAML node", line);
}

function convertNode(node, state) {
  if (node === null || node === undefined) {
    return null;
  }
  if (isAlias(node)) {
    return resolveAlias(node, state);
  }
  const line = lineOfNode(node, state.lineCounter);
  if (node.tag) {
    throw new WorkflowYamlError(`unsupported node indicator in '${node.tag}'`, line);
  }
  const { anchor } = node;
  if (anchor) {
    if (state.anchors.has(anchor) || state.activeAnchors.has(anchor)) {
      throw new WorkflowYamlError(`duplicate anchor '&${anchor}'`, line);
    }
    state.activeAnchors.add(anchor);
  }
  let value;
  try {
    value = convertNodeBody(node, state, line);
  } finally {
    if (anchor) {
      state.activeAnchors.delete(anchor);
    }
  }
  if (anchor) {
    state.anchors.set(anchor, cloneSafeValue(value, state, line));
  }
  return value;
}

function readDocument(source) {
  const normalized = String(source).replace(/^\uFEFF/u, "");
  validateRawLines(normalized);
  const lineCounter = new LineCounter();
  const doc = parseDocument(normalized, {
    version: "1.2",
    schema: "core",
    merge: false,
    strict: true,
    uniqueKeys: false,
    prettyErrors: false,
    lineCounter,
  });
  if (doc.errors.length > 0) {
    throw formatParserDiagnostic(doc.errors[0], lineCounter);
  }
  return { doc, lineCounter };
}

export function parseWorkflow(source) {
  const { doc, lineCounter } = readDocument(source);
  const result = convertNode(doc.contents, {
    lineCounter,
    anchors: new Map(),
    activeAnchors: new Set(),
    expandedNodes: 0,
  });
  if (doc.warnings.length > 0) {
    throw formatParserDiagnostic(doc.warnings[0], lineCounter);
  }
  return result;
}

function stripLeadingDocumentStart(source) {
  const normalized = String(source).replace(/^\uFEFF/u, "");
  const lines = normalized.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    if (/^---(?:\s*(?:#.*)?)?$/u.test(lines[index])) {
      lines[index] = "";
      return lines.join("\n");
    }
    break;
  }
  return source;
}

export function parseWorkflowDocument(source) {
  return parseWorkflow(stripLeadingDocumentStart(source));
}

export function readJobLines(source) {
  const { doc, lineCounter } = readDocument(stripLeadingDocumentStart(source));
  const jobs = doc.get("jobs");
  return new Map(
    isMap(jobs)
      ? jobs.items.map(({ key }) => [resolveKey(key, lineCounter), lineOfNode(key, lineCounter)])
      : [],
  );
}

export function escapeWorkflowData(text) {
  return String(text).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

export function escapeWorkflowProperty(text) {
  return escapeWorkflowData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}
