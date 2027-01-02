import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import {
  parseBodySections,
  validateIssueBody,
} from "#components/issue-body-contract/issue-body.mts";
import trustedActors from "#components/trusted-actors/trusted-actors.json" with { type: "json" };

import type { GhApi } from "../shared/github.ts";
import { decideChange } from "./decide-change.ts";
import { compareSources, parseModel, SOURCES } from "./detect-models.ts";
import { fileNewModelIssue } from "./file-new-model-issue.ts";

const REPOSITORY = "melodic-software/standards";
const RUN_URL = `https://github.com/${REPOSITORY}/actions/runs/1`;
const ISSUES = `repos/${REPOSITORY}/issues`;
const MARKER = "<!-- melodic-software/standards on-claude-model-release -->";
const BOT = "github-actions[bot]";
const OWNER_LOGIN = trustedActors.actors.find(({ kind }) => kind === "human")?.login ?? "";

const EXCERPTS_OF_2027_01_02 = {
  python: `from typing import Union
from typing_extensions import Literal, TypeAlias

__all__ = ["Model"]

Model: TypeAlias = Union[
    Literal[
        "claude-opus-5-6",
        "claude-sonnet-5-6",
        "claude-fable-5-2",
        "claude-mythos-5-2",
        "claude-haiku-5-5",
        "claude-mythos-5",
        "claude-opus-4-5",
        "claude-opus-4-5-20251101",
    ],
    str,
]
"""The model that will complete your prompt.

See [models](https://docs.anthropic.com/en/docs/models-overview) for additional details and options.
"""
`,
  typescript: `   * const message = await client.messages.create({
   *   max_tokens: 1024,
   *   messages: [{ content: 'Hello, world', role: 'user' }],
   *   model: 'claude-opus-5-5',
   * });

export type Model =
  | 'claude-opus-5-6'
  | 'claude-sonnet-5-6'
  | 'claude-fable-5-2'
  | 'claude-mythos-5-2'
  | 'claude-haiku-5-5'
  | 'claude-mythos-5'
  | 'claude-opus-4-5'
  | 'claude-opus-4-5-20251101'
  | (string & {});
`,
  modelsDev: JSON.stringify({
    openai: { id: "openai", models: { "claude-reseller-9": { id: "claude-reseller-9" } } },
    anthropic: {
      id: "anthropic",
      env: ["ANTHROPIC_API_KEY"],
      name: "Anthropic",
      models: {
        "claude-opus-4-5-20251101": { id: "claude-opus-4-5-20251101", status: "deprecated" },
        "claude-fable-5-2": { id: "claude-fable-5-2", release_date: "2026-11-09" },
        "claude-opus-5-6": { id: "claude-opus-5-6", release_date: "2026-12-21" },
        "claude-sonnet-5-6": { id: "claude-sonnet-5-6", release_date: "2026-12-21" },
        "claude-haiku-5-5": { id: "claude-haiku-5-5", release_date: "2026-10-07" },
      },
    },
  }),
  page: `# Models overview

| Feature | Claude Fable 5.2 | Claude Opus 5.6 | Claude Sonnet 5.6 | Claude Haiku 5.5 |
| :---- | :---- | :---- | :---- | :---- |
| Claude API ID | \`claude-fable-5-2\` | \`claude-opus-5-6\` | \`claude-sonnet-5-6\` | \`claude-haiku-5-5\` |
| [Default effort](https://platform.claude.com/docs/en/build-with-claude/effort) | \`high\` | \`medium\` | \`medium\` | \`medium\` |
| [Amazon Bedrock ID](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock) | \`global.anthropic.claude-fable-5-2\` | \`global.anthropic.claude-opus-5-6\` | \`global.anthropic.claude-sonnet-5-6\` | \`anthropic.claude-haiku-5-5\` |

| [Claude Mythos 5.2](https://platform.claude.com/docs/en/models/mythos-5-2/overview) ([limited availability](https://support.claude.com/articles/14604842)) | 1M tokens | 128K tokens | $8 / MTok | $40 / MTok |
`,
};

type SourceKey = keyof typeof EXCERPTS_OF_2027_01_02;
type Answers = Record<SourceKey, string | number>;

const KEYS: readonly SourceKey[] = ["python", "typescript", "modelsDev", "page"];

