import process from "node:process";
import { Readable } from "node:stream";
import { spec } from "node:test/reporters";

// Why: a failing test that is not expected to pass yet arrives as test:fail, but Node exits with 0.
const RESULTS = new Set(["test:pass", "test:fail"]);

async function* recordTestsThatDidNotRun(events, notRun) {
  for await (const event of events) {
    const { name, file, skip, todo } = event.data ?? {};
    const reason = skip ?? todo;
    if (reason !== undefined && RESULTS.has(event.type)) {
      notRun.push(`${file}: ${name}: ${reason === true ? "no reason given" : reason}`);
    }
    yield event;
  }
}

export default async function* report(events) {
  const notRun = [];
  yield* Readable.from(recordTestsThatDidNotRun(events, notRun)).compose(new spec());
  if (process.env.CI !== "true" || notRun.length === 0) return;
  process.exitCode = 1;
  yield "\nFAIL  CI installs every tool, so a skipped test is a failure. Install the missing tool or check out the missing repository before this step.\n";
  for (const line of notRun) yield `      | ${line}\n`;
}
