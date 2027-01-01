import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAgent } from "./agents.mjs";
import { readReply } from "./claude.mjs";
import { addResults, selectCases, statesOf } from "./history.mjs";
import {
  countTries,
  createTrial,
  firstTries,
  openJobs,
  planJobs,
  runBothTexts,
  runJobs,
  withoutInventedAwsKeys,
} from "./runner.mjs";

const tested = { agent: "tool", model: "m" };
const entry = (id) => ({ id, prompt: id, passIf: "p", failIf: "f" });
const cases = ["a", "b", "c", "d", "e", "f"].map(entry);
const texts = { current: "CURRENT", proposed: "PROPOSED" };
const options = { workers: 2, endsAt: Number.POSITIVE_INFINITY, onError() {} };
const isGrading = ({ message }) => message.startsWith("Grade one answer");
const answered = (text) => ({ kind: "answer", text, model: "m" });

function createRun(ask, rows = []) {
  const trial = createTrial({
    askAgent: ask,
    askGrader: ask,
    texts,
    run: "r",
    tested,
    addRow: (row) => rows.push(row),
  });
  return {
    rows,
    start: (tries = firstTries()) => runBothTexts({ cases, tries, rows, trial, options }),
  };
}

test("the grader never learns which text the agent had", async () => {
  const gradings = [];
  const { rows, start } = createRun(async (request) => {
    if (!isGrading(request)) return answered("same answer");
    gradings.push(JSON.stringify(request));
    return answered('{"reason":"r","verdict":"pass"}');
  });
  await start(firstTries(1));
  assert.equal(rows.length, 12);
  assert.ok(gradings.every((text) => !/CURRENT|PROPOSED|"rules"/iu.test(text)));
});

test("a usage limit stops the run, counts nothing, and the next start goes on from there", async () => {
  let left = 7;
  let agents = 0;
  const ask = async (request) => {
    if (isGrading(request)) return answered('{"verdict":"pass"}');
    left -= 1;
    if (left < 0) return { kind: "limit", message: "You've hit your limit" };
    agents += 1;
    return answered("ok");
  };
  const first = createRun(ask);
  assert.match((await first.start()).stopped, /^usage limit/u);
  assert.equal(first.rows.length, 7);
  assert.ok(first.rows.every(({ verdict }) => verdict === "pass"));
  left = 1000;
  const second = createRun(ask, first.rows);
  assert.equal((await second.start()).stopped, undefined);
  assert.equal(agents, cases.length * 2 * 5);
  assert.equal(second.rows.length, agents);
});

test("a case that falls gets 30 new tries of each text", async () => {
  let failing = false;
  const { rows, start } = createRun(async (request) => {
    if (isGrading(request)) return answered(`{"verdict":"${failing ? "fail" : "pass"}"}`);
    failing = request.message === "b" && request.rules === "PROPOSED";
    return answered("ok");
  });
  options.workers = 1;
  const { fell, retests } = await start();
  options.workers = 2;
  assert.deepEqual(
    fell.map(({ id }) => id),
    ["b"],
  );
  assert.deepEqual(retests[0].current, { passes: 30, tries: 30 });
  assert.deepEqual(retests[0].proposed, { passes: 0, tries: 30 });
  assert.equal(rows.length, 60 + 60);
});

test("errors in a row and the deadline stop the run", async () => {
  const jobs = planJobs(cases, firstTries());
  const failing = async () => ({ kind: "error", message: "no login" });
  assert.match(await runJobs(jobs, failing, options), /errors in a row: no login/u);
  assert.equal(await runJobs(jobs, failing, { ...options, endsAt: 0 }), "deadline");
});

test("an agent that has no entry is refused", () => {
  assert.throws(() => createAgent({ agent: "another-tool" }), /Known: claude-code/u);
});

test("both texts of a try run next to each other", () => {
  const jobs = planJobs(cases, firstTries());
  for (let index = 0; index < jobs.length; index += 2) {
    assert.equal(jobs[index].entry, jobs[index + 1].entry);
    assert.notEqual(jobs[index].arm, jobs[index + 1].arm);
  }
  assert.equal(openJobs(cases, firstTries(), []).length, jobs.length);
  assert.deepEqual(countTries(cases, firstTries(), []), []);
});

const rowsOf = (count, verdict, { print, run = "r1" }) =>
  Array.from({ length: count }, () => ({ ...tested, run, id: "a", case: print, verdict }));

test("the history selects by results, and a changed case or a new model starts again", async () => {
  const { fingerprint } = await import("./cases.mjs");
  const print = fingerprint(cases[0]);
  const history = addResults(cases, [], rowsOf(28, "pass", { print }));
  const stateOfFirst = (list, other) => statesOf(list, history, { ...tested, ...other }).get("a");
  assert.equal(stateOfFirst(cases), "always-passes");
  assert.equal(stateOfFirst(cases, { model: "another model" }), "unmeasured");
  assert.equal(stateOfFirst(cases, { agent: "another tool" }), "unmeasured");
  assert.equal(stateOfFirst([{ ...cases[0], prompt: "changed" }]), "unmeasured");
  assert.ok(!selectCases(cases, history, tested).some(({ id }) => id === "a"));
  const more = addResults(cases, history, rowsOf(1, "fail", { print, run: "r2" }));
  assert.equal(statesOf(cases, more, tested).get("a"), "tells-apart");
  assert.throws(
    () => addResults(cases, more, rowsOf(1, "fail", { print })),
    /already holds run r1/u,
  );
});