function list(key: SourceKey, id: string, text: string = EXCERPTS_OF_2027_01_02[key]): string {
  const listed = {
    python: text.replace("    Literal[\n", `$&        "${id}",\n`),
    typescript: text.replace("export type Model =\n", `$&  | '${id}'\n`),
    modelsDev: text.replace('"name":"Anthropic","models":{', `$&"${id}":{},`),
    page: `${text}| Claude API ID | \`${id}\` |\n`,
  }[key];
  assert.notEqual(listed, text, `${id} was added to ${key}`);
  return listed;
}

function answersWith(ids: readonly string[], keys: readonly SourceKey[] = KEYS): Answers {
  const answers: Record<SourceKey, string> = { ...EXCERPTS_OF_2027_01_02 };
  for (const key of keys) for (const id of ids) answers[key] = list(key, id, answers[key]);
  return answers;
}

const textFor = <T>(answers: Record<SourceKey, T>, url: string): T => {
  const index = SOURCES.findIndex((source) => source.url === url);
  const key = KEYS[index];
  assert.ok(key !== undefined, url);
  return answers[key];
};

const compare = (answers: Record<SourceKey, string>) => {
  const { released, sdkOnly, failures } = compareSources(
    SOURCES.map((source) => ({ source, download: { text: textFor(answers, source.url) } })),
  );
  return { released: released.map(({ id }) => id), sdkOnly: sdkOnly.map(({ id }) => id), failures };
};

const models = (...ids: string[]) =>
  ids.map((id) => {
    const model = parseModel(id);
    assert.ok(model !== undefined, id);
    return model;
  });

interface FakeComment {
  id: number;
  body: string;
  isPinned: boolean;
  user: { login: string };
}

interface FakeIssue {
  number: number;
  state: string;
  title: string;
  body: string;
  comments: FakeComment[];
  created: Record<string, unknown>;
}

const onePerPage = <T>(items: readonly T[]): T[][] => items.map((item) => [item]);

function createGitHub() {
  const issues: FakeIssue[] = [];
  const writes: string[] = [];
  const github = { issues, writes, failOn: undefined as RegExp | undefined };
  const byNumber = (target: string) => {
    const issue = issues.find(({ number }) => target.startsWith(`${ISSUES}/${String(number)}`));
    assert.ok(issue !== undefined, target);
    return issue;
  };
  const read = (target: string) => {
    const url = new URL(target, "https://api.github.com");
    if (url.pathname.endsWith("/comments")) return onePerPage(byNumber(target).comments);
    assert.equal(url.searchParams.get("creator"), BOT);
    assert.equal(url.searchParams.get("state"), "all");
    return onePerPage(issues.toReversed());
  };
  const write = (method: string, target: string, body: Record<string, unknown>) => {
    if (target === ISSUES) {
      const number = issues.length + 1;
      const { title, body: text } = body;
      const created = { state: "open", title: String(title), body: String(text) };
      issues.push({ number, ...created, comments: [], created: body });
      return { number };
    }
    if (method === "PATCH") return Object.assign(byNumber(target), body);
    if (method === "PUT") {
      const id = Number(/\/comments\/(\d+)\/pin$/u.exec(target)?.[1]);
      const comment = issues.flatMap(({ comments }) => comments).find((item) => item.id === id);
      assert.ok(comment !== undefined, target);
      comment.isPinned = true;
      return comment;
    }
    const { comments, number } = byNumber(target);
    const id = number * 100 + comments.length;
    comments.push({ id, body: String(body.body), isPinned: false, user: { login: BOT } });
    return { id };
  };
  const gh: GhApi = (args, body = {}) => {
    const target = args.at(-1) ?? "";
    if (args[0] !== "--method") return read(target);
    const call = `${args[1] ?? ""} ${target}`;
    if (github.failOn?.test(call)) throw new Error(`HTTP 502 for ${call}`);
    writes.push(call);
    return write(args[1] ?? "", target, body);
  };
  return Object.assign(github, { gh });
}

type FakeGitHub = ReturnType<typeof createGitHub>;

