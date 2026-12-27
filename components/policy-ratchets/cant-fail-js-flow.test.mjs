import assert from "node:assert/strict";
import test from "node:test";

import { evaluateCantFailTests } from "./lib/cant-fail-scanners.mjs";
import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";

function findingsFor(body) {
  const content = [
    'import assert from "node:assert/strict";',
    'test("sample", async () => {',
    ...body.map((line) => `  ${line}`),
    "});",
    "",
  ].join("\n");
  return evaluateCantFailTests([{ path: "src/sample.test.mjs", content }], "error").map(
    ({ kind, line }) => ({ kind, line }),
  );
}

const ASSERT_TOTAL = "assert.equal(total, 42);";
const CONDITIONAL_TEST = [{ kind: "conditional-assertion", line: 2 }];

const ALWAYS_ASSERTS = {
  "after a braceless for await with a braceless if": [
    "for await (const row of rows())",
    "  if (row.id === 1) kept.push(...(row.items ?? []));",
    ASSERT_TOTAL,
  ],
  "after a braceless if on one line": ["if (ready) start();", ASSERT_TOTAL],
  "after a braceless if whose statement is on the next line": [
    "if (ready)",
    "  start();",
    ASSERT_TOTAL,
  ],
  "after a braceless if whose statement spans lines": [
    "if (ready)",
    "  start(",
    "    { port: 1 },",
    "    () => {",
    "      return 1;",
    "    },",
    "  );",
    ASSERT_TOTAL,
  ],
  "after a braceless if and else": [
    "if (ready) start();",
    "else if (waiting) wait();",
    "else stop();",
    ASSERT_TOTAL,
  ],
  "after a braceless if around a loop block": [
    "if (ready)",
    "  for (const row of rows) {",
    "    if (row.done) break;",
    "    start(row);",
    "  }",
    ASSERT_TOTAL,
  ],
  "after a braceless if around a for await block": [
    "if (ready)",
    "  for await (const row of rows()) {",
    "    if (row.done) break;",
    "  }",
    ASSERT_TOTAL,
  ],
  "after a braceless if with an escaped backtick in a template": [
    "if (ready) log(`\\`(`);",
    ASSERT_TOTAL,
  ],
  "after a braceless if with comments before its statement": [
    "if (ready)",
    "  // still open (",
    "  /* and } not closed */",
    "  start();",
    ASSERT_TOTAL,
  ],
  "after a braceless if and a bare block": [
    "if (ready) start();",
    "{ if (waiting) wait(); }",
    ASSERT_TOTAL,
  ],
  "after a block below a condition that spans lines with a typed function": [
    "if (",
    "  ready",
    ") {",
    "  function count(text: string): number {",
    "    return text.length;",
    "  }",
    "}",
    ASSERT_TOTAL,
  ],
  "after a braceless if that throws": ["if (!ready) throw error;", ASSERT_TOTAL],
  "after an if whose condition spans lines": [
    "if (",
    "  ready &&",
    "  /[)]/u.test(name)",
    ") {",
    "  start();",
    "} else {",
    "  stop();",
    "}",
    ASSERT_TOTAL,
  ],
  "after a loop whose braceless if tests a regex with a quote": [
    "for (const row of rows) {",
    '  if (/"/u.test(row)) continue;',
    "  kept.push(row);",
    "}",
    ASSERT_TOTAL,
  ],
  "after a loop whose braceless if tests a regex with both quotes": [
    "for (const row of rows) {",
    "  if (/[\"']/u.test(row)) kept.push(row);",
    "}",
    ASSERT_TOTAL,
  ],
  "after a loop whose braceless if tests a regex with slashes": [
    "for (const row of rows) {",
    "  if (/https?:\\/\\//u.test(row)) continue;",
    "  kept.push(row);",
    "}",
    ASSERT_TOTAL,
  ],
  "after a braceless if whose statement starts with a regex": [
    "if (ready) /[(]/u.exec(name);",
    ASSERT_TOTAL,
  ],
  "after a braceless if around an arrow function that tests a regex": [
    "if (ready)",
    "  kept.push(...rows.filter((row) => /[(]/u.test(row)));",
    ASSERT_TOTAL,
  ],
  "after a braceless if around a template that spans lines": [
    "if (ready) log(`first (",
    `  \${rows.map((row) => \`\${row.id})\`)}`,
    "  last {`);",
    ASSERT_TOTAL,
  ],
  "after a braceless if around a loop without braces": [
    "if (ready)",
    "  for (const row of rows) if (row.done) break;",
    ASSERT_TOTAL,
  ],
  "after a braceless if around a do loop": [
    "if (ready)",
    "  do {",
    "    if (stop()) break;",
    "  } while (waiting);",
    ASSERT_TOTAL,
  ],
  "after a while loop that follows a braceless if around a do loop": [
    "if (ready) do start(); while (waiting);",
    "while (assert.equal(total, 42)) stop();",
  ],
  "after a while loop that follows a do loop below a condition that spans lines": [
    "if (",
    "  ready",
    ") {",
    "  do start(); while (waiting);",
    "}",
    "while (assert.equal(total, 42)) stop();",
  ],
  "after a braceless if around a switch with breaks": [
    "if (ready)",
    "  switch (kind) {",
    "    case 1: {",
    "      break;",
    "    }",
    "    default:",
    "      start();",
    "  }",
    ASSERT_TOTAL,
  ],
  "after a braceless if around functions that return": [
    "if (ready)",
    "  handlers = {",
    "    open() { return 1; },",
    "    close: function () { return 2; },",
    "    stop: () => { return process.exit(1); },",
    "  };",
    ASSERT_TOTAL,
  ],
  "after a braceless if that reads properties named like jumps": [
    "if (ready) start(rows.return, rows.break, rows.exit, process.env.PORT);",
    ASSERT_TOTAL,
  ],
  "after a braceless if around a try with a finally": [
    "if (ready)",
    "  try {",
    "    start();",
    "  } finally {",
    "    stop();",
    "  }",
    ASSERT_TOTAL,
  ],
  "after a skip with a reason and a return": [
    "if (!ready) {",
    '  t.skip("needs a POSIX shell");',
    "  return;",
    "}",
    ASSERT_TOTAL,
  ],
  "after a skip and a return without semicolons": [
    "if (!ready) {",
    "  ctx.skip('needs a POSIX shell')",
    "  return",
    "}",
    "assert.equal(total, 42)",
  ],
  "after a skip that spans lines and a return": [
    "if (!ready) {",
    "  context.skip(",
    '    reasonFor("POSIX shell"),',
    "  );",
    "  return;",
    "}",
    ASSERT_TOTAL,
  ],
  "after a skip and a return below a condition that spans lines": [
    "if (",
    "  !ready",
    ") {",
    '  t.skip("needs a POSIX shell");',
    "  return;",
    "}",
    ASSERT_TOTAL,
  ],
  "after a callback that returns early": [
    "const kept = rows.filter((row) => {",
    "  if (row.done) return false;",
    "  return row.id > 1;",
    "});",
    ASSERT_TOTAL,
  ],
};

