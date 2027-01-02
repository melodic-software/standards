import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadCases } from "./cases.mjs";
import { readReply } from "./claude.mjs";
import { createUsageMeter } from "./usage.mjs";

const RUN = path.join(import.meta.dirname, "run.mjs");
const IDS = loadCases()
  .slice(0, 4)
  .map(({ id }) => id);
const WHOLE_RUN = IDS.length * 2;

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const input = fs.readFileSync(0, "utf8");
const plan = JSON.parse(fs.readFileSync(path.join(__dirname, "plan.json"), "utf8"));
const callsFile = path.join(__dirname, "calls");
const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").length : 0;
fs.appendFileSync(callsFile, ".");
const say = (event) => console.log(JSON.stringify(event));
say({ type: "system", subtype: "init" });
const info = plan.usage[Math.min(calls, plan.usage.length - 1)];
if (info) say({ type: "rate_limit_event", rate_limit_info: info });
const isGrading = input.startsWith("Grade one answer");
const rules = fs.existsSync("../CLAUDE.md") ? fs.readFileSync("../CLAUDE.md", "utf8") : "";
const word = /with the word (\\w+)/u.exec(rules)?.[1];
const result = isGrading ? '{"reason":"r","verdict":"pass"}' : "4 " + word;
if (plan.refused) say({ type: "result", is_error: true, api_error_status: 429, result: plan.refused });
else say({ type: "result", result, modelUsage: { m: { outputTokens: 1 } } });
`;

const reported = (fiveHour, weekly) => ({
  status: "allowed",
  unifiedWindows: {
    five_hour: { utilization: fiveHour, resetsAt: 1 },
    seven_day: { utilization: weekly, resetsAt: 2 },
  },
});

function inFolder(work) {
  const folder = mkdtempSync(path.join(tmpdir(), "usage-"));
  writeFileSync(path.join(folder, "claude"), FAKE_CLAUDE, { mode: 0o755 });
  writeFileSync(path.join(folder, "rules.md"), "- A rule.\n");
  const rules = path.join(folder, "rules.md");
  const read = (name) => {
    try {
      return readFileSync(path.join(folder, name), "utf8");
    } catch {
      return "";
    }
  };
  const start = (plan, ...more) => {
    rmSync(path.join(folder, "calls"), { force: true });
    writeFileSync(path.join(folder, "plan.json"), JSON.stringify(plan));
    const { status, stderr } = spawnSync(
      process.execPath,
      [
        ...[RUN, "--current", rules, "--proposed", rules, "--out", path.join(folder, "out")],
        ...["--cases", IDS.join(","), "--tries", "1", "--workers", "1", ...more],
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${folder}:${process.env.PATH}`,
          GITHUB_STEP_SUMMARY: path.join(folder, "step-summary.md"),
        },
      },
    );
    return {
      status,
      log: stderr,
      calls: read("calls").length,
      rows: read("out/results/results.jsonl").split("\n").filter(Boolean),
      summary: read("out/results/summary.md"),
      stepSummary: read("step-summary.md"),
    };
  };
  try {
    work(start);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a run does not start when either limit is used above the allowed share", () => {
  for (const [usage, name] of [
    [reported(0.1, 0.81), "weekly limit"],
    [reported(0.81, 0.1), "5-hour limit"],
  ]) {
    inFolder((start) => {
      const { status, calls, rows, log, summary } = start({ usage: [usage] });
      assert.deepEqual([status, calls, rows.length], [3, 1, 0]);
      assert.match(log, new RegExp(`Subscription before the start: .*${name} 81 % used`, "u"));
      assert.match(summary, new RegExp(`unfinished\n\nNot started \\(${name} 81 % used`, "u"));
    });
  }
});