async function run({ gh, writes }: FakeGitHub, answers: Answers = EXCERPTS_OF_2027_01_02) {
  writes.length = 0;
  const waits: number[] = [];
  const result = await fileNewModelIssue(gh, {
    repository: REPOSITORY,
    runUrl: RUN_URL,
    fetchImpl: (input) => {
      const answer = textFor(answers, String(input));
      return Promise.resolve(
        typeof answer === "string" ? new Response(answer) : new Response("", { status: answer }),
      );
    },
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  return { ...result, writes: [...writes], waits };
}

const release = async (github: FakeGitHub, ...ids: string[]) => await run(github, answersWith(ids));

function only(github: FakeGitHub): FakeIssue {
  const [issue, ...others] = github.issues;
  assert.ok(issue !== undefined && others.length === 0, "exactly one issue");
  return issue;
}

function section(body: string, heading: string): string {
  return parseBodySections(body).find((item) => item.heading === heading)?.content ?? "";
}

test("an ID is normalized, and then the whole ID must match", () => {
  const cases: [string, string | undefined][] = [
    ["claude-opus-5-6", "claude-opus-5-6"],
    ["claude-opus-5.6", "claude-opus-5-6"],
    ["claude-haiku-4-5-20251001", "claude-haiku-4-5"],
    ["claude-opus-4-20250514", "claude-opus-4"],
    ["claude-opus-4-5-20251101-v1:0", "claude-opus-4-5"],
    ["claude-opus-4-5@20251101", "claude-opus-4-5"],
    ["claude-opus-5-6-v2", "claude-opus-5-6"],
    ["claude-opus-5-6-fast", "claude-opus-5-6"],
    ["claude-opus-5-6-think", "claude-opus-5-6"],
    ["claude-opus-5.6-thinking:beta", "claude-opus-5-6"],
    ["claude-saga-1", "claude-saga-1"],
    ["claude-saga-1-0", "claude-saga-1"],
    ["claude-saga-mini-1-2", "claude-saga-mini-1-2"],
    ["claude-opus-5-6-preview", undefined],
    ["claude-opus-latest", undefined],
    ["claude-3-5-sonnet-20241022", undefined],
    ["claude-code", undefined],
    ["anthropic.claude-opus-5-6", undefined],
  ];
  for (const [id, expected] of cases) assert.equal(parseModel(id)?.id, expected, id);
});

test("each of the four excerpts lists its models, and nothing else", () => {
  const available = [
    "claude-fable-5-2",
    "claude-haiku-5-5",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
  ];
  const expected: Record<SourceKey, string[]> = {
    python: [...available, "claude-mythos-5-2", "claude-mythos-5", "claude-opus-4-5"],
    typescript: [...available, "claude-mythos-5-2", "claude-mythos-5", "claude-opus-4-5"],
    modelsDev: [...available, "claude-opus-4-5"],
    page: available,
  };
  for (const source of SOURCES) {
    const ids = source
      .listIds(textFor(EXCERPTS_OF_2027_01_02, source.url))
      .map((id) => parseModel(id)?.id);
    const found = new Set(ids.filter((id) => id !== undefined));
    assert.deepEqual(found, new Set(textFor(expected, source.url)), source.name);
  }
});

test("a model is released when one SDK and one source of available models list it", () => {
  const id = "claude-opus-5-7";
  const isReleased = (...keys: SourceKey[]) =>
    compare(answersWith([id], keys) as Record<SourceKey, string>).released.includes(id);
  for (const sdk of ["python", "typescript"] as const) {
    for (const available of ["modelsDev", "page"] as const) {
      assert.ok(isReleased(sdk, available), `${sdk} and ${available}`);
    }
  }
  assert.ok(!isReleased("python", "typescript"));
  assert.ok(!isReleased("modelsDev", "page"));
});

test("only an unknown name or a version above the highest known one is new", () => {
  const added = (released: string[], known: string[] = []) => {
    const issue = { number: 1, isOpen: false, models: models(...known), hasActionRequired: true };
    return decideChange(models(...released), [issue])?.added.map(({ id }) => id) ?? [];
  };
  assert.deepEqual(added(["claude-saga-1"]), ["claude-saga-1"]);
  assert.deepEqual(added(["claude-opus-5-7"]), ["claude-opus-5-7"]);
  assert.deepEqual(added(["claude-opus-5-10"], ["claude-opus-5-9"]), ["claude-opus-5-10"]);
  assert.deepEqual(added(["claude-opus-6"]), ["claude-opus-6"]);
  assert.deepEqual(added(["claude-opus-6"], ["claude-opus-6"]), []);
  assert.deepEqual(added(["claude-opus-5-9"], ["claude-opus-6"]), []);
  assert.deepEqual(added(["claude-opus-4-1", "claude-opus-5-5", "claude-haiku-4-5"]), []);
  const baseline = ["fable-5-2", "haiku-5-5", "mythos-5-2", "opus-5-6", "sonnet-5-6"];
  assert.deepEqual(added(baseline.map((name) => `claude-${name}`)), []);
});

test("the first run after the merge writes nothing and names the models that only the SDKs list", async () => {
  const github = createGitHub();
  const { writes, failures, summary } = await run(github);
  assert.deepEqual({ writes, failures }, { writes: [], failures: [] });
  assert.match(
    summary,
    /Listed by an SDK but not confirmed as available.*`claude-mythos-5`, `claude-mythos-5-2`/u,
  );
});

test("a model with limited availability opens no issue and is named in the summary", async () => {
  const github = createGitHub();
  const { writes, summary } = await run(
    github,
    answersWith(["claude-mythos-5-3"], ["python", "typescript"]),
  );
  assert.deepEqual(writes, []);
  assert.match(summary, /Listed by an SDK but not confirmed as available.*`claude-mythos-5-3`/u);
});

test("a new model opens one complete issue", async () => {
  const github = createGitHub();
  const { summary } = await release(github, "claude-opus-5-7");
  assert.match(summary, /New: `claude-opus-5-7`\n/u);
  const { body, title, created, comments } = only(github);
  assert.equal(title, "Re-test the global agent rules on Claude Opus 5.7");
  assert.equal(created.type, "Task");
  assert.deepEqual(created.labels, ["recurring"]);
  assert.ok(OWNER_LOGIN.length > 0);
  assert.deepEqual(created.assignees, [OWNER_LOGIN]);
  assert.equal(body.split("\n")[0], MARKER);
  assert.deepEqual(validateIssueBody(body, { type: "task" }), []);

  const steps = section(body, "Acceptance criteria");
  const order = [
    /`\/doctor prompt-audit`/u,
    /blob\/main\/components\/global-agent-instructions\/evals\/README\.md/u,
    /owner approved each removal/u,
  ].map((step) => steps.search(step));
  assert.ok(!order.includes(-1), steps);
  assert.deepEqual(
    order,
    order.toSorted((left, right) => left - right),
  );
  assert.match(steps, /Nothing starts by itself/u);
  assert.ok(section(body, "Context").includes(RUN_URL));

  const [comment, ...others] = comments;
  assert.ok(comment !== undefined && others.length === 0);
  assert.ok(comment.isPinned);
  assert.match(comment.body, /^## Action required\n/u);
  assert.deepEqual(comment.body.match(/^- \[ \] .*$/gmu)?.length, 1);
  assert.ok(comment.body.includes(`- [ ] @${OWNER_LOGIN} **Manual step:** `));
});

test("a day without news writes nothing, and the title does not identify the issue", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7");
  const issue = only(github);
  issue.title = "Renamed by a person";
  for (const comment of issue.comments) {
    comment.body = comment.body.replace("[ ]", "[x]").replaceAll("\n", "\r\n");
  }
  const { writes } = await release(github, "claude-opus-5-7");
  assert.deepEqual(writes, []);
});

test("an issue without the marker is not the issue of this workflow", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7");
  only(github).body = `A quote of another issue: ${only(github).body}`;
  await release(github, "claude-opus-5-7");
  assert.equal(github.issues.length, 2);
});

test("two models of one day share one issue", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7", "claude-saga-mini-1-2");
  assert.equal(
    only(github).title,
    "Re-test the global agent rules on Claude Opus 5.7 and Claude Saga Mini 1.2",
  );
});

