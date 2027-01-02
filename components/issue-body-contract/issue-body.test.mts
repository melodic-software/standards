import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import {
  CONTRACT_PATH,
  type IssueBodyContract,
  type IssueSectionDefinition,
  type IssueTypeDefinition,
  type IssueTypeKey,
  loadIssueBodyContract,
  parseBodySections,
  type RequirementStage,
  renderContractIssueBody,
  validateIssueBody,
} from "./issue-body.mts";

const COMMITTED_CONTRACT = loadIssueBodyContract();

const VALID_BUG_SECTIONS = {
  summary: "The scheduled workflow `nightly.yml` fails for everyone who waits for its report.",
  environment: { version: "v4.2.0" },
  reproduction: { steps: "Open the latest run." },
  "acceptance-criteria":
    "Every listed workflow passes its next scheduled run. Proof: daily audit closes this issue.",
  "expected-behavior": "Scheduled workflows succeed within two cycles.",
  "actual-behavior": "Workflow `nightly.yml` failed on 2026-12-29 and 2026-12-30.",
  diagnosis: { "root-cause": "Unknown" },
} as const;

const VALID_TASK_SECTIONS = {
  summary: "Every issue renderer uses the shared issue-body contract.",
  motivation: "Each renderer repeats the headings today.",
  "acceptance-criteria":
    "All renderers import `issue-body.mts`. Proof: `npm run test:issue-templates` passes.",
} as const;

