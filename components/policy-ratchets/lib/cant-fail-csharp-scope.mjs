const CONDITIONAL_KINDS = new Set(["catch", "else", "if"]);

export class Scope {
  constructor(kind, parent, assertionsBefore, braced = true, isStatement = true) {
    const outer = kind === "fn" ? null : parent;
    this.kind = kind;
    this.parent = parent;
    this.braced = braced;
    this.isStatement = isStatement;
    this.earlierAssert = parent?.branchAsserts ?? false;
    this.assertionsBefore = assertionsBefore;
    this.fn = outer?.fn ?? null;
    this.loop = outer?.loop ?? null;
    this.breaks = kind === "switch" ? null : (outer?.breaks ?? null);
    if (outer === null) this.fn = this;
    if (kind === "loop") {
      this.loop = this;
      this.breaks = this;
    }
    this.asserts = false;
    this.skipped = false;
    this.pendingLabels = new Set();
    this.tryIndex = null;
    this.lastTry = null;
    this.exitAsserts = false;
    this.text = "";
    this.line = 0;
    this.parens = 0;
    this.isDelegate = false;
    this.testedHead = "";
    this.isLocalFunction = false;
    this.body = null;
    this.branchAsserts = null;
    this.ended = false;
  }
}

function isSkipped(scope) {
  return scope.skipped || scope.pendingLabels.size > 0;
}

export function markAsserts(from) {
  for (let scope = from; scope !== null; scope = scope.parent) {
    if (scope.asserts || isSkipped(scope)) return;
    scope.asserts = true;
    if (CONDITIONAL_KINDS.has(scope.kind)) return;
  }
}

export function endStatement(scope, inner) {
  if (inner?.kind === "try") scope.lastTry = inner.tryIndex;
  if (inner !== null && inner.kind !== "fn" && !inner.asserts && !inner.exitAsserts) {
    for (const label of inner.pendingLabels) scope.pendingLabels.add(label);
  }
  if (inner?.kind === "else" && inner.earlierAssert && inner.asserts) {
    markAsserts(scope);
  }
  scope.branchAsserts = inner?.kind === "if" ? inner.asserts : null;
  scope.text = "";
  scope.body = null;
  scope.isDelegate = false;
  scope.ended = !scope.braced;
}

function gotoTarget(scope) {
  for (let s = scope; s !== null; s = s.parent) {
    if (s.kind === "finally" || s === s.loop || s === s.fn) return s;
  }
  return null;
}

export function jumpTarget(scope, text, isForwardGoto) {
  if (/^return\b/u.test(text)) return scope.fn;
  if (isForwardGoto) return gotoTarget(scope);
  if (text === "continue") return scope.loop;
  return text === "break" ? scope.breaks : null;
}

export function assertsOnPath(from, target) {
  for (let scope = from; scope !== null; scope = scope.parent) {
    if (scope.asserts || scope.exitAsserts) return true;
    if (scope === target) return false;
  }
  return false;
}