test("two models on different days change the open issue, and only an older version is superseded", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7");
  const second = await release(github, "claude-opus-5-7", "claude-saga-1");
  const target = `${ISSUES}/1`;
  assert.deepEqual(second.writes, [`POST ${target}/comments`, `PATCH ${target}`]);
  const issue = only(github);
  assert.equal(issue.title, "Re-test the global agent rules on Claude Opus 5.7 and Claude Saga 1");
  assert.match(issue.comments.at(-1)?.body ?? "", /^Claude Saga 1 came out\. /u);
  assert.doesNotMatch(issue.body, /Superseded/u);

  await release(github, "claude-opus-5-7", "claude-opus-5-8", "claude-saga-1");
  const { body, title, comments } = only(github);
  assert.equal(title, "Re-test the global agent rules on Claude Opus 5.8 and Claude Saga 1");
  const [current, superseded] = section(body, "Context").split("**Superseded:**");
  assert.match(current ?? "", /`claude-opus-5-8`[\s\S]*`claude-saga-1`/u);
  assert.doesNotMatch(current ?? "", /`claude-opus-5-7`/u);
  assert.match(superseded ?? "", /`claude-opus-5-7`/u);
  assert.doesNotMatch(superseded ?? "", /`claude-saga-1`/u);
  assert.deepEqual(validateIssueBody(body, { type: "task" }), []);
  assert.equal(comments.filter(({ body: text }) => text.startsWith("## ")).length, 1);

  const quiet = await release(github, "claude-opus-5-7", "claude-opus-5-8", "claude-saga-1");
  assert.deepEqual(quiet.writes, []);
});

