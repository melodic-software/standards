import { lineOf } from "./workflow-guardrails.mjs";

const TESTS_SWITCH = "vars.PR_TESTS_DISABLED";
const REUSE_SWITCH = "vars.QUEUE_REUSE_ENABLED";
const TESTS_ON = `${TESTS_SWITCH} != 'true'`;

// Why: the merge queue reuses only a pull request run whose title names the tested commit. A run without tests must not carry that title, or its pass would merge untested code.
export function checkQueueReuse(workflows) {
  if (!workflows.some(({ source }) => source.includes(TESTS_SWITCH))) {
    return [];
  }
  return workflows.flatMap(({ contents, file, lineCounter }) => {
    const titleNode = contents?.get("run-name", true);
    const title = String(titleNode?.value ?? "");
    return title.includes(REUSE_SWITCH) && !title.includes(TESTS_ON)
      ? [
          {
            level: "error",
            rule: "queue-reuse-without-tests",
            file,
            line: lineOf(lineCounter, titleNode),
            message: `the merge queue would reuse a pull request run that skipped its tests. Fix: add \`${TESTS_ON}\` to the condition in \`run-name\``,
          },
        ]
      : [];
  });
}
