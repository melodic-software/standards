import { extractExpressions, lineOf } from "./workflow-guardrails.mjs";
import { isAlwaysFalse } from "./workflows-switch.mjs";

const TESTS_SWITCH = "vars.PR_TESTS_DISABLED";
const REUSE_SWITCH = "vars.QUEUE_REUSE_ENABLED";
const TESTS_ON = `${TESTS_SWITCH} != 'true'`;
const TESTS_ON_TERM = /^vars\.PR_TESTS_DISABLED\s*!=\s*'true'$/u;
const EMPTY_TITLE = "''";

const isFalseWithoutTests = (term) => TESTS_ON_TERM.test(term) || term === EMPTY_TITLE;

function isOfferedWithoutTests(title) {
  return extractExpressions(title).some(
    (expression) =>
      expression.includes(REUSE_SWITCH) && !isAlwaysFalse(expression, isFalseWithoutTests),
  );
}

// Why: the merge queue reuses only a pull request run whose title names the tested commit. A run without tests must not carry that title, or its pass would merge untested code.
export function checkQueueReuse(workflows) {
  if (!workflows.some(({ source }) => source.includes(TESTS_SWITCH))) {
    return [];
  }
  return workflows.flatMap(({ contents, file, lineCounter }) => {
    const titleNode = contents?.get("run-name", true);
    return isOfferedWithoutTests(String(titleNode?.value ?? ""))
      ? [
          {
            level: "error",
            rule: "queue-reuse-without-tests",
            file,
            line: lineOf(lineCounter, titleNode),
            message: `the merge queue would reuse a pull request run that skipped its tests. Fix: join \`${TESTS_ON}\` with \`&&\` to every condition in \`run-name\` that leads to a title`,
          },
        ]
      : [];
  });
}