function writeTempFile(t: TestContext, name: string, content: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "issue-body-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, name);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

test("loadIssueBodyContract loads and caches the committed contract", () => {
  const first = loadIssueBodyContract();
  const second = loadIssueBodyContract(CONTRACT_PATH);
  assert.strictEqual(first, second);
  assert.equal(first.schemaVersion, 2);
  assert.deepEqual(first.headingLevels, [2, 3]);
  assert.deepEqual(Object.keys(first.types), ["bug", "feature", "task"]);
});

test("loadIssueBodyContract throws clearly for missing, unparsable, or invalid files", (t) => {
  const missing = path.join(os.tmpdir(), `missing-contract-${String(process.pid)}.json`);
  assert.throws(() => loadIssueBodyContract(missing), /Failed to read issue body contract/u);

  const malformed = writeTempFile(t, "bad.json", "{not json");
  assert.throws(() => loadIssueBodyContract(malformed), /Failed to parse issue body contract/u);

  const invalid = writeTempFile(
    t,
    "invalid.json",
    JSON.stringify({
      schemaVersion: 1,
      headingLevels: [],
      sections: { summary: { heading: "", requiredFrom: "later", description: "" } },
      types: {
        bug: {
          name: "Bug",
          about: "About",
          template: "bug.md",
          nativeType: "Bug",
          sections: ["summary", "missing"],
        },
      },
    }),
  );
  assert.throws(
    () => loadIssueBodyContract(invalid),
    /Invalid issue body contract.*schemaVersion.*headingLevels.*requiredFrom.*missing/u,
  );
});

test("renderContractIssueBody emits sections and lines in contract order with optional marker and trailing newline", () => {
  const marker = "<!-- org/repo tracker -->";
  const body = renderContractIssueBody({
    type: "bug",
    marker,
    sections: {
      "out-of-scope": "Workflows that are disabled.",
      ...VALID_BUG_SECTIONS,
      reproduction: { frequency: "2 of 2", steps: "1. Open the latest run.\n2. Read its log." },
    },
  });

  assert.ok(body.startsWith(`${marker}\n\n`));
  assert.ok(body.endsWith("\n") && !body.endsWith("\n\n"));
  assert.deepEqual(
    parseBodySections(body).map((section) => section.heading),
    [
      "Summary",
      "Environment",
      "Reproduction",
      "Expected behavior",
      "Actual behavior",
      "Acceptance criteria",
      "Out of scope",
      "Diagnosis",
    ],
  );
  assert.equal(
    parseBodySections(body)[2]?.content,
    "**Steps:**\n\n1. Open the latest run.\n2. Read its log.\n\n**Reproducibility:** 2 of 2",
  );
  assert.deepEqual(validateIssueBody(body, { type: "bug" }), []);
});

test("renderContractIssueBody derives heading level and text from the contract", () => {
  const contract: IssueBodyContract = {
    schemaVersion: 2,
    headingLevels: [3, 4],
    templateComment: "Write the content.",
    comments: COMMITTED_CONTRACT.comments,
    sections: {
      summary: { heading: "Summary", requiredFrom: "filing", description: "Short summary." },
      proof: { heading: "Proof", requiredFrom: "ready", description: "Verification." },
    },
    types: {
      task: {
        name: "Task",
        about: "Task",
        template: "task.md",
        nativeType: "Task",
        sections: ["summary", "proof"],
      },
    },
  };
  const body = renderContractIssueBody({
    type: "task",
    sections: { proof: "Unit tests pass.", summary: "Update contract consumer." },
    contract,
  });

  assert.equal(body, "### Summary\n\nUpdate contract consumer.\n\n### Proof\n\nUnit tests pass.\n");
  assert.deepEqual(validateIssueBody(body, { type: "task", contract }), []);
});

test("renderContractIssueBody wraps folded sections in details and parseBodySections round-trips them", () => {
  const body = renderContractIssueBody({
    type: "task",
    sections: {
      ...VALID_TASK_SECTIONS,
      context: "Existing automation renders markdown directly.",
      "decision-log": "- 2026-12-30: Adopt shared contract renderer.",
    },
  });

  assert.ok(
    body.includes(
      "<details>\n<summary>Decision log</summary>\n\n- 2026-12-30: Adopt shared contract renderer.\n\n</details>\n",
    ),
  );

  const parsed = parseBodySections(body);
  assert.deepEqual(parsed, [
    { heading: "Summary", level: 2, content: VALID_TASK_SECTIONS.summary },
    { heading: "Motivation", level: 2, content: VALID_TASK_SECTIONS.motivation },
    {
      heading: "Acceptance criteria",
      level: 2,
      content: VALID_TASK_SECTIONS["acceptance-criteria"],
    },
    { heading: "Context", level: 2, content: "Existing automation renders markdown directly." },
    {
      heading: "Decision log",
      level: undefined,
      content: "- 2026-12-30: Adopt shared contract renderer.",
    },
  ]);
  assert.deepEqual(validateIssueBody(body, { type: "task" }), []);
});

test("renderContractIssueBody rejects unknown types, unknown sections, empty values, and missing required sections", () => {
  assert.throws(
    () =>
      renderContractIssueBody({ type: "toString" as IssueTypeKey, sections: VALID_TASK_SECTIONS }),
    /Unknown issue type "toString"/u,
  );
  assert.throws(
    () =>
      renderContractIssueBody({
        type: "bug",
        sections: { ...VALID_BUG_SECTIONS, severity: "medium" },
      }),
    /Unknown section "severity" for issue type "bug"/u,
  );
  assert.throws(
    () =>
      renderContractIssueBody({
        type: "task",
        sections: { ...VALID_TASK_SECTIONS, "expected-behavior": "Not allowed on task." },
      }),
    /Unknown section "expected-behavior" for issue type "task"/u,
  );
  assert.throws(
    () =>
      renderContractIssueBody({
        type: "task",
        sections: { ...VALID_TASK_SECTIONS, context: "   \n\t  " },
      }),
    /Section "context" for issue type "task" must not be empty/u,
  );
  assert.throws(
    () =>
      renderContractIssueBody({
        type: "bug",
        sections: { ...VALID_BUG_SECTIONS, environment: { version: " " } },
      }),
    /Section "environment" for issue type "bug" must not be empty/u,
  );
  assert.throws(
    () =>
      renderContractIssueBody({
        type: "bug",
        sections: { ...VALID_BUG_SECTIONS, environment: { Version: "v4.2.0" } },
      }),
    /Unknown line "Version" in section "Environment"/u,
  );
  for (const key of ["acceptance-criteria", "summary"]) {
    const sections = Object.fromEntries(
      Object.entries(VALID_BUG_SECTIONS).filter(([name]) => name !== key),
    );
    assert.throws(
      () => renderContractIssueBody({ type: "bug", sections }),
      new RegExp(`Missing required section "${key}" for issue type "bug"`, "u"),
    );
  }
});

test("parseBodySections ignores headings inside backtick and tilde fenced code blocks", () => {
  const body = [
    "## Summary",
    "",
    "Keep parser immune to untrusted findings.",
    "",
    "## Actual behavior",
    "",
    "````markdown",
    "## Severity",
    "```text",
    "### Fix",
    "~~~",
    "## Still inside 4-backtick fence",
    "```not-a-closing-fence",
    "````",
    "",
    "~~~~text",
    "## Severity justification",
    "```",
    "~~~",
    "### Still inside 4-tilde fence",
    "~~~~",
    "",
    "#### Nested heading stays inside section content",
    "    ## Indented four spaces is not a heading",
    "",
    "### Context ###",
    "",
    "```not`a`fence",
    "## Expected behavior",
    "",
    "Expected line.",
  ].join("\r\n");

  const parsed = parseBodySections(body);
  assert.deepEqual(
    parsed.map(({ heading, level }) => ({ heading, level })),
    [
      { heading: "Summary", level: 2 },
      { heading: "Actual behavior", level: 2 },
      { heading: "Context", level: 3 },
      { heading: "Expected behavior", level: 2 },
    ],
  );
  assert.ok(parsed[1]?.content.includes("## Severity"));
  assert.ok(parsed[1]?.content.includes("### Fix"));
  assert.ok(parsed[1]?.content.includes("#### Nested heading stays inside section content"));
});

test("parseBodySections preserves internal details blocks while stripping folded section wrappers", () => {
  const body = [
    "## Summary",
    "",
    "Preserve user details inside content.",
    "",
    "<details>",
    "<summary>Logs</summary>",
    "",
    "line 1",
    "",
    "</details>",
    "",
    "<details>",
    "<summary>Decision log</summary>",
    "",
    "- Keep it.",
    "",
    "</details>",
  ].join("\n");

  const parsed = parseBodySections(body);
  assert.equal(parsed.length, 2);
  assert.ok(parsed[0]?.content.includes("<summary>Logs</summary>"));
  assert.ok(parsed[0]?.content.endsWith("</details>"));
  assert.equal(parsed[1]?.heading, "Decision log");
  assert.equal(parsed[1]?.content, "- Keep it.");
});

test("validateIssueBody rejects missing, empty, duplicate, and unknown headings and honors requiredStages", () => {
  const filingOnly = [
    "### summary",
    "",
    "The audit passes.",
    "",
    "## Motivation",
    "",
    "It fails today.",
  ].join("\n");

  assert.deepEqual(validateIssueBody(filingOnly, { type: "task", requiredStages: ["filing"] }), []);
  assert.deepEqual(validateIssueBody(filingOnly, { type: "task" }), [
    'Missing required section "Acceptance criteria"',
  ]);

  const broken = [
    "## Summary",
    "",
    "   ",
    "",
    "### summary",
    "",
    "Duplicate summary.",
    "",
    "## Severity",
    "",
    "medium",
    "",
    "## Fix",
    "",
    "Do something.",
  ].join("\n");

  const errors = validateIssueBody(broken, { type: "task" });
  assert.ok(errors.some((error) => /Required section "Summary" must not be empty/u.test(error)));
  assert.ok(errors.some((error) => /Duplicate heading "summary"/u.test(error)));
  assert.ok(errors.some((error) => /Unknown heading "Severity"/u.test(error)));
  assert.ok(errors.some((error) => /Unknown heading "Fix"/u.test(error)));
  assert.ok(errors.some((error) => /Missing required section "Acceptance criteria"/u.test(error)));
});

test("validateIssueBody rejects _No response_ outside fenced code blocks but allows it inside fences", () => {
  const validWithFencedSentinel = renderContractIssueBody({
    type: "task",
    sections: {
      ...VALID_TASK_SECTIONS,
      context: "```text\n_No response_\n```\n\n~~~text\n_No response_\n~~~",
    },
  });
  assert.deepEqual(validateIssueBody(validWithFencedSentinel, { type: "task" }), []);

  const invalidOutsideFence = renderContractIssueBody({
    type: "task",
    sections: { ...VALID_TASK_SECTIONS, context: "_No response_" },
  });
  assert.deepEqual(validateIssueBody(invalidOutsideFence, { type: "task" }), [
    'Body must not contain "_No response_"',
  ]);

  const invalidInPreamble = `_No response_\n\n${renderContractIssueBody({
    type: "task",
    sections: VALID_TASK_SECTIONS,
  })}`;
  assert.deepEqual(validateIssueBody(invalidInPreamble, { type: "task" }), [
    'Body must not contain "_No response_"',
  ]);
});

function createPrng(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int(min: number, max: number): number {
      return min + Math.floor(next() * (max - min + 1));
    },
    bool(probability = 0.5): boolean {
      return next() < probability;
    },
    pick<T>(items: readonly T[]): T {
      const item = items[Math.floor(next() * items.length)];
      if (item === undefined) {
        throw new Error("Cannot pick from empty array");
      }
      return item;
    },
    shuffle<T>(items: readonly T[]): T[] {
      const copy = [...items];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(next() * (i + 1));
        const current = copy[i];
        const target = copy[j];
        if (current !== undefined && target !== undefined) {
          copy[i] = target;
          copy[j] = current;
        }
      }
      return copy;
    },
  };
}

