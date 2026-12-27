import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { assertPureVendorModule, scanJsModule } from "./vendor-module-purity.mjs";

const withDollars = (text) => text.split("#").join("$");

describe("vendor purity lexical scanner", () => {
  test("rejects string-masked block comments, multiline imports, same-line imports, and parent escapes", () => {
    for (const bad of [
      'const a = "/*";\nimport "node:fs";\nfetch("https://evil.test");\nimport("node:child_process");\nconst b = "*/";\n',
      'import {\n  readFileSync\n} from "ajv";\n',
      'export {\n  secret\n} from "../../outside.js";\n',
      'const x = 1; import "ajv";\n',
      'const y = `/*`; import "node:os"; const z = `*/`;\n',
    ]) {
      assert.throws(() => assertPureVendorModule("configuration/bad.js", bad));
    }
  });

  test("rejects a static node: builtin import", () => {
    assert.throws(
      () =>
        assertPureVendorModule("configuration/bad.js", 'import { readFileSync } from "node:fs";\n'),
      /forbidden node:\* builtin import/,
    );
  });

  test("rejects a bare package specifier and dot-only specifiers", () => {
    assert.throws(
      () => assertPureVendorModule("configuration/bad.js", 'import Ajv from "ajv";\n'),
      /non-relative import "ajv" is forbidden/,
    );
    assert.throws(
      () => assertPureVendorModule("configuration/bad.js", 'import x from ".";\n'),
      /non-relative import "\." is forbidden/,
    );
  });

  test("rejects dynamic import, require, eval, Function, and prototype constructor chains", () => {
    for (const bad of [
      withDollars('export const v = `#{import("./x.js")}`;\n'),
      'export const x = require("./x.js");\n',
      'export const y = eval("1+1");\n',
      'export const indirect = (0, eval)("1+1");\n',
      'export const opt = eval?.("1+1");\n',
      "export const alias = eval;\n",
      'export const z = Function("return 1")();\n',
      "export const fnAlias = Function;\n",
      'export const ctor = [].constructor.constructor("return 1")();\n',
      'export const bracketCtor = []["constructor"]["constructor"]("return 1")();\n',
      'export const tplCtor = [][`constructor`][`constructor`]("return 1")();\n',
      'const { constructor: C } = []; export const destructCtor = C("return 1")();\n',
    ]) {
      assert.throws(
        () => assertPureVendorModule("configuration/bad.js", bad),
        /forbidden (?:dynamic import\/require\/eval|computed access|template-keyed computed access)/,
      );
    }
  });

  test("rejects forbidden host globals including globalThis, global, self, and template interpolations", () => {
    for (const bad of [
      withDollars("export const v = `#{fetch('./x.js')}`;\n"),
      "export const env = process.env.SECRET;\n",
      'export const ws = new WebSocket("wss://example.test");\n',
      "export const xhr = new XMLHttpRequest();\n",
      "export const cp = child_process;\n",
      'export const gt = globalThis["fetch"]("https://evil.test");\n',
      'export const g = global["process"];\n',
      "export const s = self;\n",
    ]) {
      assert.throws(
        () => assertPureVendorModule("configuration/bad.js", bad),
        /forbidden host global/,
      );
    }
  });

  test("rejects a relative import escaping the vendored bundle root including URL-encoded and JS-escaped segments", () => {
    for (const bad of [
      'export { secret } from "../../outside.js";\n',
      'import "./%2e%2e/%2e%2e/outside.js";\n',
      'import "./%2E%2E/%2E%2E/outside.js";\n',
      'import "\\u002e\\u002e/\\u002e\\u002e/outside.js";\n',
      'import "\\x2e\\x2e/\\x2e\\x2e/outside.js";\n',
      'import "./%2f..%2f..%2foutside.js";\n',
    ]) {
      assert.throws(
        () => assertPureVendorModule("configuration/bad.js", bad),
        /parent escape import/,
      );
    }
    assert.throws(
      () => assertPureVendorModule("configuration/bad.js", 'import x from "\\u0061jv";\n'),
      /non-relative import "ajv" is forbidden/,
    );
  });

  test("does not mistake division after object expressions, keyword properties, or postfix operators for a regex literal", () => {
    for (const bad of [
      'export const x = {} / fetch("https://evil.test") / 2;\n',
      'export const p = { return: 1 }.return / fetch("https://evil.test") / 2;\n',
      'export const y = (function () {}) / fetch("https://evil.test") / 2;\n',
      'let n = 1; export const z = n++ / fetch("https://evil.test") / 2;\n',
      "let m = 1; export const w = m-- / process.exit(1) / 2;\n",
    ]) {
      assert.throws(
        () => assertPureVendorModule("configuration/bad.js", bad),
        /forbidden host global/,
      );
    }
  });

  test("a regex after a block, expression keyword, ASI break, or template interpolation cannot swallow later code", () => {
    for (const bad of [
      'if (a) {}\n/"/.test(s), fetch("https://evil.test");\n',
      'export const f = (s) => { return /"/.test(s) && fetch("https://evil.test"); };\n',
      'do { break\n/"/; } while(false); fetch("https://evil.test");\n',
      '#!/usr/bin/env /*\nfetch("https://evil.test");\n',
      'const s = "a\\\r\n"; fetch("https://evil.test");\n',
      withDollars('export const t = `#{/"/.test(s) && fetch("https://evil.test")}`;\n'),
    ]) {
      assert.throws(
        () => assertPureVendorModule("configuration/bad.js", bad),
        /forbidden host global/,
      );
    }
  });

  test("validates side-effect imports after multiline block comments and do-while ASI boundaries", () => {
    assert.throws(
      () =>
        assertPureVendorModule(
          "configuration/bad.js",
          'export const a = 1 /*\n*/ import "../../outside.js";\n',
        ),
      /parent escape import/,
    );
    assert.throws(
      () => assertPureVendorModule("configuration/bad.js", 'export const x=1/*\n*/import "fs";\n'),
      /non-relative import "fs" is forbidden/,
    );
    assert.throws(
      () => assertPureVendorModule("configuration/bad.js", 'do {} while(false) import "fs";\n'),
      /non-relative import "fs" is forbidden/,
    );
  });

  test("rejects unicode-escaped forbidden identifiers and non-LF line comment terminators", () => {
    assert.throws(
      () =>
        assertPureVendorModule(
          "configuration/bad.js",
          'export const x = f\\u0065tch("https://example.test");\n',
        ),
      /forbidden host global/,
    );
    assert.throws(
      () => assertPureVendorModule("configuration/bad.js", 'export const y = \\u{65}val("1+1");\n'),
      /forbidden dynamic import\/require\/eval/,
    );
    for (const term of ["\r", "\u2028", "\u2029"]) {
      assert.throws(
        () =>
          assertPureVendorModule(
            "configuration/bad.js",
            `// comment${term}fetch("https://example.test");\n`,
          ),
        /forbidden host global/,
      );
    }
  });

  test("permits internal vendor relative imports and genuine comments", () => {
    assert.doesNotThrow(() =>
      assertPureVendorModule(
        "configuration/loader.js",
        '/* comment with import "ajv" and fetch("x") */\n// another node:fs comment\nimport { X } from "../kernel/index.js";\n',
      ),
    );
  });

  test("scans templates, comments, literals, and regexes into stripped and skeleton text", () => {
    for (const [source, stripped, skeleton, literals] of [
      ["`a#{b}c`;", "`a#{b}c`;", "`@T@#{b}@T@`;", []],
      ["`a#{`x#{{ y: 1 }}`}z`", "`a#{`x#{{ y: 1 }}`}z`", "`@T@#{`@T@#{{ y: 1 }}@T@`}@T@`", []],
      ["`a\\`b\\${c`;", "`a\\`b\\${c`;", "`@T@`;", []],
      ["`open", "`open", "`@T@", []],
      ["`open\\", "`open\\", "`@T@", []],
      ["a(); // note\nb();", "a();  \nb();", "a();  \nb();", []],
      ["a /* x */ + /* open", "a   +  ", "a   +  ", []],
      ["a(); // end", "a();  ", "a();  ", []],
      ["f('x', /[/]\"/g);", "f('x', /[/]\"/g);", "f(@S0@, /re/g);", ["x"]],
    ]) {
      assert.deepEqual(scanJsModule(withDollars(source)), {
        stripped: withDollars(stripped),
        skeleton: withDollars(skeleton),
        literals,
      });
    }
  });

  test("reports the first bad specifier the same way on repeated calls", () => {
    const source = 'import a from "./a.js";\nimport b from "ajv";\nimport c from "zod";\n';
    for (let i = 0; i < 2; i += 1) {
      assert.throws(() => assertPureVendorModule("kernel/bad.js", source), {
        message: 'kernel/bad.js: non-relative import "ajv" is forbidden',
      });
    }
  });
});
