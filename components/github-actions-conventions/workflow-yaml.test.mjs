import assert from "node:assert/strict";
import test from "node:test";

import {
  escapeWorkflowData,
  escapeWorkflowProperty,
  parseWorkflow,
  parseWorkflowDocument,
  readJobLines,
  WorkflowYamlError,
} from "./workflow-yaml.mjs";

test("parseWorkflowDocument strips a single leading document marker and preserves job lines", () => {
  const source = [
    "# comment",
    "---",
    "name: CI",
    "jobs:",
    "  lint:",
    "    runs-on: ubuntu-slim",
    "  test:",
    "    runs-on: ubuntu-24.04",
  ].join("\n");

  const doc = parseWorkflowDocument(source);
  assert.equal(doc.name, "CI");
  assert.deepEqual(Object.keys(doc.jobs), ["lint", "test"]);

  const lines = readJobLines(source);
  assert.equal(lines.get("lint"), 5);
  assert.equal(lines.get("test"), 7);
});

test("parseWorkflow supports anchors/aliases and rejects unsafe YAML constructs", () => {
  const withAlias = ["defaults: &shared", "  shell: bash", "copy: *shared"].join("\n");
  assert.deepEqual(parseWorkflow(withAlias), {
    defaults: { shell: "bash" },
    copy: { shell: "bash" },
  });

  const invalidCases = [
    ["tab indentation", "jobs:\n\tbuild: true\n", /tab indentation/u],
    ["duplicate key", "a: 1\na: 2\n", /duplicate key 'a'/u],
    ["merge key", "a: &x\n  k: 1\nb:\n  <<: *x\n", /merge keys are not supported/u],
    ["undefined alias", "a: *missing\n", /undefined alias/u],
    ["multi-document marker", "a: 1\n---\nb: 2\n", /document markers are not supported/u],
    ["explicit tag", "a: !!str hello\n", /unsupported node indicator/u],
  ];
  for (const [label, source, pattern] of invalidCases) {
    assert.throws(
      () => parseWorkflow(source),
      (error) => {
        assert.ok(error instanceof WorkflowYamlError, label);
        assert.match(error.message, pattern, label);
        return true;
      },
    );
  }
});

test("escapeWorkflowData and escapeWorkflowProperty encode command metacharacters", () => {
  assert.equal(escapeWorkflowData("50%\r\nnext"), "50%25%0D%0Anext");
  assert.equal(escapeWorkflowProperty("a:b,c%d"), "a%3Ab%2Cc%25d");
});
