import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const Ajv2020 = createRequire(new URL("../../distribution/package.json", import.meta.url))(
  "ajv/dist/2020",
).default;

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));

const defaults = read("./check-defaults.json");
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(
  read("./check-defaults.schema.json"),
);

const problemsIn = (candidate) =>
  validate(candidate)
    ? []
    : validate.errors.map(({ instancePath, message, params }) => {
        const key = params.additionalProperty;
        return [`check-defaults.json${instancePath}`, message, key].filter(Boolean).join(" ");
      });

const REMEDY =
  "Fix: use the key and value type that check-defaults.schema.json lists. For a new toggle, add it to both files. Not a fix: allowing extra keys or dropping a required one in the schema.";

test("the committed defaults validate against the schema", () => {
  const problems = problemsIn(defaults);
  assert.deepEqual(problems, [], `${problems.join("\n")}\n${REMEDY}`);
});

const REJECTED = [
  {
    name: "an unknown toggle",
    change: (copy) => Object.assign(copy.runChecks, { typo: true }),
    problem: "check-defaults.json/runChecks must NOT have additional properties typo",
  },
  {
    name: "an unknown section",
    change: (copy) => Object.assign(copy, { ratchets: {} }),
    problem: "check-defaults.json must NOT have additional properties ratchets",
  },
  {
    name: "a missing toggle",
    change: (copy) => delete copy.runChecks.typos,
    problem: "check-defaults.json/runChecks must have required property 'typos'",
  },
  {
    name: "a toggle that is not a boolean",
    change: (copy) => Object.assign(copy.runChecks, { typos: "true" }),
    problem: "check-defaults.json/runChecks/typos must be boolean",
  },
  {
    name: "an unknown static analysis mode",
    change: (copy) => Object.assign(copy.staticAnalysis, { mode: "strict" }),
    problem: "check-defaults.json/staticAnalysis/mode must be equal to one of the allowed values",
  },
];

for (const { name, change, problem } of REJECTED) {
  test(`${name} is rejected`, () => {
    const copy = structuredClone(defaults);
    change(copy);
    assert.deepEqual(problemsIn(copy), [problem]);
  });
}