type Prng = ReturnType<typeof createPrng>;

const HEADING_WORDS = [
  "Alpha",
  "Behavior",
  "Context",
  "Decisions",
  "Evidence",
  "Impact",
  "Motivation",
  "Notes",
  "Proof",
  "Scope",
  "Steps",
  "Verification",
] as const;

const STAGES: readonly RequirementStage[] = ["filing", "ready", "never"];
const ISSUE_TYPES: readonly IssueTypeKey[] = ["bug", "feature", "task"];

function generateSyntheticContract(rng: Prng): IssueBodyContract {
  const levels = rng.shuffle([1, 2, 3, 4, 5, 6]).slice(0, rng.int(1, 3));
  const sectionCount = rng.int(4, 9);
  const words = rng.shuffle(HEADING_WORDS).slice(0, sectionCount);
  const sections: Record<string, IssueSectionDefinition> = {};
  const keys: string[] = [];

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] ?? "Section";
    const key = `${word.toLowerCase()}-${String(i)}`;
    keys.push(key);
    const base: IssueSectionDefinition = {
      heading: `${word} ${String(i + 1)}`,
      requiredFrom: rng.pick(STAGES),
      description: `Describe ${word.toLowerCase()} details.`,
    };
    sections[key] = rng.bool(0.25) ? { ...base, folded: true } : base;
  }

  const types: Record<string, IssueTypeDefinition> = {};
  for (const typeKey of ISSUE_TYPES) {
    const subset = rng.shuffle(keys).slice(0, rng.int(2, keys.length));
    types[typeKey] = {
      name: typeKey,
      about: `About ${typeKey}`,
      template: `${typeKey}.md`,
      nativeType: typeKey,
      sections: subset,
    };
  }

  return {
    schemaVersion: 2,
    headingLevels: levels,
    templateComment: "Write the content.",
    comments: COMMITTED_CONTRACT.comments,
    sections,
    types,
  };
}