test("an update keeps the decision log that a person wrote", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7");
  only(github).body +=
    "\r\n<details>\r\n<summary>Decision log</summary>\r\n\r\n- Keep the rule on names.\r\n\r\n</details>\r\n";
  await release(github, "claude-opus-5-8");
  const issue = only(github);
  assert.equal(section(issue.body, "Decision log"), "- Keep the rule on names.");
  assert.deepEqual(validateIssueBody(issue.body, { type: "task" }), []);

  const log = "- First.\n\n### Later\n\n<details>\n\n- Second.\n\n</details>\n\n- Third.";
  issue.body = issue.body.replace("- Keep the rule on names.", log);
  await release(github, "claude-opus-5-9");
  assert.equal(issue.title, "Re-test the global agent rules on Claude Opus 5.9");
  assert.equal(issue.body.split(log).length, 2, "a heading or a fold in the log ends nothing");
  await release(github, "claude-saga-1");
  assert.equal(issue.body.split(log).length, 2);
});

test("a model that a person names in the decision log is still new", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7");
  only(github).body +=
    "\n<details>\n<summary>Decision log</summary>\n\n- Wait for `claude-opus-6`.\n\n</details>\n";
  await release(github, "claude-opus-5-7", "claude-opus-6");
  assert.equal(only(github).title, "Re-test the global agent rules on Claude Opus 6");
});

test("a new model after the issue was closed opens a new one and leaves the closed one alone", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7");
  const closed = only(github);
  closed.state = "closed";
  const before = structuredClone(closed);
  assert.deepEqual((await release(github, "claude-opus-5-7")).writes, [], "known from it");
  await release(github, "claude-opus-5-8");
  assert.deepEqual(closed, before);
  assert.equal(github.issues.length, 2);
  assert.equal(github.issues[1]?.title, "Re-test the global agent rules on Claude Opus 5.8");
  assert.doesNotMatch(github.issues[1]?.body ?? "", /claude-opus-5-7/u);
});

test("each earlier issue counts, and a reopened one is used again", async () => {
  const github = createGitHub();
  await release(github, "claude-saga-1");
  const first = only(github);
  first.state = "closed";
  await release(github, "claude-opus-5-7");
  const known = await release(github, "claude-saga-1", "claude-opus-5-7");
  assert.deepEqual(known.writes, [], "known from the older issue");

  for (const issue of github.issues) issue.state = issue === first ? "open" : "closed";
  await release(github, "claude-saga-2");
  assert.equal(first.title, "Re-test the global agent rules on Claude Saga 2");
  assert.equal(github.issues.length, 2);
});

test("an old version that reappears writes nothing", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-8");
  const { writes } = await release(
    github,
    "claude-opus-4-1-20250805",
    "claude-opus-5-7",
    "claude-opus-5-8",
  );
  assert.deepEqual(writes, []);
});

test("an open issue that an interrupted run left without its comment gets it", async () => {
  const github = createGitHub();
  github.failOn = /comments/u;
  await assert.rejects(release(github, "claude-opus-5-7"), /HTTP 502/u);
  assert.deepEqual(only(github).comments, []);
  github.failOn = undefined;
  only(github).comments.push({
    id: 7,
    body: "## Action required\n\nNot from the workflow",
    isPinned: false,
    user: { login: "someone" },
  });
  const { writes } = await release(github, "claude-opus-5-7");
  assert.deepEqual(writes, [`POST ${ISSUES}/1/comments`, `PUT ${ISSUES}/comments/101/pin`]);
  assert.ok(only(github).comments[1]?.isPinned);
  assert.deepEqual((await release(github, "claude-opus-5-7")).writes, []);
});