const MAY_SKIP_ASSERTIONS = {
  "inside a braceless if": ["if (ready) assert.equal(total, 42);"],
  "inside a braceless if on the next line": ["if (ready)", `  ${ASSERT_TOTAL}`],
  "inside a braceless if below a comment": ["if (ready)", "  // counted", `  ${ASSERT_TOTAL}`],
  "inside a braceless if below a block comment on the same line": [
    "if (ready) /* once; */",
    `  ${ASSERT_TOTAL}`,
  ],
  "inside a braceless if below a block comment that spans lines": [
    "if (ready)",
    "  /*",
    "   * Linux only; other hosts differ }",
    "   */",
    `  ${ASSERT_TOTAL}`,
  ],
  "inside a braceless if after a template that spans lines": [
    "if (ready)",
    "  log(`a",
    "    b);",
    "  `),",
    `    ${ASSERT_TOTAL}`,
  ],
  "inside a braceless if after an object literal": [
    "if (ready)",
    "  options = { a: 1 },",
    "    assert.equal(options.a, 1);",
  ],
  "inside a braceless if after an object literal and an operator": [
    "if (ready)",
    "  void { a: 1 }",
    "    && assert.equal(total, 42);",
  ],
  "inside a braceless for await with a braceless if": [
    "for await (const row of rows())",
    "  if (row.id === 1)",
    "    assert.equal(row.total, 42);",
  ],
  "inside a loop below a braceless if": [
    "if (ready)",
    "  for (const row of rows)",
    "    assert.equal(row.total, 42);",
  ],
  "inside the condition of a do loop below a braceless if": [
    "if (ready)",
    "  do start();",
    "  while (assert.equal(total, 42));",
  ],
  "inside the condition of a do block below a braceless if": [
    "if (ready)",
    "  do {",
    "    start();",
    "  } while (assert.equal(total, 42));",
  ],
  "inside the outer condition of nested do loops below a braceless if": [
    "if (ready)",
    "  do do start(); while (waiting);",
    "  while (assert.equal(total, 42));",
  ],
  "inside the condition of a do loop around a while loop below a braceless if": [
    "if (ready)",
    "  do while (waiting) start();",
    "  while (assert.equal(total, 42));",
  ],
  "inside a braceless else": ["if (ready) start();", "else", `  ${ASSERT_TOTAL}`],
  "inside a braceless else if": ["if (ready) start();", "else if (waiting)", `  ${ASSERT_TOTAL}`],
  "inside a block below a condition that spans lines": [
    "if (",
    "  ready &&",
    "  waiting",
    ") {",
    `  ${ASSERT_TOTAL}`,
    "}",
  ],
  "inside a catch below a braceless if": [
    "if (ready)",
    "  try {",
    "    start();",
    "  } catch (error) {",
    '    assert.equal(error.code, "EBUSY");',
    "  }",
  ],
  "inside a finally below a braceless if": [
    "if (ready)",
    "  try {",
    "    start();",
    "  } finally {",
    `    ${ASSERT_TOTAL}`,
    "  }",
  ],
  "inside a second braceless if": ["if (ready) start();", "if (waiting)", `  ${ASSERT_TOTAL}`],
  "after a braceless return": ["if (!ready) return;", ASSERT_TOTAL],
  "after a braceless return below two conditions": ["if (a) if (b) return;", ASSERT_TOTAL],
  "after a braceless return with an else": ["if (!ready) return;", "else start();", ASSERT_TOTAL],
  "after a braceless return without semicolons": ["if (!ready) return", "assert.equal(total, 42)"],
  "after a return below a condition that spans lines": [
    "if (",
    "  !ready",
    ") { return; }",
    ASSERT_TOTAL,
  ],
  "after a return in a loop below a braceless if": [
    "if (ready)",
    "  for (const row of rows) {",
    "    if (row.done) return;",
    "  }",
    ASSERT_TOTAL,
  ],
  "after a return in a for await loop below a braceless if": [
    "if (ready)",
    "  for await (const row of rows()) {",
    "    if (row.done) return;",
    "  }",
    ASSERT_TOTAL,
  ],
  "after a return in a try block below a braceless if": [
    "if (!ready)",
    "  try { cleanup(); return; } finally { stop(); }",
    ASSERT_TOTAL,
  ],
  "after a return in a try block that spans lines below a braceless if": [
    "if (!ready)",
    "  try {",
    "    if (stop()) return;",
    "  } finally {",
    "    close();",
    "  }",
    ASSERT_TOTAL,
  ],
  "after a return in a switch below a braceless if": [
    "if (ready)",
    "  switch (kind) { case 1: return; }",
    ASSERT_TOTAL,
  ],
  "after a nested return below a condition that spans lines": [
    "if (",
    "  ready &&",
    "  waiting",
    ") {",
    "  if (late) { return; }",
    "}",
    ASSERT_TOTAL,
  ],
  "after a return below a function and a condition that spans lines": [
    "if (",
    "  ready",
    ") {",
    "  function count() {}",
    "  if (count()) { return; }",
    "}",
    ASSERT_TOTAL,
  ],
  "after a braceless if that exits the process": ["if (!ready) process.exit(0);", ASSERT_TOTAL],
  "after a braceless if that exits the process on a later line": [
    "if (!ready)",
    "  process",
    "    .exit(0);",
    ASSERT_TOTAL,
  ],
  "in the catch of a try block with a braceless return": [
    "try {",
    "  if (!ready) return;",
    "} catch {",
    `  ${ASSERT_TOTAL}`,
    "}",
  ],
  "in the catch on the line of a braceless return": [
    "try {",
    "  if (",
    "    !ready",
    "  ) return; } catch {",
    `  ${ASSERT_TOTAL}`,
    "}",
  ],
  "after a return and an else block below a condition that spans lines": [
    "if (",
    "  !ready",
    ") { return; } else {",
    "  start();",
    "}",
    ASSERT_TOTAL,
  ],
  "after a braceless continue in the loop": [
    "for (const row of rows) {",
    "  if (row.done) continue;",
    "  assert.equal(row.total, 42);",
    "}",
  ],
  "after a braceless break in the loop": [
    "for (const row of rows) {",
    "  if (row.done) break;",
    "  assert.equal(row.total, 42);",
    "}",
  ],
  "after a break below an inner loop in the loop": [
    "for (const row of rows) {",
    "  if (",
    "    row.done",
    "  ) {",
    "    for (const cell of row.cells) stop(cell);",
    "    break;",
    "  }",
    "  assert.equal(row.total, 42);",
    "}",
  ],
  "after a continue in a switch in the loop": [
    "for (const row of rows) {",
    "  if (row.done)",
    "    switch (row.kind) { case 1: continue; }",
    "  assert.equal(row.total, 42);",
    "}",
  ],
  "after a jump to a label outside the inner loop": [
    "outer: for (const row of rows) {",
    "  if (row.done)",
    "    for (const cell of row.cells) if (cell) continue outer;",
    "  assert.equal(row.total, 42);",
    "}",
  ],
};