function buildSectionInput(
  rng: Prng,
  contract: IssueBodyContract,
  type: IssueTypeKey,
): { readonly input: Record<string, string>; readonly expectedOrder: string[] } {
  const typeDef = contract.types[type];
  if (typeDef === undefined) {
    throw new Error(`Missing type ${type}`);
  }
  const chosen = new Set<string>();
  for (const key of typeDef.sections) {
    const def = contract.sections[key];
    if (def === undefined) {
      continue;
    }
    if (def.requiredFrom === "filing" || def.requiredFrom === "ready" || rng.bool(0.5)) {
      chosen.add(key);
    }
  }
  if (chosen.size === 0) {
    const fallback = typeDef.sections[0];
    if (fallback !== undefined) {
      chosen.add(fallback);
    }
  }

  const input: Record<string, string> = {};
  for (const key of rng.shuffle([...chosen])) {
    input[key] = `Content for ${key} (${String(rng.int(1, 9999))}).`;
  }
  const expectedOrder = typeDef.sections.filter((key) => chosen.has(key));
  return { input, expectedOrder };
}

test("property: rendered synthetic contracts round-trip through parseBodySections and validateIssueBody", () => {
  const rng = createPrng(0x5eeda11d);

  for (let iteration = 0; iteration < 80; iteration += 1) {
    const contract = generateSyntheticContract(rng);
    const type = rng.pick(ISSUE_TYPES);
    const { input, expectedOrder } = buildSectionInput(rng, contract, type);
    const marker = rng.bool(0.5) ? `<!-- seed-${String(iteration)} -->` : undefined;

    const body = renderContractIssueBody({
      type,
      sections: input,
      contract,
      ...(marker === undefined ? {} : { marker }),
    });

    assert.ok(body.endsWith("\n") && !body.endsWith("\n\n"));
    if (marker !== undefined) {
      assert.ok(body.startsWith(`${marker}\n\n`));
    }

    const parsed = parseBodySections(body, contract);
    assert.deepEqual(
      parsed.map((section) => section.heading),
      expectedOrder.map((key) => contract.sections[key]?.heading),
    );
    assert.deepEqual(
      parsed.map((section) => section.level),
      expectedOrder.map((key) =>
        contract.sections[key]?.folded === true ? undefined : contract.headingLevels[0],
      ),
    );
    assert.deepEqual(
      parsed.map((section) => section.content),
      expectedOrder.map((key) => input[key]?.trim()),
    );
    assert.deepEqual(validateIssueBody(body, { type, contract }), []);
  }
});

