import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  auditScheduledWorkflows,
  code,
  type GhApi,
  twoCyclesAgo,
} from "./audit-scheduled-workflows.ts";

const NOW = new Date("2026-12-23T15:47:00Z");
const MARKER = "<!-- melodic-software/standards maintenance-audit-scheduled-workflows -->";
const RUN_URL = "https://github.com/melodic-software/standards/actions/runs/1";
const DAILY = "on: { schedule: [{ cron: '17 7 * * *' }] }";

interface FakeRun {
  at: string;
  conclusion: string | null;
}

interface FakeWorkflow {
  repo: string;
  file: string;
  text: string;
  runs?: FakeRun[];
  state?: string;
  updatedAt?: string;
  earlierText?: string | null;
  isTruncated?: boolean | null;
}

interface FakeIssue {
  number: number;
  state: string;
  body: string;
  pull_request?: object;
}

interface FakeGitHub {
  workflows: FakeWorkflow[];
  issues?: FakeIssue[];
  extraRepositories?: object[];
  failOn?: RegExp;
}

const HEALTHY: FakeWorkflow = {
  repo: "standards",
  file: "healthy.yml",
  text: DAILY,
  runs: [{ at: "2026-12-23T07:20:00Z", conclusion: "success" }],
};

function publicRepository(name: string) {
  return { name, private: false, visibility: "public", archived: false };
}

function fakeGh(github: FakeGitHub) {
  const writes: { args: string; body: Record<string, unknown> }[] = [];
  const inRepository = (repo: string) => github.workflows.filter((item) => item.repo === repo);
  const registered = (repo: string, id: string) => inRepository(repo)[Number(id) - 1];

  const readObject = (args: readonly string[]) => {
    const field = (name: string) =>
      args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
    const [revision, file = ""] = field("expression").split(":");
    const blob = (text: string) => ({ text, isTruncated: false });
    if (revision === "HEAD") {
      const entries = inRepository(field("name")).map(
        ({ file: name, text, isTruncated = false }) => ({ name, object: { text, isTruncated } }),
      );
      return { entries: [...entries, { name: "actions.lock", object: blob("version: 1") }] };
    }
    const item = inRepository(field("name")).find(({ file: name }) => file.endsWith(`/${name}`));
    return blob(item?.earlierText ?? item?.text ?? "");
  };

  const readRuns = (repo: string, id: string, query: URLSearchParams) => {
    assert.equal(query.get("event"), "schedule");
    const created = query.get("created")?.replace(">=", "");
    const runs = (registered(repo, id)?.runs ?? [])
      .filter((run) => !created || new Date(run.at) >= new Date(created))
      .filter((run) => !query.has("status") || run.conclusion === query.get("status"))
      .slice(0, Number(query.get("per_page")))
      .map((run, index) => ({
        created_at: run.at,
        status: run.conclusion === null ? "in_progress" : "completed",
        conclusion: run.conclusion,
        html_url: `https://github.com/melodic-software/${repo}/actions/runs/${String(index + 1)}`,
      }));
    return { workflow_runs: runs };
  };

  const listRepositories = () => [
    ...[...new Set(github.workflows.map((item) => item.repo))].map(publicRepository),
    ...(github.extraRepositories ?? []),
  ];

  const listCommits = (repo: string, query: URLSearchParams) => {
    const file = path.posix.basename(query.get("path") ?? "");
    const item = inRepository(repo).find((candidate) => candidate.file === file);
    return item?.earlierText === null ? [] : [{ sha: "abc123" }];
  };

  const listWorkflows = (repo: string) =>
    inRepository(repo).map((item, index) => ({
      id: index + 1,
      path: `.github/workflows/${item.file}`,
      state: item.state ?? "active",
      updated_at: item.updatedAt ?? "2026-01-01T00:00:00Z",
    }));

  const read = (args: readonly string[]): unknown => {
    if (args[0] === "graphql") return { data: { repository: { object: readObject(args) } } };
    const url = new URL(args.at(-1) ?? "", "https://api.github.com");
    const [owner, , repo = "", ...rest] = url.pathname.slice(1).split("/");
    if (owner === "orgs") return [listRepositories()];
    if (rest[0] === "issues") {
      assert.equal(url.searchParams.get("creator"), "github-actions[bot]");
      assert.equal(url.searchParams.get("state"), "all");
      return [github.issues ?? []];
    }
    if (rest[0] === "commits") return listCommits(repo, url.searchParams);
    if (rest.length === 4) return readRuns(repo, rest[2] ?? "", url.searchParams);
    return [{ workflows: listWorkflows(repo) }];
  };

  const gh: GhApi = (args, body) => {
    if (github.failOn?.test(args.join(" "))) throw new Error("HTTP 502");
    if (!body) return read(args);
    writes.push({ args: args.join(" "), body });
    return {};
  };
  return { gh, writes };
}