for (const [place, body] of Object.entries(ALWAYS_ASSERTS)) {
  test(`accepts a JS test that asserts ${place}`, () => {
    assert.deepEqual(findingsFor(body), []);
  });
}

for (const [place, body] of Object.entries(MAY_SKIP_ASSERTIONS)) {
  test(`reports a JS test whose only assertion is ${place}`, () => {
    assert.deepEqual(findingsFor(body), CONDITIONAL_TEST);
  });
}

const RETURNS_WITHOUT_A_SKIP = {
  "after a bare return in a block": ["if (!ready) {", "  return;", "}", ASSERT_TOTAL],
  "after a skip below another condition and a return": [
    "if (!ready) {",
    '  if (late) t.skip("needs a POSIX shell");',
    "  return;",
    "}",
    ASSERT_TOTAL,
  ],
  "after a skip, another statement and a return": [
    "if (!ready) {",
    '  t.skip("needs a POSIX shell");',
    "  stop();",
    "  return;",
    "}",
    ASSERT_TOTAL,
  ],
  "after a skip of something else and a return": [
    "if (!ready) {",
    "  reader.skip(4);",
    "  return;",
    "}",
    ASSERT_TOTAL,
  ],
  "after a skip that only adds a skipped subtest and a return": [
    "if (!ready) {",
    '  it.skip("needs a POSIX shell");',
    "  return;",
    "}",
    ASSERT_TOTAL,
  ],
  "after a skip and a return outside a condition": [
    'stop(); t.skip("needs a POSIX shell");',
    "return;",
    ASSERT_TOTAL,
  ],
};