test("a run starts at the allowed share, and a person can allow more", () => {
  inFolder((start) => {
    const { status, rows, log, stepSummary } = start({ usage: [reported(0.2, 0.8)] });
    assert.deepEqual([status, rows.length], [0, WHOLE_RUN]);
    const [plan] = /^Planned: 8 agent runs, workers: 1, .*$/mu.exec(log);
    assert.equal(stepSummary, `${plan}\n\n`);
    assert.match(log, /5-hour limit 20 % used, weekly limit 80 % used/u);
  });
  inFolder((start) => {
    const { status, rows } = start({ usage: [reported(0.2, 0.9)] }, "--max-usage-percent", "95");
    assert.deepEqual([status, rows.length], [0, WHOLE_RUN]);
  });
});

test("unknown usage is printed as unknown, and the run goes on", () => {
  inFolder((start) => {
    const { status, rows, log } = start({ usage: [null] });
    assert.deepEqual([status, rows.length], [0, WHOLE_RUN]);
    assert.match(log, /5-hour limit unknown, not checked, weekly limit unknown, not checked/u);
  });
});

test("a run that passes the allowed share ends as unfinished and goes on later", () => {
  inFolder((start) => {
    const low = reported(0.1, 0.79);
    const first = start({ usage: [low, low, low, low, reported(0.1, 0.82)] });
    assert.deepEqual([first.status, first.rows.length], [3, 2]);
    assert.match(first.summary, /unfinished\n\nStopped early \(weekly limit 82 % used/u);

    const refused = start({ usage: [reported(0.1, 0.82)] });
    assert.deepEqual([refused.status, refused.calls, refused.rows], [3, 1, first.rows]);

    const second = start({ usage: [reported(0.1, 0.02)] });
    assert.deepEqual([second.status, second.rows.length], [0, WHOLE_RUN]);
    assert.deepEqual(second.rows.slice(0, 2), first.rows);
    assert.equal(second.calls, 1 + (WHOLE_RUN - 2) * 2);
  });
});

test("a limit that is used up before the start is unfinished, not a verdict on the text", () => {
  inFolder((start) => {
    const { status, calls, summary } = start({
      usage: [null],
      refused: "You've hit your weekly limit",
    });
    assert.deepEqual([status, calls], [3, 1]);
    assert.match(summary, /Not started \(You've hit your weekly limit\)/u);
  });
});

test("usage comes from the last limit event, and a missing figure stays missing", () => {
  const usageOf = (...infos) =>
    readReply({
      output: infos
        .map((info) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: info }))
        .join("\n"),
      errors: "",
    }).usage;
  assert.deepEqual(usageOf(reported(0.1, 0.2), reported(0.3, 0.4)), { fiveHour: 0.3, weekly: 0.4 });
  assert.deepEqual(usageOf({ status: "allowed" }), {});
  assert.deepEqual(usageOf({ unifiedWindows: { seven_day: { utilization: 0 } } }), { weekly: 0 });
  assert.deepEqual(usageOf({ rateLimitType: "seven_day", utilization: 0.9 }), { weekly: 0.9 });
  assert.deepEqual(usageOf({ rateLimitType: "seven_day_opus", utilization: 0.9 }), {});
});

test("a reply without figures does not erase the known usage", async () => {
  const replies = [{ usage: { weekly: 0.55 } }, { usage: {} }, { usage: { weekly: 0.551 } }];
  const meter = createUsageMeter("55");
  const ask = meter.watch(async () => replies.shift());
  await ask();
  await ask();
  assert.equal(meter.describe(), "5-hour limit unknown, not checked, weekly limit 55 % used");
  assert.equal(meter.reasonToStop(), undefined);
  await ask();
  assert.match(meter.reasonToStop(), /^weekly limit 55\.1 % used, more than the allowed 55 %$/u);
});

test("a highest usage that is no percentage is refused", () => {
  for (const wrong of ["", "0", "-5", "101", "most"]) {
    assert.throws(() => createUsageMeter(wrong), /above 0 and at most 100 percent/u);
  }
});
