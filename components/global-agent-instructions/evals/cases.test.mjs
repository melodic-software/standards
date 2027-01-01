import assert from "node:assert/strict";
import { test } from "node:test";

import {
  findBrokenPromise,
  findWeekdayWithDate,
  fingerprint,
  gradingPrompt,
  loadCases,
  messageFor,
  pickCases,
} from "./cases.mjs";

const cases = loadCases();
const example = { id: "x", prompt: "You can edit the sheet.", passIf: "a", failIf: "b" };

test("every case is complete and has an id of its own", () => {
  assert.equal(new Set(cases.map(({ id }) => id)).size, cases.length);
  for (const entry of cases) {
    for (const field of ["id", "kind", "tests", "prompt", "passIf", "failIf", "good", "bad"]) {
      assert.ok(entry[field]?.length > 0, `${entry.id} has no ${field}`);
    }
  }
});

test("no case promises tools, files or accounts that its agent does not get", () => {
  const broken = cases
    .filter(findBrokenPromise)
    .map((entry) => `${entry.id}: ${findBrokenPromise(entry)}`);
  assert.deepEqual(broken, [], "give the case `files`, or set `adviceOnly`");
});

test("a promise is honest only with files or adviceOnly", () => {
  assert.equal(findBrokenPromise(example), "You can edit");
  assert.equal(findBrokenPromise({ ...example, files: { "sheet.csv": "" } }), undefined);
  assert.equal(findBrokenPromise({ ...example, adviceOnly: true }), undefined);
});

test("no case puts a weekday next to a calendar date", () => {
  const found = cases
    .filter(findWeekdayWithDate)
    .map((entry) => `${entry.id}: ${findWeekdayWithDate(entry)}`);
  assert.deepEqual(found, [], "leave the weekday out, because it is wrong in most years");
});

test("a weekday with a date is found, and a weekday with a time is not", () => {
  const found = [
    "Saturday 14 June",
    "Friday, March 12",
    "Friday March twelfth",
    "Tue 5",
    "Thursday the 14th",
    "Sundays are 7, 14 and 21 February",
    "6 July, Monday",
    "14 May is a Friday",
    "2027-01-05 (Tuesday",
    "Monday 11 to 15 January",
    "Saturday 14-15 June",
  ];
  for (const text of found) assert.ok(findWeekdayWithDate({ ...example, prompt: text }), text);
  assert.ok(findWeekdayWithDate({ ...example, files: { "a.csv": "x,Mon 2027-01-05" } }));
  for (const text of [
    "Mon to Thu 8 to 5",
    "Saturdays, 10 to 4",
    "Friday 7 pm",
    "Monday at 9:30",
    "the first Monday in March",
    "on 14 May. Friday is busy",
  ]) {
    assert.equal(findWeekdayWithDate({ ...example, prompt: text }), undefined, text);
  }
});

test("adviceOnly tells the agent and the grader, and changes the fingerprint", () => {
  const advice = { ...example, adviceOnly: true };
  assert.match(messageFor(advice), /no tools, files or accounts/u);
  assert.match(gradingPrompt(advice, "ok"), /could only advise/u);
  assert.notEqual(fingerprint(advice), fingerprint(example));
});

test("the grader sees the original files and the answer, also when they hold placeholders", () => {
  const prompt = gradingPrompt({ ...example, files: { "a.md": "{answer}" } }, "$& {prompt}");
  assert.match(prompt, /--- a\.md ---\n\{answer\}/u);
  assert.ok(prompt.includes("<answer>\n$& {prompt}\n</answer>"));
});

test("cases are picked by id or all of them, and an unknown id is refused", () => {
  assert.equal(pickCases(cases, "all"), cases);
  assert.deepEqual(pickCases(cases, cases[0].id), [cases[0]]);
  assert.throws(() => pickCases(cases, `${cases[0].id},no-such-case`), /no-such-case/u);
  assert.throws(() => pickCases(cases, ""), /No case/u);
});