for (const [place, body] of Object.entries(RETURNS_WITHOUT_A_SKIP)) {
  test(`reports the return line of a JS test that asserts ${place}`, () => {
    const line = 3 + body.findIndex((text) => text.trim() === "return;");
    assert.deepEqual(findingsFor(body), [{ kind: "conditional-assertion", line }]);
  });
}

const HELPER_PATH = "src/lib/helper.mjs";
const ASSERTING_HELPER = [
  "export async function verdictOf(total) {",
  "  assert.equal(total, 42);",
  "}",
].join("\n");

const ASSERTING_FILE = { path: HELPER_PATH, content: ASSERTING_HELPER };
const NAMED_IMPORT = 'import { verdictOf } from "./lib/helper.mjs";';

function testCalling(importLine, call = "verdictOf(total);") {
  return {
    path: "src/sample.test.mjs",
    content: [importLine, 'test("sample", () => {', `  ${call}`, "});", ""].join("\n"),
  };
}

function kindsWithHelper(testFile, helper) {
  return evaluateCantFailTests([testFile], "error", [testFile, helper]).map(({ kind }) => kind);
}

const HELPER_IMPORTS = {
  "a named import": testCalling(NAMED_IMPORT),
  "a renamed import over several lines": testCalling(
    'import helper, {\n  other, // unused\n  verdictOf as check,\n} from "./lib/helper.mjs";',
    "check(total);",
  ),
  "a require call": testCalling(
    'const { verdictOf: check } = require("./lib/helper.mjs");',
    "check(1);",
  ),
};