function audit(github: FakeGitHub) {
  const { gh, writes } = fakeGh(github);
  const options = { repository: "melodic-software/standards", runUrl: RUN_URL, now: NOW };
  const summary = auditScheduledWorkflows(gh, options);
  return { summary, writes, issueBody: String(writes[0]?.body.body ?? "") };
}

function auditOne(workflow: Partial<FakeWorkflow>) {
  const candidate = { repo: "plugins", file: "job.yml", text: DAILY, ...workflow };
  return audit({ workflows: [HEALTHY, candidate] });
}

test("two cycles end at the second due time older than the late-start allowance", () => {
  const since = (now: string, ...schedule: { cron: string; timezone?: string }[]) =>
    twoCyclesAgo(schedule, new Date(now)).toISOString().slice(0, 16);
  const cases: [string, string, string][] = [
    ["17 7 * * *", "2026-12-23T15:47:00Z", "2026-12-22T07:17"],
    ["17 7 * * *", "2026-12-23T09:00:00Z", "2026-12-21T07:17"],
    ["17 */2 * * *", "2026-12-23T15:47:00Z", "2026-12-22T15:47"],
    ["37 11 * * 2", "2026-12-23T15:47:00Z", "2026-12-15T11:37"],
    ["37 11 * * TUE", "2026-12-23T15:47:00Z", "2026-12-15T11:37"],
    ["0 6 1 * *", "2026-12-23T15:47:00Z", "2026-11-01T06:00"],
    ["0 6 1 JAN,JUL *", "2026-12-23T15:47:00Z", "2026-01-01T06:00"],
    ["0 6 20 * MON", "2026-12-23T15:47:00Z", "2026-12-20T06:00"],
    ["20/20 5 10-12/2 * *", "2026-12-23T15:47:00Z", "2026-12-12T05:20"],
  ];
  for (const [cron, now, expected] of cases) assert.equal(since(now, { cron }), expected, cron);
  assert.equal(
    since("2026-12-23T15:47:00Z", { cron: "0 6 * * *", timezone: "America/New_York" }),
    "2026-12-22T11:00",
  );
  assert.equal(
    since("2026-11-02T15:47:00Z", { cron: "0 6 * * 1", timezone: "America/New_York" }),
    "2026-10-26T10:00",
    "the earlier due time is before the clocks changed",
  );
  assert.equal(
    since("2026-12-23T15:47:00Z", { cron: "0 6 * * 1" }, { cron: "0 6 * * 2" }),
    "2026-12-21T06:00",
  );
});

test("a cron that cannot be read names the workflow and stops the audit", () => {
  for (const cron of [
    "@daily",
    "17 7 * *",
    "60 7 * * *",
    "17 7 * * 7",
    "17 9-7 * * *",
    "*/0 * * * *",
    "5, * * * *",
    "1-2-3 * * * *",
  ]) {
    assert.throws(
      () => auditOne({ text: `on: { schedule: [{ cron: '${cron}' }] }` }),
      /plugins\/job\.yml: Error: unsupported cron/u,
      cron,
    );
  }
});