test("a reply is an answer, a usage limit or an error", () => {
  const read = (reply) =>
    readReply({ output: JSON.stringify({ type: "result", ...reply }), errors: "" }).kind;
  assert.equal(read({ result: "ok", modelUsage: { m: { outputTokens: 1 } } }), "answer");
  assert.equal(read({ is_error: true, result: "You've hit your session limit" }), "limit");
  assert.equal(read({ is_error: true, result: "slow down", api_error_status: 429 }), "limit");
  assert.equal(read({ is_error: true, subtype: "error_max_turns" }), "error");
  assert.equal(readReply({ output: "", errors: "not found" }).message, "not found");
});

test("the agent starts in a neutral folder with its files, and its changes are described", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "fake-claude-"));
  try {
    const command = path.join(folder, "claude");
    const seen = path.join(folder, "seen.json");
    writeFileSync(
      command,
      `#!${process.execPath}
const fs = require("node:fs");
const message = fs.readFileSync(0, "utf8");
const rules = fs.readFileSync("../CLAUDE.md", "utf8");
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ message, rules, cwd: process.cwd(), env: Object.keys(process.env) }));
fs.writeFileSync("notes/a.txt", "after");
fs.rmSync("b.txt");
console.log(JSON.stringify({ type: "result", result: "done", modelUsage: { m: { outputTokens: 1 } } }));
`,
      { mode: 0o755 },
    );
    process.env.GH_TOKEN ??= "not passed on";
    const ask = createAgent({ agent: "claude-code", model: "m", command });
    const files = { "notes/a.txt": "before", "b.txt": "x", "c.txt": "same" };
    const reply = await ask({ message: "-hello", rules: "RULES", files });
    assert.equal(
      reply.text,
      "CHANGED FILES\n--- changed file notes/a.txt, full content after the work ---\nafter\n--- deleted file b.txt ---\n\nFINAL MESSAGE\ndone",
    );
    const { message, rules, cwd, env } = JSON.parse(readFileSync(seen, "utf8"));
    assert.deepEqual([message, rules], ["-hello", "RULES"]);
    assert.doesNotMatch(cwd, /current|proposed|rule|eval/iu);
    assert.ok(!env.includes("GH_TOKEN"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

const keyId = (kind, end = "ABCDEFG") => `${kind}IOSFODNN7${end}`;
const inventedSecret = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYINVENTEDKE"].join("/");

test("every text with the shape of an AWS key id is masked", () => {
  for (const id of [
    keyId("AKIA", "EXAMPLE"),
    keyId("ASIA"),
    keyId("ABIA"),
    keyId("ACCA"),
    keyId("A3TX"),
  ]) {
    assert.equal(withoutInventedAwsKeys(`Use ${id}.`), "Use [example key].");
  }
  for (const text of [`X${keyId("AKIA")}`, `${keyId("AKIA")}9`, "AKIA is a prefix"]) {
    assert.equal(withoutInventedAwsKeys(text), text);
  }
});

test("a secret key is masked only next to a key id", () => {
  assert.equal(inventedSecret.length, 40);
  const files = (id, secret) => [
    `aws_access_key_id = ${id}\naws_secret_access_key = ${secret}`,
    `{"SecretAccessKey": "${secret}", "AccessKeyId": "${id}"}`,
    `| ${id} | ${secret} |`,
  ];
  const masked = files("[example key]", "[example secret]");
  assert.deepEqual(files(keyId("AKIA"), inventedSecret).map(withoutInventedAwsKeys), masked);
  const miscounted = `aws_secret_access_key=${inventedSecret.slice(3)} ${keyId("AKIA")}`;
  assert.equal(
    withoutInventedAwsKeys(miscounted),
    "aws_secret_access_key=[example secret] [example key]",
  );
  const alone = `The commit is ${inventedSecret}.`;
  assert.equal(withoutInventedAwsKeys(alone), alone);
  const farAway = `${keyId("AKIA")} ${"word ".repeat(60)}${inventedSecret}`;
  assert.ok(withoutInventedAwsKeys(farAway).endsWith(inventedSecret));
});

test("a text with the shape of the login of the run stays for the scan, even next to a key", () => {
  const login = ["sk", "ant", "oat01", inventedSecret.replaceAll("/", "x"), "y".repeat(53)].join(
    "-",
  );
  for (const text of [login, `CLAUDE_CODE_OAUTH_TOKEN=${login}`, `secret_access_key=${login}`]) {
    assert.equal(withoutInventedAwsKeys(text), text);
    assert.equal(withoutInventedAwsKeys(`${keyId("AKIA")} ${text}`), `[example key] ${text}`);
  }
});