test("an update that is interrupted after its comment is done again by the next run", async () => {
  const github = createGitHub();
  await release(github, "claude-opus-5-7");
  github.failOn = /^PATCH/u;
  await assert.rejects(release(github, "claude-opus-5-8"), /HTTP 502/u);
  assert.match(only(github).comments.at(-1)?.body ?? "", /^Claude Opus 5\.8 /u);
  github.failOn = undefined;
  await release(github, "claude-opus-5-8");
  assert.equal(only(github).title, "Re-test the global agent rules on Claude Opus 5.8");
});

test("one source without a model ID fails after the issue for the others was written", async () => {
  for (const [key, answer] of [
    ["python", "404: nothing here"],
    ["typescript", EXCERPTS_OF_2027_01_02.typescript.replaceAll("| '", "| Name<'")],
    ["modelsDev", "<html>Checking your browser</html>"],
    ["modelsDev", '{"anthropic":{"models":{}}}'],
    ["modelsDev", "null"],
    ["page", "# Models overview"],
  ] as const) {
    const github = createGitHub();
    const answers = { ...answersWith(["claude-opus-5-7"]), [key]: answer };
    const { failures } = await run(github, answers);
    assert.equal(only(github).title, "Re-test the global agent rules on Claude Opus 5.7");
    assert.ok(only(github).comments[0]?.isPinned);
    const failed = SOURCES[KEYS.indexOf(key)];
    assert.deepEqual(failures, [`${failed?.name ?? ""}: no model ID found`]);
  }
});

test("a source that does not load after the retries is named", async () => {
  const github = createGitHub();
  const answers = { ...answersWith(["claude-opus-5-7"]), python: 500 };
  const { failures, waits } = await run(github, answers);
  assert.equal(waits.length, 2);
  assert.deepEqual(failures, [`${SOURCES[0]?.name ?? ""}: HTTP 500 (attempts: 3)`]);
  assert.equal(only(github).title, "Re-test the global agent rules on Claude Opus 5.7");
});

test("when every source fails, nothing is written and each one is named", async () => {
  const github = createGitHub();
  const { writes, failures, summary } = await run(github, {
    python: 404,
    typescript: 503,
    modelsDev: 429,
    page: "",
  });
  assert.deepEqual(writes, []);
  assert.equal(failures.length, 4);
  for (const { name } of SOURCES) {
    assert.ok(failures.some((failure) => failure.startsWith(`${name}: `)));
    assert.ok(summary.includes(name));
  }
});

test("the sources download at the same time", { timeout: 5000 }, async () => {
  const github = createGitHub();
  const allStarted = Promise.withResolvers<undefined>();
  let started = 0;
  const { failures } = await fileNewModelIssue(github.gh, {
    repository: REPOSITORY,
    runUrl: RUN_URL,
    fetchImpl: async (input) => {
      started += 1;
      if (started === SOURCES.length) allStarted.resolve(undefined);
      await allStarted.promise;
      return new Response(textFor(EXCERPTS_OF_2027_01_02, String(input)));
    },
  });
  assert.deepEqual(failures, []);
});

test("the run fails only when a source failed, and names it", (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "file-new-model-issue-"));
  context.after(() => fs.rmSync(directory, { recursive: true }));
  fs.writeFileSync(path.join(directory, "gh"), "#!/bin/sh\necho '[[]]'\n", { mode: 0o755 });
  const start = (answers: Record<SourceKey, string>) => {
    const byUrl = Object.fromEntries(SOURCES.map(({ url }) => [url, textFor(answers, url)]));
    const stub = `globalThis.fetch = async (url) => new Response(${JSON.stringify(byUrl)}[url]);`;
    const script = path.join(import.meta.dirname, "file-new-model-issue.ts");
    const preload = `data:text/javascript,${encodeURIComponent(stub)}`;
    return spawnSync(process.execPath, ["--import", preload, script], {
      encoding: "utf8",
      env: { PATH: directory, GITHUB_REPOSITORY: REPOSITORY, GITHUB_RUN_ID: "1" },
    });
  };
  const good = start(EXCERPTS_OF_2027_01_02);
  assert.equal(good.status, 0, good.stderr);
  const bad = start({ ...EXCERPTS_OF_2027_01_02, page: "# Models overview" });
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stdout, /^::error::1 of 4 sources failed: models page: no model ID found\./mu);
});