test("property: contract mutations (add required, remove allowed, rename heading) are caught", () => {
  const rng = createPrng(0x13579bdf);

  for (let iteration = 0; iteration < 60; iteration += 1) {
    const contract = generateSyntheticContract(rng);
    const type = rng.pick(ISSUE_TYPES);
    const typeDef = contract.types[type];
    assert.ok(typeDef !== undefined);
    const { input, expectedOrder } = buildSectionInput(rng, contract, type);
    const body = renderContractIssueBody({ type, sections: input, contract });
    assert.deepEqual(validateIssueBody(body, { type, contract }), []);

    const addedStage: RequirementStage = rng.bool() ? "filing" : "ready";
    const addedContract: IssueBodyContract = {
      ...contract,
      sections: {
        ...contract.sections,
        "added-required": {
          heading: `Added Required ${String(iteration)}`,
          requiredFrom: addedStage,
          description: "Newly required section.",
        },
      },
      types: {
        ...contract.types,
        [type]: { ...typeDef, sections: [...typeDef.sections, "added-required"] },
      },
    };
    assert.throws(() =>
      renderContractIssueBody({ type, sections: input, contract: addedContract }),
    );
    const addedErrors = validateIssueBody(body, { type, contract: addedContract });
    assert.ok(
      addedErrors.some((error) => error.includes(`Added Required ${String(iteration)}`)),
      addedErrors.join("\n"),
    );

    if (expectedOrder.length >= 2) {
      const removedKey = rng.pick(expectedOrder);
      const removedContract: IssueBodyContract = {
        ...contract,
        types: {
          ...contract.types,
          [type]: { ...typeDef, sections: typeDef.sections.filter((key) => key !== removedKey) },
        },
      };
      assert.throws(() =>
        renderContractIssueBody({ type, sections: input, contract: removedContract }),
      );
      const removedHeading = contract.sections[removedKey]?.heading ?? "";
      const removedErrors = validateIssueBody(body, { type, contract: removedContract });
      assert.ok(
        removedErrors.some((error) => error.includes(`Unknown heading "${removedHeading}"`)),
        removedErrors.join("\n"),
      );
    }

    const renamedKey = rng.pick(expectedOrder);
    const originalDef = contract.sections[renamedKey];
    assert.ok(originalDef !== undefined);
    const newHeading = `Renamed Heading ${String(iteration)}`;
    const renamedContract: IssueBodyContract = {
      ...contract,
      sections: { ...contract.sections, [renamedKey]: { ...originalDef, heading: newHeading } },
    };
    const renamedBody = renderContractIssueBody({
      type,
      sections: input,
      contract: renamedContract,
    });
    assert.ok(
      renamedBody.includes(
        originalDef.folded === true
          ? `<summary>${newHeading}</summary>`
          : `${"#".repeat(contract.headingLevels[0] ?? 2)} ${newHeading}`,
      ),
    );
    assert.deepEqual(validateIssueBody(renamedBody, { type, contract: renamedContract }), []);
    if (originalDef.folded !== true) {
      const staleErrors = validateIssueBody(body, { type, contract: renamedContract });
      assert.ok(
        staleErrors.some((error) => error.includes(`Unknown heading "${originalDef.heading}"`)),
        staleErrors.join("\n"),
      );
    }
  }
});

