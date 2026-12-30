import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import type { GhApi } from "../shared/github.ts";
import { listPrivateRepositories } from "../shared/private-repositories.ts";
import { listAssigned } from "../shared/tracking-issue.ts";
import {
  auditPrivateRepositories,
  auditScheduledWorkflows,
  code,
  twoCyclesAgo,
} from "./audit-scheduled-workflows.ts";

const NOW = new Date("2026-12-23T15:47:00Z");
const MARKER = "<!-- melodic-software/standards maintenance-audit-scheduled-workflows -->";
const PRIVATE_MARKER =
  "<!-- melodic-software/standards maintenance-audit-scheduled-workflows private -->";
const SCRIPT = path.join(import.meta.dirname, "audit-scheduled-workflows.ts");
const SELECT_SCRIPT = path.join(import.meta.dirname, "../shared/private-repositories.ts");
const RUN_URL = "https://github.com/melodic-software/standards/actions/runs/1";
const ASSIGNEE = "on-call";
const DAILY = "on: { schedule: [{ cron: '17 7 * * *' }] }";

interface FakeRunJob {
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
}

interface FakeRun {
  at: string;
  conclusion: string | null;
  jobs?: FakeRunJob[];
}

interface FakeWorkflow {
  repo: string;
  file: string;
  text: string;
  runs?: FakeRun[];
  followUpRuns?: FakeRun[];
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
  updateRuns?: Record<string, (FakeRun & { name: string })[]>;
  issues?: FakeIssue[];
  issueAuthor?: string;
  extraRepositories?: object[];
  failOn?: RegExp;
  dropsAssignees?: boolean;
  failWith?: string;
}

const UPDATES_ID = 1000;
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

  const selectRuns = <Run extends FakeRun>(repo: string, runs: Run[], query: URLSearchParams) => {
    const created = query.get("created")?.replace(">=", "");
    const status = query.get("status");
    const hasStatus = ({ conclusion }: FakeRun) =>
      status === "completed" ? conclusion !== null : !status || conclusion === status;
    return runs
      .filter((run) => !created || new Date(run.at) >= new Date(created))
      .filter(hasStatus)
      .slice(0, Number(query.get("per_page")))
      .map(({ at, jobs: _, ...run }, index) => ({
        ...run,
        id: index + 1,
        created_at: at,
        status: run.conclusion === null ? "in_progress" : "completed",
        html_url: `https://github.com/melodic-software/${repo}/actions/runs/${String(index + 1)}`,
      }));
  };

  const readRuns = (repo: string, id: string, query: URLSearchParams) => {
    if (Number(id) === UPDATES_ID) {
      return { workflow_runs: selectRuns(repo, github.updateRuns?.[repo] ?? [], query) };
    }
    const event = query.get("event");
    assert.ok(event === "schedule" || event === "workflow_run");
    const item = registered(repo, id);
    const runs = (event === "schedule" ? item?.runs : item?.followUpRuns) ?? [];
    return { workflow_runs: selectRuns(repo, runs, query) };
  };

  const readRunJobs = (repo: string, runId: string) => {
    const index = Number(runId) - 1;
    const item = inRepository(repo).find((candidate) => (candidate.followUpRuns ?? [])[index]);
    const run = item?.followUpRuns?.[index];
    const jobs = run?.jobs ?? [
      {
        conclusion: run?.conclusion ?? "failure",
        steps: [{ name: "Run step", conclusion: run?.conclusion ?? "failure" }],
      },
    ];
    return [{ jobs }];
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

  const listWorkflows = (repo: string) => [
    ...inRepository(repo).map((item, index) => ({
      id: index + 1,
      path: `.github/workflows/${item.file}`,
      state: item.state ?? "active",
      updated_at: item.updatedAt ?? "2026-01-01T00:00:00Z",
    })),
    ...(github.updateRuns?.[repo]
      ? [{ id: UPDATES_ID, path: "dynamic/dependabot/dependabot-updates", state: "active" }]
      : []),
  ];

  const readActions = (repo: string, rest: readonly string[], query: URLSearchParams) => {
    if (rest[1] === "runs" && rest[3] === "jobs") return readRunJobs(repo, rest[2] ?? "");
    if (rest.length === 4) return readRuns(repo, rest[2] ?? "", query);
    return [{ workflows: listWorkflows(repo) }];
  };

  const read = (args: readonly string[]): unknown => {
    if (args[0] === "graphql") return { data: { repository: { object: readObject(args) } } };
    const url = new URL(args.at(-1) ?? "", "https://api.github.com");
    const [owner, , repo = "", ...rest] = url.pathname.slice(1).split("/");
    if (owner === "orgs") return [listRepositories()];
    if (rest[0] === "issues") {
      assert.equal(url.searchParams.get("creator"), github.issueAuthor ?? "github-actions[bot]");
      assert.equal(url.searchParams.get("state"), "all");
      return [github.issues ?? []];
    }
    if (rest[0] === "commits") return listCommits(repo, url.searchParams);
    return readActions(repo, rest, url.searchParams);
  };

  const gh: GhApi = (args, body) => {
    if (github.failOn?.test(args.join(" "))) throw new Error(github.failWith ?? "HTTP 502");
    if (!body) return read(args);
    writes.push({ args: args.join(" "), body });
    return { assignees: github.dropsAssignees ? [] : listAssigned(body) };
  };
  return { gh, writes };
}