const HELPER_BODIES = {
  "in a callback": "  rows.forEach((row) => {\n    assert.equal(row.total, 42);\n  });",
  "in an arrow callback without braces": "  rows.forEach((row) => assert.equal(row.total, 42));",
  "after a stored function":
    "  const add = (row) => row.total + 1;\n  assert.equal(add(rows[0]), 42);",
  "below a condition after a typed function":
    "  function read(id: string): void {}\n  if (rows) {\n    assert.equal(rows[0], 42);\n  }",
  "after a stored method":
    "  const reader = {\n    read() {},\n  };\n  assert.equal(reader.read(), 42);",
};

for (const [place, body] of Object.entries(HELPER_BODIES)) {
  test(`accepts a JS test whose imported helper asserts ${place}`, () => {
    const helper = { path: HELPER_PATH, content: `export function verdictOf(rows) {\n${body}\n}` };
    assert.deepEqual(kindsWithHelper(HELPER_IMPORTS["a named import"], helper), []);
  });
}

for (const [shape, testFile] of Object.entries(HELPER_IMPORTS)) {
  test(`accepts a JS test that asserts in a helper from ${shape}`, () => {
    assert.deepEqual(kindsWithHelper(testFile, ASSERTING_FILE), []);
  });
}

test("reads the TypeScript source of a helper imported by its .js name", () => {
  const testFile = testCalling('import { verdictOf } from "./lib/helper.js";');
  const helper = { path: "src/lib/helper.ts", content: ASSERTING_HELPER };
  assert.deepEqual(kindsWithHelper(testFile, helper), []);
});

function helperHolding(...body) {
  return ["export function verdictOf(total) {", ...body, "}"].join("\n");
}

const HELPERS_WITHOUT_ASSERTION = {
  "only stores a function that asserts": helperHolding(
    "  const job = (id) => {",
    "    assert.ok(id);",
    "  };",
    "  return { job };",
  ),
  "only returns a function that asserts": helperHolding(
    "  return (id) => assert.equal(id, total);",
  ),
  "only returns a method that asserts": helperHolding(
    "  return Object.freeze({",
    "    job(id) {",
    "      assert.ok(id);",
    "    },",
    "  });",
  ),
  "only returns a typed method that asserts": helperHolding(
    "  return {",
    "    job(id: string): Promise<void> {",
    "      assert.ok(id);",
    "    },",
    "  };",
  ),
  "only returns a method with an object type that asserts": helperHolding(
    "  return {",
    "    job(id: string): { id: string } {",
    "      assert.ok(id);",
    "    },",
    "  };",
  ),
  "only declares a function that asserts": helperHolding(
    "  function job(id) {",
    "    assert.ok(id);",
    "  }",
    "  return job;",
  ),
  "holds its assertion in a comment": helperHolding("  /* assert.equal(total, 42); */"),
  "holds no assertion": "export function verdictOf(total) {\n  return total + 1;\n}",
  "only throws on bad input":
    'export function verdictOf(total) {\n  if (!total) throw new TypeError("total");\n}',
  "stands beside an asserting function": `export function verdictOf() {}\n${ASSERTING_HELPER.replace("verdictOf", "other")}`,
  "only passes on a helper of a third file": 'export { verdictOf } from "./third.mjs";',
};

for (const [reason, content] of Object.entries(HELPERS_WITHOUT_ASSERTION)) {
  test(`reports a JS test whose imported helper ${reason}`, () => {
    const testFile = HELPER_IMPORTS["a named import"];
    assert.deepEqual(kindsWithHelper(testFile, { path: HELPER_PATH, content }), ["zero-assertion"]);
  });
}

test("reports a JS test whose imported helper cannot be read", () => {
  const testFile = HELPER_IMPORTS["a named import"];
  assert.deepEqual(
    kindsWithHelper(testFile, { path: "lib/helper.mjs", content: ASSERTING_HELPER }),
    ["zero-assertion"],
  );
});

const TESTS_WITHOUT_A_HELPER_CALL = {
  "imports the helper in a comment": testCalling(
    '/*\nimport { verdictOf } from "./lib/helper.mjs";\n*/',
  ),
  "calls a method with the name of the helper": testCalling(
    NAMED_IMPORT,
    "reader.verdictOf(total);",
  ),
};