test("property: untrusted headings and sentinels inside fenced blocks never break parsing or validation", () => {
  const rng = createPrng(0x2468ace0);
  const untrustedSnippets = [
    "## Severity\n\nhigh",
    "## Fix\n\nPatch it.",
    "### Severity justification\n\nCritical",
    "# Top level\n## Summary\n### Actual behavior",
    "_No response_",
    "## Severity\n_No response_\n### Fix",
  ] as const;

  for (let iteration = 0; iteration < 60; iteration += 1) {
    const contract = generateSyntheticContract(rng);
    const type = rng.pick(ISSUE_TYPES);
    const { input, expectedOrder } = buildSectionInput(rng, contract, type);
    const targetKey = rng.pick(expectedOrder);
    const fenceChar = rng.bool() ? "`" : "~";
    const fenceLength = rng.int(3, 6);
    const outerFence = fenceChar.repeat(fenceLength);
    const otherFence = (fenceChar === "`" ? "~" : "`").repeat(fenceLength);
    const shorterFence = fenceChar.repeat(Math.max(3, fenceLength - 1));
    const snippet = rng.pick(untrustedSnippets);
    const innerLines = [
      snippet,
      otherFence,
      ...(fenceLength > 3 ? [shorterFence] : []),
      `${outerFence}not-closing`,
      "## Severity",
      "## Fix",
    ];
    const fencedPayload = `${outerFence}text\n${innerLines.join("\n")}\n${outerFence}`;
    const taintedInput = { ...input, [targetKey]: `Observed output:\n\n${fencedPayload}` };

    const body = renderContractIssueBody({ type, sections: taintedInput, contract });
    const parsed = parseBodySections(body, contract);
    assert.deepEqual(
      parsed.map((section) => section.heading),
      expectedOrder.map((key) => contract.sections[key]?.heading),
    );
    assert.deepEqual(validateIssueBody(body, { type, contract }), []);
  }
});

test("committed contract rejects legacy non-contract audit headings", () => {
  const legacyBody = [
    "## Reproduction",
    "",
    "Run the check.",
    "",
    "## Expected behavior",
    "",
    "Check passes.",
    "",
    "## Actual behavior",
    "",
    "Check failed.",
    "",
    "## Fix",
    "",
    "Fix it.",
    "",
    "## Severity",
    "",
    "medium",
    "",
    "## Severity justification",
    "",
    "Runs unattended.",
  ].join("\n");

  const errors = validateIssueBody(legacyBody, { type: "bug", contract: COMMITTED_CONTRACT });
  for (const expected of [
    'Unknown heading "Fix"',
    'Unknown heading "Severity"',
    'Unknown heading "Severity justification"',
    'Missing required section "Summary"',
    'Missing required section "Diagnosis"',
    'Missing required section "Acceptance criteria"',
  ]) {
    assert.ok(
      errors.some((error) => error.includes(expected)),
      `expected "${expected}" in:\n${errors.join("\n")}`,
    );
  }
});

test("the committed contract accepts a full feature and task and refuses a body without Motivation", () => {
  const quote = { quote: "@reader: please add it", source: "https://example.com/message" };
  const optional = {
    "key-interfaces": "`renderIssue`",
    constraints: "None of the steps is permanent.",
    "out-of-scope": "Bugs.",
    "open-questions": "Is it fast enough?",
    context: "The renderer exists.",
    "original-request": quote,
    "decision-log": "- 2027-01-01: Agreed.",
  };
  for (const [type, required] of Object.entries({
    feature: { ...VALID_TASK_SECTIONS, proposal: "Undecided" },
    task: VALID_TASK_SECTIONS,
  })) {
    const key = type as IssueTypeKey;
    const body = renderContractIssueBody({ type: key, sections: { ...optional, ...required } });
    assert.deepEqual(validateIssueBody(body, { type: key }), [], type);
    assert.deepEqual(
      validateIssueBody(body.replace("## Motivation", "## Goal"), { type: key }),
      [`Unknown heading "Goal" for issue type "${type}"`, 'Missing required section "Motivation"'],
      type,
    );
  }
});