function audit(github: FakeGitHub) {
  const { gh, writes } = fakeGh(github);
  const options = {
    repository: "melodic-software/standards",
    issueAssignee: ASSIGNEE,
    runUrl: RUN_URL,
    now: NOW,
  };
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
  assert.deepEqual(writes[0]?.body.assignees, [ASSIGNEE]);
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

const FOLLOW_UP = "on: { workflow_run: { workflows: [Build, Review], types: [completed] } }";

function followUpRuns(counts: Record<string, number>, at = "2026-12-23T07:20:00Z"): FakeRun[] {
  return Object.entries(counts).flatMap(([conclusion, count]) =>
    Array.from({ length: count }, () => ({ at, conclusion })),
  );
}

test("a follow-up workflow is listed once a fifth of its runs, and at least three, have failed", () => {
  const listed = auditOne({
    text: FOLLOW_UP,
    followUpRuns: followUpRuns({ failure: 2, timed_out: 1, success: 12, cancelled: 9, skipped: 9 }),
  });
  assert.equal(listed.writes.length, 1);
  const row =
    "| `plugins` | [`job.yml`](<https://github.com/melodic-software/plugins/actions/workflows/job.yml?query=event%3Aworkflow_run>) | after `Build`, `Review` | 2026-12-23 | 3 of 15 failed, newest [`failure`](https://github.com/melodic-software/plugins/actions/runs/1) 2026-12-23 |";
  assert.ok(listed.issueBody.includes(row), listed.issueBody);
  assert.match(listed.summary, /failing: 1 \(`plugins\/job\.yml`\)/u);

  const allowed = [
    followUpRuns({ failure: 3, success: 13 }),
    followUpRuns({ failure: 2 }),
    followUpRuns({ cancelled: 50 }),
    followUpRuns({ failure: 9 }, "2026-12-16T07:20:00Z"),
  ];
  for (const runs of allowed) {
    assert.deepEqual(auditOne({ text: FOLLOW_UP, followUpRuns: runs }).writes, []);
  }
  assert.match(
    auditOne({ text: FOLLOW_UP }).summary,
    /no-recent-result: 1 \(`plugins\/job\.yml`\)/u,
  );
});

test("a follow-up run that only failed on an intentional verdict step is not a broken workflow", () => {
  const verdictFailure = (at = "2026-12-23T07:20:00Z"): FakeRun => ({
    at,
    conclusion: "failure",
    jobs: [
      { conclusion: "success", steps: [{ name: "Review Code", conclusion: "success" }] },
      {
        conclusion: "failure",
        steps: [
          { name: "Mint OIDC review verdict token", conclusion: "success" },
          { name: "Publish PR verdict", conclusion: "failure" },
        ],
      },
    ],
  });
  const infraFailure = (at = "2026-12-23T07:20:00Z"): FakeRun => ({
    at,
    conclusion: "failure",
    jobs: [
      {
        conclusion: "failure",
        steps: [{ name: "Mint OIDC review verdict token", conclusion: "failure" }],
      },
    ],
  });
  const noStepFailure: FakeRun = {
    at: "2026-12-23T07:20:00Z",
    conclusion: "failure",
    jobs: [{ conclusion: "failure", steps: [] }],
  };

  const verdictOnly = auditOne({
    text: FOLLOW_UP,
    followUpRuns: [
      verdictFailure(),
      verdictFailure(),
      verdictFailure(),
      verdictFailure(),
      ...followUpRuns({ success: 6 }),
    ],
  });
  assert.deepEqual(verdictOnly.writes, []);
  assert.match(verdictOnly.summary, /succeeding: 2/u);

  const mixedBelowLimit = auditOne({
    text: FOLLOW_UP,
    followUpRuns: [
      verdictFailure(),
      verdictFailure(),
      infraFailure(),
      infraFailure(),
      ...followUpRuns({ success: 6 }),
    ],
  });
  assert.deepEqual(mixedBelowLimit.writes, []);

  const mixedAtLimit = auditOne({
    text: FOLLOW_UP,
    followUpRuns: [
      verdictFailure(),
      infraFailure("2026-12-23T08:00:00Z"),
      infraFailure(),
      noStepFailure,
      ...followUpRuns({ success: 6 }),
    ],
  });
  assert.equal(mixedAtLimit.writes.length, 1);
  assert.match(mixedAtLimit.issueBody, /3 of 10 failed/u);
});

test("a workflow with both triggers is judged for each of them", () => {
  const text =
    "on: { schedule: [{ cron: '17 7 * * *' }], workflow_run: { workflows: [Build], types: [completed] } }";
  const success = { at: "2026-12-23T07:20:00Z", conclusion: "success" };
  const { issueBody, summary } = auditOne({
    text,
    runs: [success],
    followUpRuns: followUpRuns({ failure: 3 }),
  });
  assert.match(issueBody, /\| after `Build` \| never \| 3 of 3 failed/u);
  assert.match(summary, /succeeding: 2/u);
  assert.match(summary, /failing: 1/u);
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
  assert.ok(!("assignees" in (open.writes[0]?.body ?? {})), "a rewrite keeps the assignees");
  const reopened = audit({ workflows: failing, issues: [...others, issue(7, "closed")] });
  assert.equal(reopened.writes[0]?.args, `--method PATCH ${tracker}/7`);
  assert.equal(reopened.writes[0]?.body.state, "open");
  assert.equal(reopened.writes[0]?.body.title, "Fix scheduled and follow-up workflows that fail");
  assert.deepEqual(reopened.writes[0]?.body.assignees, [ASSIGNEE]);

  const recovered = audit({ workflows: [HEALTHY], issues: [...others, issue(5, "open")] });
  assert.deepEqual(
    recovered.writes.map(({ args }) => args),
    [`--method POST ${tracker}/5/comments`, `--method PATCH ${tracker}/5`],
  );
  assert.deepEqual(recovered.writes[1]?.body, { state: "closed", state_reason: "completed" });
  assert.deepEqual(audit({ workflows: [HEALTHY], issues: [issue(7, "closed")] }).writes, []);
});

test("an issue that GitHub leaves without the assignee fails the audit, a rewrite does not", () => {
  const github = { workflows: [HEALTHY, { ...HEALTHY, repo: "plugins", runs: [] }] };
  const old = { number: 5, body: `${MARKER}\nold` };
  const dropped = { ...github, dropsAssignees: true };
  assert.throws(() => audit(dropped), /GitHub dropped its assignee\. Fix: /u);
  assert.throws(
    () => audit({ ...dropped, issues: [{ ...old, state: "closed" }] }),
    /GitHub dropped its assignee/u,
  );
  assert.equal(audit({ ...dropped, issues: [{ ...old, state: "open" }] }).writes.length, 1);

  const { problems } = auditPrivate({
    workflows: [privateWorkflow({ runs: [FAILED] })],
    dropsAssignees: true,
  });
  assert.match(problems.join(), /^issue not updated: 1 .*ISSUE_ASSIGNEE/u);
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
    const options = {
      repository: "melodic-software/standards",
      issueAssignee: ASSIGNEE,
      runUrl: RUN_URL,
      now: NOW,
    };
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
  const result = spawnSync(process.execPath, [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${scratch}:${process.env.PATH ?? ""}`,
      ISSUE_ASSIGNEE: ASSIGNEE,
    },
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /failed: HTTP 502/u);
  assert.equal(fs.readFileSync(calls, "utf8"), "call\n".repeat(3));
});

const APP_AUTHOR = "melodic-standards-sync[bot]";
const FAILED = { at: "2026-12-23T07:20:00Z", conclusion: "failure" };
const EARLIER_SUCCESS = { at: "2026-12-22T07:20:00Z", conclusion: "success" };

function privateWorkflow(workflow: Partial<FakeWorkflow>): FakeWorkflow {
  return { repo: "secret-app", file: "secret-job.yml", text: DAILY, ...workflow };
}

function auditPrivate(github: FakeGitHub, repositories = ["secret-app"]) {
  const { gh, writes } = fakeGh({ issueAuthor: APP_AUTHOR, ...github });
  const options = {
    repositories,
    issueAuthor: APP_AUTHOR,
    issueAssignee: ASSIGNEE,
    runUrl: RUN_URL,
    now: NOW,
  };
  return { ...auditPrivateRepositories(gh, options), writes };
}

test("one failed or timed-out scheduled run opens an issue in the private repository itself", () => {
  for (const conclusion of ["failure", "timed_out", "startup_failure"]) {
    const { writes, summary, errors } = auditPrivate({
      workflows: [privateWorkflow({ runs: [{ ...FAILED, conclusion }, EARLIER_SUCCESS] })],
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(
      writes.map(({ args }) => args),
      ["--method POST repos/melodic-software/secret-app/issues"],
    );
    assert.deepEqual(writes[0]?.body.assignees, [ASSIGNEE]);
    const body = String(writes[0]?.body.body);
    assert.ok(body.startsWith(`${PRIVATE_MARKER}\n`));
    assert.ok(body.includes("secret-job.yml"));
    assert.ok(body.includes(`| 2026-12-22 | [\`${conclusion}\`](`), body);
    assert.match(summary, /audited: 1 of 1\n- triggers checked: 1\n- failing: 1\n/u);
    assert.doesNotMatch(summary, /secret/u);
  }
});

const RECORDED_TIMEOUTS: FakeRun[] = [
  { at: "2026-12-14T05:37:04Z", conclusion: "cancelled" },
  { at: "2026-12-13T05:32:58Z", conclusion: "cancelled" },
  { at: "2026-12-12T05:34:03Z", conclusion: "cancelled" },
  { at: "2026-12-11T05:34:49Z", conclusion: "cancelled" },
  { at: "2026-12-10T05:35:18Z", conclusion: "cancelled" },
  { at: "2026-12-09T05:35:04Z", conclusion: "success" },
];

test("scheduled runs that GitHub cancels again and again for running out of time are a failure", () => {
  const { writes, summary } = auditPrivate({
    workflows: [privateWorkflow({ runs: RECORDED_TIMEOUTS })],
  });
  assert.equal(writes.length, 1);
  assert.match(
    String(writes[0]?.body.body),
    /\| 2026-12-09 \| \[`cancelled`\]\(\S+\) 2026-12-14 \|/u,
  );
  assert.match(summary, /failing: 1/u);

  const neverSucceeded = auditPrivate({
    workflows: [privateWorkflow({ runs: RECORDED_TIMEOUTS.slice(0, 2) })],
  });
  assert.equal(neverSucceeded.writes.length, 1);

  const recovered = auditPrivate({
    workflows: [privateWorkflow({ runs: [EARLIER_SUCCESS, ...RECORDED_TIMEOUTS] })],
  });
  assert.deepEqual(recovered.writes, []);
});

test("a running, skipped or single superseded run neither fails a private workflow nor hides its failure", () => {
  const running = { at: "2026-12-23T10:00:00Z", conclusion: null };
  const cancelled = { at: "2026-12-23T09:00:00Z", conclusion: "cancelled" };
  const skipped = { at: "2026-12-23T08:00:00Z", conclusion: "skipped" };
  const failing = auditPrivate({
    workflows: [privateWorkflow({ runs: [running, cancelled, skipped, FAILED] })],
  });
  assert.equal(failing.writes.length, 1);
  const healthy = auditPrivate({
    workflows: [privateWorkflow({ runs: [cancelled, skipped, EARLIER_SUCCESS] })],
  });
  assert.deepEqual(healthy.writes, []);
});

test("a disabled, never-run or no longer scheduled private workflow is not a failure", () => {
  const { writes, summary } = auditPrivate({
    workflows: [
      privateWorkflow({ file: "off.yml", state: "disabled_manually", runs: [FAILED] }),
      privateWorkflow({ file: "new.yml" }),
      privateWorkflow({ file: "manual.yml", text: "on: workflow_dispatch", runs: [FAILED] }),
    ],
  });
  assert.deepEqual(writes, []);
  assert.match(summary, /triggers checked: 1\n- failing: 0/u);
});

test("a private follow-up workflow follows the same limit as a public one", () => {
  const failing = auditPrivate({
    workflows: [
      privateWorkflow({ text: FOLLOW_UP, followUpRuns: followUpRuns({ failure: 3, success: 12 }) }),
    ],
  });
  assert.match(String(failing.writes[0]?.body.body), /3 of 15 failed, newest/u);
  assert.match(failing.summary, /failing: 1/u);
  const single = auditPrivate({
    workflows: [
      privateWorkflow({ text: FOLLOW_UP, followUpRuns: followUpRuns({ failure: 1, success: 1 }) }),
    ],
  });
  assert.deepEqual(single.writes, []);
});

test("the private issue is rewritten while a workflow fails and closed once all have recovered", () => {
  const issues = [
    { number: 3, state: "open", body: `${MARKER}\nthe public list` },
    { number: 4, state: "open", body: `${PRIVATE_MARKER}\nold` },
  ];
  const recovered = privateWorkflow({ runs: [{ ...FAILED, conclusion: "success" }, FAILED] });
  const target = "repos/melodic-software/secret-app/issues/4";
  const partly = auditPrivate({
    workflows: [recovered, privateWorkflow({ file: "other.yml", runs: [FAILED] })],
    issues,
  });
  assert.deepEqual(
    partly.writes.map(({ args }) => args),
    [`--method PATCH ${target}`],
  );
  assert.doesNotMatch(String(partly.writes[0]?.body.body), /secret-job\.yml/u);
  const all = auditPrivate({ workflows: [recovered], issues });
  assert.deepEqual(
    all.writes.map(({ args }) => args),
    [`--method POST ${target}/comments`, `--method PATCH ${target}`],
  );
  assert.equal(all.writes[1]?.body.state, "closed");
});

test("a refused private read is an error in one line and the other repositories are still audited", () => {
  for (const [failWith, status] of [
    ["gh: Resource not accessible by integration (HTTP 403)", "HTTP 403"],
    ["gh: Resource not accessible by integration", "no HTTP status"],
  ] as const) {
    const { summary, errors, writes } = auditPrivate(
      {
        workflows: [
          privateWorkflow({ runs: [FAILED] }),
          privateWorkflow({ repo: "other-secret", runs: [FAILED] }),
        ],
        failOn: /secret-app\/actions/u,
        failWith,
      },
      ["secret-app", "other-secret"],
    );
    assert.equal(errors.length, 1);
    assert.equal(writes.length, 1);
    assert.match(summary, /audited: 1 of 2/u);
    assert.ok(summary.includes(`\n- not audited: 1 (${status}). Fix: `), summary);
    assert.doesNotMatch(summary, /secret|actions: read/u);
  }
});

test("any other private failure is counted without a name and leaves the open issue alone", () => {
  const workflows = [privateWorkflow({ runs: [FAILED] })];
  const issues = [{ number: 4, state: "open", body: `${PRIVATE_MARKER}\nold` }];
  const broken: Partial<FakeGitHub>[] = [
    { failOn: /runs\?/u },
    { failOn: /runs\?/u, failWith: "gh: API rate limit exceeded (HTTP 403)" },
    { workflows: [privateWorkflow({ text: "on: {" })] },
  ];
  for (const fault of broken) {
    const { summary, errors, writes } = auditPrivate({ workflows, issues, ...fault });
    assert.equal(errors.length, 1);
    assert.deepEqual(writes, []);
    assert.match(summary, /audited: 0 of 1/u);
    assert.match(summary, /not audited: 1 \(.+\)\. Fix: /u);
    assert.doesNotMatch(summary, /secret|actions: read/u);
  }
});

test("a refused issue write is counted apart from the reads, with its status and without a name", () => {
  const { summary, errors, writes } = auditPrivate({
    workflows: [privateWorkflow({ runs: [FAILED] })],
    failOn: /issues/u,
    failWith: "gh: Resource not accessible by integration (HTTP 403)",
  });
  assert.equal(errors.length, 1);
  assert.deepEqual(writes, []);
  assert.match(summary, /audited: 1 of 1\n/u);
  assert.match(summary, /issue not updated: 1 \(HTTP 403\)\. Fix: /u);
  assert.doesNotMatch(summary, /secret|not audited|preview-private|actions: read/u);
});

test("a sync target that GitHub does not list as public is private", () => {
  const { gh } = fakeGh({
    workflows: [HEALTHY],
    extraRepositories: [{ ...publicRepository("old"), archived: true }],
  });
  const targets = ["standards", "old", "secret-app"].map((name) => `melodic-software/${name}`);
  assert.deepEqual(listPrivateRepositories(gh, targets), ["secret-app"]);
  assert.throws(
    () => listPrivateRepositories(gh, targets.slice(0, 2)),
    /no private repository found/u,
  );
});

function runCommand(
  t: TestContext,
  command: string,
  ghLines: string[],
  env: NodeJS.ProcessEnv,
  script = SCRIPT,
) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "audit-scheduled-workflows-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  fs.writeFileSync(path.join(scratch, "gh"), ["#!/bin/sh", ...ghLines, ""].join("\n"), {
    mode: 0o755,
  });
  const output = path.join(scratch, "output");
  const result = spawnSync(process.execPath, [script, command], {
    cwd: path.resolve(import.meta.dirname, "../../.."),
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${scratch}:${process.env.PATH ?? ""}`,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: "",
      ISSUE_ASSIGNEE: ASSIGNEE,
      ...env,
    },
  });
  return { result, output: fs.existsSync(output) ? fs.readFileSync(output, "utf8") : "" };
}

test("without an App token the private audit fails with the count, the cause and who can fix it", (t) => {
  const { result } = runCommand(t, "private", ["exit 1"], {
    GH_TOKEN: "",
    PRIVATE_REPOSITORIES: "secret-app,other-secret",
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stdout,
    /^::error::0 of 2 private repositories were audited, .+ step "(.+)" .+actions: read.+organization owner.+\n$/u,
  );
  assert.doesNotMatch(result.stdout + result.stderr, /secret-app|other-secret/u);
  const step = /step "(.+?)"/u.exec(result.stdout)?.[1] ?? "";
  const workflow = fs.readFileSync(
    path.join(import.meta.dirname, "../../workflows/maintenance-audit-scheduled-workflows.yml"),
    "utf8",
  );
  assert.ok(workflow.includes(`- name: ${step}\n        id: app-token\n`), step);
});

test("the private audit fails without a name when GitHub refuses one repository", (t) => {
  const { result } = runCommand(
    t,
    "private",
    ['echo "gh: Resource not accessible by integration (HTTP 403)" >&2', "exit 1"],
    { GH_TOKEN: "token", PRIVATE_REPOSITORIES: "secret-app", ISSUE_AUTHOR: APP_AUTHOR },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stdout,
    /\n::error::The audit of 1 private repositories is incomplete\. not audited: 1 \(HTTP 403\)\. Fix: .+preview-private.+\n$/u,
  );
  assert.doesNotMatch(result.stdout + result.stderr, /secret-app/u);
});

test("the private audit fails without a name when a repository cannot be read", (t) => {
  const { result } = runCommand(t, "private", ['echo "HTTP 502 for $*" >&2', "exit 1"], {
    GH_TOKEN: "token",
    PRIVATE_REPOSITORIES: "secret-app",
    ISSUE_AUTHOR: APP_AUTHOR,
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /not audited: 1/u);
  assert.doesNotMatch(result.stdout + result.stderr, /secret-app/u);
});

test("neither audit starts without an assignee", (t) => {
  for (const command of ["public", "private"]) {
    const { result } = runCommand(t, command, ["exit 1"], {
      GH_TOKEN: "token",
      ISSUE_ASSIGNEE: "",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ISSUE_ASSIGNEE is empty/u);
  }
});

test("the selected private names are masked before they become an output", (t) => {
  const { result, output } = runCommand(t, "", ["echo '[[]]'"], {}, SELECT_SCRIPT);
  assert.equal(result.status, 0, result.stderr);
  const names = output.trim().replace("repositories=", "").split(",");
  assert.ok(names.length > 1);
  assert.deepEqual(
    result.stdout.trim().split("\n"),
    names.map((name) => `::add-mask::${name}`),
  );
});

test("the preview refuses to print private names in a workflow log", (t) => {
  const { result } = runCommand(t, "preview-private", ["exit 1"], { GITHUB_ACTIONS: "true" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /only on a local machine/u);
});

const updateRun = (job: string, day: string, conclusion: string, number: number) => ({
  name: `${job} - Update #${String(number)}`,
  at: `2026-12-${day}T02:41:00Z`,
  conclusion,
});