test("a workflow without a success in two cycles opens one issue", () => {
  const { writes, issueBody, summary } = auditOne({
    runs: [
      { at: "2026-12-23T07:20:00Z", conclusion: "cancelled" },
      { at: "2026-12-22T07:20:00Z", conclusion: "failure" },
      { at: "2026-12-20T07:20:00Z", conclusion: "success" },
    ],
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.args, "--method POST repos/melodic-software/standards/issues");
  assert.equal(writes[0]?.body.type, "Bug");
  assert.deepEqual(writes[0]?.body.labels, ["recurring"]);
  assert.ok(issueBody.startsWith(`${MARKER}\n`));
  const row =
    "| `plugins` | [`job.yml`](<https://github.com/melodic-software/plugins/actions/workflows/job.yml?query=event%3Aschedule>) | `17 7 * * *` | 2026-12-20 | [`cancelled`](https://github.com/melodic-software/plugins/actions/runs/1) 2026-12-23 |";
  assert.ok(issueBody.includes(row), issueBody);
  assert.doesNotMatch(issueBody, /healthy\.yml/u);
  assert.match(summary, /- failing: 1 \(`plugins\/job\.yml`\)\n- succeeding: 1\n/u);
});

test("one failed cycle, or a success inside two cycles, opens nothing", () => {
  const failure = { at: "2026-12-23T07:20:00Z", conclusion: "failure" };
  assert.deepEqual(
    auditOne({ runs: [failure, { at: "2026-12-22T07:20:00Z", conclusion: "success" }] }).writes,
    [],
  );
  const added = auditOne({ runs: [failure], earlierText: null });
  assert.deepEqual(added.writes, []);
  assert.match(added.summary, /too-new: 1/u);
  const running = { at: "2026-12-23T15:40:00Z", conclusion: null };
  assert.deepEqual(auditOne({ runs: [running, failure], earlierText: null }).writes, []);
});

test("two failed cycles are listed even when the workflow file has just changed", () => {
  const runs = ["2026-12-23T07:20:00Z", "2026-12-22T07:20:00Z"].map((at) => ({
    at,
    conclusion: "failure",
  }));
  assert.equal(auditOne({ runs, earlierText: null }).writes.length, 1);
});

const everyFiveMinutes = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    at: new Date(NOW.getTime() - (index + 1) * 5 * 60_000).toISOString(),
    conclusion: "failure",
  }));

test("a success older than the newest 100 runs but inside the window still counts", () => {
  const success = { at: "2026-12-22T20:00:00Z", conclusion: "success" };
  const text = "on: { schedule: [{ cron: '*/5 * * * *' }] }";
  const { writes, summary } = auditOne({ text, runs: [...everyFiveMinutes(150), success] });
  assert.deepEqual(writes, []);
  assert.match(summary, /succeeding: 2/u);
});

test("a frequent schedule is too new until it has failed for a day", () => {
  const text = "on: { schedule: [{ cron: '*/5 * * * *' }] }";
  const added = auditOne({ text, runs: everyFiveMinutes(2), earlierText: null });
  assert.deepEqual(added.writes, []);
  assert.match(added.summary, /too-new: 1/u);
  assert.equal(auditOne({ text, runs: everyFiveMinutes(150) }).writes.length, 1);
});

test("a workflow that never started is listed only once its schedule is two cycles old", () => {
  assert.match(auditOne({}).issueBody, /\| never \| did not start since 2026-12-22 \|/u);
  assert.deepEqual(auditOne({ earlierText: null }).writes, []);
  assert.deepEqual(auditOne({ earlierText: "on: { workflow_dispatch: {} }" }).writes, []);
  assert.deepEqual(auditOne({ updatedAt: "2026-12-23T01:00:00Z" }).writes, []);
});

test("skipped-only and disabled workflows are reported in the summary, not in the issue", () => {
  const skipped = { at: "2026-12-23T07:20:00Z", conclusion: "skipped" };
  const idle = auditOne({ runs: [skipped] });
  assert.deepEqual(idle.writes, []);
  assert.match(idle.summary, /skipped-only: 1/u);
  const mixed = auditOne({
    runs: [skipped, { at: "2026-12-22T07:20:00Z", conclusion: "failure" }],
  });
  assert.match(mixed.issueBody, /\[`failure`\]\(\S+\) 2026-12-22/u);
  const disabled = auditOne({ state: "disabled_manually" });
  assert.deepEqual(disabled.writes, []);
  assert.match(disabled.summary, /disabled_manually: 1/u);
});

