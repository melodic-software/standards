import assert from "node:assert/strict";
import test from "node:test";

import { evaluateNamingFailingFile } from "./lib/failing-file.mjs";

const fileOf = (path, content = "") => ({ path, content });
const VALID = ["a.md", "b.md", "c.md"].map((path) => fileOf(path));
const BROKEN = fileOf("broken.json", "broken");

function evaluate({ files, changes }) {
  const read = [...files, ...(changes?.baseFiles ?? [])];
  if (read.some(({ content }) => content === "broken")) throw new Error("cannot read");
  return read.length;
}

test("the result of an evaluation that succeeds is returned as it is", () => {
  assert.equal(evaluateNamingFailingFile(evaluate, { files: VALID }), VALID.length);
});

for (const [name, input] of [
  ["one of several files", { files: [...VALID, BROKEN] }],
  ["the only file", { files: [BROKEN] }],
  [
    "a deleted file next to one edited file",
    { files: [VALID[0]], changes: { baseFiles: [BROKEN] } },
  ],
]) {
  test(`the error names the file that causes it: ${name}`, () => {
    assert.throws(() => evaluateNamingFailingFile(evaluate, input), {
      message: "cannot check broken.json: cannot read",
    });
  });
}

for (const [name, leastFiles] of [
  ["no file", 0],
  ["two files together", 2],
]) {
  test(`the error of ${name} is kept`, () => {
    const original = new Error("not one file");
    const failing = ({ files }) => {
      if (files.length >= leastFiles) throw original;
    };
    assert.throws(
      () => evaluateNamingFailingFile(failing, { files: VALID.slice(0, 2) }),
      (error) => error === original,
    );
  });
}