test("a Dependabot job whose newest two runs failed is listed beside a job that succeeds", () => {
  const updateRuns = {
    standards: [
      updateRun("npm_and_yarn in /broken", "23", "failure", 9),
      updateRun("npm_and_yarn in /good", "23", "success", 8),
      updateRun("npm_and_yarn in /broken", "16", "failure", 7),
      updateRun("npm_and_yarn in /good", "16", "success", 6),
      updateRun("npm_and_yarn in /broken", "10", "success", 5),
    ],
  };
  const row =
    "| `standards` | [`npm_and_yarn in /broken`](<https://github.com/melodic-software/standards/network/updates>) | by Dependabot | 2026-12-10 | [`failure`](https://github.com/melodic-software/standards/actions/runs/1) 2026-12-23 |";
  const { issueBody, summary } = audit({ workflows: [HEALTHY], updateRuns });
  assert.ok(issueBody.includes(row), issueBody);
  assert.doesNotMatch(issueBody, /\/good/u);
  assert.match(summary, /failing: 1 \(`standards\/npm_and_yarn in \/broken`\)/u);

  const secret = { ...HEALTHY, repo: "secret-app" };
  const inPrivate = auditPrivate({
    workflows: [secret],
    updateRuns: { "secret-app": updateRuns.standards },
    issueAuthor: "melodic-standards-sync[bot]",
  });
  assert.match(String(inPrivate.writes[0]?.body.body), /npm_and_yarn in \/broken/u);
  assert.doesNotMatch(inPrivate.summary, /npm_and_yarn/u);
});

test("a Dependabot job that failed once, recovered or left the configuration is not listed", () => {
  const job = "npm_and_yarn in /app";
  const allowed = [
    [updateRun(job, "23", "failure", 2), updateRun(job, "16", "success", 1)],
    [
      updateRun(job, "23", "success", 3),
      updateRun(job, "16", "failure", 2),
      updateRun(job, "10", "failure", 1),
    ],
    [updateRun(job, "14", "failure", 2), updateRun(job, "10", "failure", 1)],
  ];
  for (const standards of allowed) {
    const { writes, summary } = audit({ workflows: [HEALTHY], updateRuns: { standards } });
    assert.deepEqual(writes, []);
    assert.match(summary, /succeeding: 2/u);
  }
});
