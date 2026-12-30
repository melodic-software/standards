import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const Ajv2020 = createRequire(new URL("../../distribution/package.json", import.meta.url))(
  "ajv/dist/2020",
).default;

const DEFAULTS_FILE = "components/check-defaults/check-defaults.json";
const SCHEMA_FILE = "components/check-defaults/check-defaults.schema.json";

const DEFAULTS_REMEDY = `Fix: use the key and value type that ${SCHEMA_FILE} lists. To add a toggle, first merge its support into check-defaults.ts in melodic-software/ci-workflows, then change both files here. To retire one, change both files here, and drop it there after the sync. Not a fix: allowing extra keys, or making the key of an existing check optional.`;
const SCHEMA_REMEDY = `Fix: in ${SCHEMA_FILE}, keep additionalProperties false, list every key in required, and give each toggle the type boolean. Not a fix: changing or removing this test case.`;

const read = (file) => {
  try {
    return JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
  } catch (cause) {
    throw new Error(
      `${file} is not readable JSON: ${cause.message}\nFix: correct the JSON at that place. Not a fix: skipping this test.`,
      { cause },
    );
  }
};

const schema = read(SCHEMA_FILE);
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const toggles = Object.keys(schema.properties.runChecks.properties);
const [someToggle] = toggles;

const validDefaults = () => ({
  staticAnalysis: { mode: "enforcing" },
  runChecks: Object.fromEntries(toggles.map((toggle) => [toggle, true])),
  gitHookBudgetMs: 1,
  commandTiming: { pairs: 1, maxSlowdownSeconds: 1, maxSlowdownPercent: 1, gitHooks: ["pre-push"] },
});

const problemsIn = (candidate) =>
  validate(candidate)
    ? []
    : validate.errors.map(({ instancePath, message, params }) =>
        [instancePath, message, params.additionalProperty].filter(Boolean).join(" "),
      );

test("the committed defaults validate against the schema", () => {
  const problems = problemsIn(read(DEFAULTS_FILE));
  const located = problems.map((problem) => `${DEFAULTS_FILE}: ${problem}`).join("\n");
  assert.deepEqual(problems, [], `${located}\n${DEFAULTS_REMEDY}`);
});

const REJECTED = [
  {
    name: "an unknown toggle",
    change: ({ runChecks }) => Object.assign(runChecks, { unknown: true }),
    problem: "/runChecks must NOT have additional properties unknown",
  },
  {
    name: "an unknown section",
    change: (candidate) => Object.assign(candidate, { ratchets: {} }),
    problem: "must NOT have additional properties ratchets",
  },
  {
    name: "a toggle that is not a boolean",
    change: ({ runChecks }) => Object.assign(runChecks, { [someToggle]: "true" }),
    problem: `/runChecks/${someToggle} must be boolean`,
  },
  {
    name: "an unknown static analysis mode",
    change: ({ staticAnalysis }) => Object.assign(staticAnalysis, { mode: "strict" }),
    problem: "/staticAnalysis/mode must be equal to one of the allowed values",
  },
  {
    name: "an unknown mode for one tool",
    change: ({ staticAnalysis }) =>
      Object.assign(staticAnalysis, { tools: { biome: { mode: "strict" } } }),
    problem: "/staticAnalysis/tools/biome/mode must be equal to one of the allowed values",
  },
  {
    name: "a mode for an unknown tool",
    change: ({ staticAnalysis }) =>
      Object.assign(staticAnalysis, { tools: { eslint: { mode: "auto" } } }),
    problem: "/staticAnalysis/tools property name must be valid",
  },
  {
    name: "a Git hook budget of zero",
    change: (candidate) => Object.assign(candidate, { gitHookBudgetMs: 0 }),
    problem: "/gitHookBudgetMs must be >= 1",
  },
  {
    name: "a Git hook budget that is not a number",
    change: (candidate) => Object.assign(candidate, { gitHookBudgetMs: "3 s" }),
    problem: "/gitHookBudgetMs must be integer",
  },
  {
    name: "a missing Git hook budget",
    change: (candidate) => delete candidate.gitHookBudgetMs,
    problem: "must have required property 'gitHookBudgetMs'",
  },
  ...toggles.map((toggle) => ({
    name: `a missing ${toggle}`,
    change: ({ runChecks }) => delete runChecks[toggle],
    problem: `/runChecks must have required property '${toggle}'`,
  })),
];

test("the schema rejects every wrong or missing key and value", () => {
  const accepted = REJECTED.filter(({ change, problem }) => {
    const candidate = validDefaults();
    change(candidate);
    return !problemsIn(candidate).includes(problem);
  }).map(({ name }) => name);
  assert.deepEqual(
    accepted,
    [],
    `${SCHEMA_FILE} does not reject: ${accepted.join(", ")}\n${SCHEMA_REMEDY}`,
  );
});