test("the open issue is rewritten in place, a closed one is reopened, and recovery closes it", () => {
  const issue = (number: number, state: string, body = `${MARKER}\nold`) => ({
    number,
    state,
    body,
  });
  const tracker = "repos/melodic-software/standards/issues";
  const failing = [HEALTHY, { repo: "plugins", file: "job.yml", text: DAILY }];
  const others = [
    issue(9, "open", "Someone else's issue"),
    { ...issue(8, "open"), pull_request: {} },
  ];

  const open = audit({
    workflows: failing,
    issues: [...others, issue(7, "closed"), issue(5, "open")],
  });
  assert.deepEqual(
    open.writes.map(({ args }) => args),
    [`--method PATCH ${tracker}/5`],
  );
  const reopened = audit({ workflows: failing, issues: [...others, issue(7, "closed")] });
  assert.equal(reopened.writes[0]?.args, `--method PATCH ${tracker}/7`);
  assert.equal(reopened.writes[0]?.body.state, "open");

  const recovered = audit({ workflows: [HEALTHY], issues: [...others, issue(5, "open")] });
  assert.deepEqual(
    recovered.writes.map(({ args }) => args),
    [`--method POST ${tracker}/5/comments`, `--method PATCH ${tracker}/5`],
  );
  assert.deepEqual(recovered.writes[1]?.body, { state: "closed", state_reason: "completed" });
  assert.deepEqual(audit({ workflows: [HEALTHY], issues: [issue(7, "closed")] }).writes, []);
});

test("only repositories the API calls public and active are read", () => {
  const secret = { name: "secret-repo", private: true, visibility: "private", archived: false };
  const { summary, writes } = audit({
    workflows: [HEALTHY],
    extraRepositories: [
      secret,
      { ...secret, private: false, visibility: "internal" },
      { ...secret, visibility: "public" },
      { name: "secret-repo", archived: false },
      { ...publicRepository("secret-repo"), private: undefined },
      { ...publicRepository("secret-repo"), archived: true },
    ],
    failOn: /secret-repo/u,
  });
  assert.doesNotMatch(summary, /secret-repo/u);
  assert.deepEqual(writes, []);
});

test("a failed or incomplete read stops the audit before any write", () => {
  const github: FakeGitHub = {
    workflows: [HEALTHY],
    issues: [{ number: 5, state: "open", body: `${MARKER}\nold` }],
  };
  for (const failOn of [/^--paginate --slurp orgs/u, /graphql/u, /workflows\?/u, /runs\?/u]) {
    const { gh, writes } = fakeGh({ ...github, failOn });
    const options = { repository: "melodic-software/standards", runUrl: RUN_URL, now: NOW };
    assert.throws(() => auditScheduledWorkflows(gh, options), /HTTP 502/u);
    assert.deepEqual(writes, []);
  }
  assert.throws(
    () => audit({ ...github, workflows: [{ ...HEALTHY, repo: "plugins" }] }),
    /no scheduled workflow found in melodic-software\/standards/u,
  );
  for (const isTruncated of [true, null]) {
    assert.throws(
      () => auditOne({ isTruncated }),
      /plugins\/job\.yml: Error: GitHub did not return the whole file/u,
    );
  }
});

test("text from other repositories cannot leave its code span or its link", () => {
  assert.equal(code("0 7 * * 1-5"), "`0 7 * * 1-5`");
  assert.equal(code("a`|\n<b>[x](y)@me.yml"), "`a????b??x??y?@me.yml`");
  assert.ok(auditOne({ file: "a)b.yml" }).issueBody.includes("/a)b.yml?query=event%3Aschedule>)"));
});

test("the command retries a failed read and exits non-zero without reporting", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "audit-scheduled-workflows-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const calls = path.join(scratch, "calls");
  fs.writeFileSync(
    path.join(scratch, "gh"),
    `#!/bin/sh\necho call >>"${calls}"\necho "HTTP 502" >&2\nexit 1\n`,
    { mode: 0o755 },
  );
  const script = path.join(import.meta.dirname, "audit-scheduled-workflows.ts");
  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${scratch}:${process.env.PATH ?? ""}` },
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /failed: HTTP 502/u);
  assert.equal(fs.readFileSync(calls, "utf8"), "call\n".repeat(3));
});