for (const [reason, testFile] of Object.entries(TESTS_WITHOUT_A_HELPER_CALL)) {
  test(`reports a JS test that ${reason}`, () => {
    assert.deepEqual(kindsWithHelper(testFile, ASSERTING_FILE), ["zero-assertion"]);
  });
}

test("accepts a JS test that spreads the result of an imported helper", () => {
  const testFile = testCalling(NAMED_IMPORT, "render([...verdictOf(total)]);");
  assert.deepEqual(kindsWithHelper(testFile, ASSERTING_FILE), []);
});

test("reports a JS test that calls an imported helper only below a condition", () => {
  const testFile = testCalling(NAMED_IMPORT, "if (ready) verdictOf(total);");
  assert.deepEqual(kindsWithHelper(testFile, ASSERTING_FILE), ["conditional-assertion"]);
});

function blockedRules(input) {
  const { blockingFindings } = evaluatePolicyRatchets({ mode: "auto", ...input });
  return blockingFindings.map(({ rule }) => rule);
}

test("reads an imported helper that is outside a partial scan", () => {
  const testFile = HELPER_IMPORTS["a named import"];
  const repositoryFiles = [testFile, ASSERTING_FILE];
  const scan = { files: [testFile], repositoryFiles, baseFiles: [] };
  assert.deepEqual(blockedRules(scan), []);
});

test("blocks a change that moves an imported helper and drops its assertion", () => {
  const baseTest = testCalling('import { verdictOf } from "./lib/old.mjs";');
  const headFiles = [
    HELPER_IMPORTS["a named import"],
    { path: HELPER_PATH, content: "export function verdictOf() {}" },
  ];
  const changes = {
    files: headFiles,
    baseFiles: [
      baseTest,
      { path: HELPER_PATH, basePath: "src/lib/old.mjs", content: ASSERTING_HELPER },
    ],
  };
  const scan = { files: headFiles, baseFiles: [baseTest], changes };
  assert.deepEqual(blockedRules(scan), ["cant-fail-test"]);
});

test("reports unconditional JS skips while allowing conditional skips and baselined skips", () => {
  const bad = {
    path: "src/skip.test.mjs",
    content: [
      'import assert from "node:assert/strict";',
      'test.skip("skipped test", () => { assert.equal(1, 1); });',
      'it.skip("skipped it", () => { assert.equal(1, 1); });',
      'describe.skip("skipped suite", () => {});',
      'xit("x-it", () => { assert.equal(1, 1); });',
      'xtest("x-test", () => { assert.equal(1, 1); });',
      'xdescribe("x-describe", () => {});',
      'test("option skip", { skip: true }, () => { assert.equal(1, 1); });',
      'test("multiline option skip", {',
      "  skip: true,",
      "}, () => {",
      "  assert.equal(total, 42);",
      "});",
      'test("multiline conditional option", {',
      '  skip: process.platform === "win32",',
      "}, () => {",
      "  assert.equal(total, 42);",
      "});",
      'test("multiline exempt option", {',
      `  // ${"cant-fail"}-ok: intentional placeholder`,
      "  skip: true,",
      "}, () => {",
      "  assert.equal(total, 42);",
      "});",
      "// test.skip('commented', () => {});",
      'test("conditional option", { skip: process.platform === "win32" }, () => { assert.equal(total, 42); });',
      'test.skip(process.platform === "win32", "Playwright conditional");',
      "",
    ].join("\n"),
  };
  const found = evaluateCantFailTests([bad], "error")
    .filter((f) => f.kind === "unconditional-skip")
    .map((f) => f.line);
  assert.deepEqual(found, [2, 3, 4, 5, 6, 7, 8, 9]);

  const baselined = evaluatePolicyRatchets({
    ratchets: { mode: "auto" },
    files: [bad],
    baseFiles: [bad],
  });
  assert.deepEqual(baselined.blockingFindings, []);

  const grew = evaluatePolicyRatchets({
    ratchets: { mode: "auto" },
    files: [
      {
        ...bad,
        content: `${bad.content}test.skip("newly skipped", () => { assert.equal(total, 42); });\n`,
      },
    ],
    baseFiles: [bad],
  });
  assert.equal(grew.blockingFindings.length, 1);
  assert.equal(grew.blockingFindings[0]?.rule, "cant-fail-test");
});
