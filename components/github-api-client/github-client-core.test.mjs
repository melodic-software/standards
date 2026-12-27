import assert from "node:assert/strict";
import { describe, test } from "node:test";

import * as rateGuard from "../api-rate-guard/rate-guard.mjs";
import {
  commitPulls,
  commitPullsFromGraphQL,
  conditionalReads,
  createGitHubClientFactory,
  ETAG,
  LINK,
  nextLink,
} from "./github-client-core.mjs";
import { GitHubError } from "./github-request-core.mjs";

const noSleep = async () => {};

describe("github-api-client/github-client-core", () => {
  test("createGitHubClientFactory redacts active token in error details and uses configurable defaultLatch", async () => {
    let latchFactoryCalls = 0;
    const factory = createGitHubClientFactory({
      rateGuard,
      defaultLatch: () => {
        latchFactoryCalls += 1;
        return rateGuard.createRateLimitLatch({ hold: true });
      },
      defaultLog: () => {},
    });

    const token = "secret-active-token-123";
    const gh = factory.createGitHub({
      token,
      sleep: noSleep,
      random: () => 0,
      fetchImpl: async () => new Response(`denied for ${token}`, { status: 403 }),
    });
    assert.equal(latchFactoryCalls, 1);

    await assert.rejects(
      () => gh("GET", "/repos/o/r"),
      (error) => {
        assert.ok(error instanceof GitHubError);
        assert.equal(error.status, 403);
        assert.equal(error.detail.includes(token), false);
        assert.match(error.detail, /\[redacted\]/);
        return true;
      },
    );
  });

  test("createGitHubClientFactory preserves explicit defaultLatch: null without falling back to global latch", async () => {
    let globalGuardCalled = false;
    const customRateGuard = {
      ...rateGuard,
      rateLimitLatch: {
        ...rateGuard.rateLimitLatch,
        guard: () => {
          globalGuardCalled = true;
          throw new Error("global latch must not be used when defaultLatch is null");
        },
      },
    };
    const factory = createGitHubClientFactory({
      rateGuard: customRateGuard,
      defaultLatch: null,
      defaultLog: () => {},
    });
    const gh = factory.createGitHub({
      token: "tok",
      sleep: noSleep,
      fetchImpl: async () => new Response('{"ok":true}', { status: 200 }),
    });
    const data = await gh("GET", "/repos/o/r");
    assert.deepEqual(data, { ok: true });
    assert.equal(globalGuardCalled, false);
  });

  test("attaches LINK to objects and arrays, attaches ETAG, and nextLink parses rel=next", async () => {
    const factory = createGitHubClientFactory({
      rateGuard,
      defaultLatch: rateGuard.createRateLimitLatch({ hold: false }),
      defaultLog: () => {},
    });
    const gh = factory.createGitHub({
      token: "tok",
      sleep: noSleep,
      fetchImpl: async (url) => {
        if (url.endsWith("/items")) {
          return new Response(JSON.stringify({ items: [1] }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              link: '<https://api.github.com/items?page=2>; rel="next"',
              etag: '"abc"',
            },
          });
        }
        return new Response(JSON.stringify([1, 2]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const obj = await gh("GET", "/items");
    assert.equal(nextLink(obj), "/items?page=2");
    assert.equal(obj[ETAG], '"abc"');

    const arr = await gh("GET", "/list");
    assert.equal(arr[LINK], null);
    assert.equal(nextLink(arr), null);
  });

  test("conditionalReads caches ETag and replays 304 with refreshed rate-limit headers", async () => {
    let calls = 0;
    let seenIfNoneMatch = null;
    const read = conditionalReads(async (_url, init) => {
      calls += 1;
      if (calls === 1) {
        return new Response('{"v":1}', {
          status: 200,
          headers: {
            "content-type": "application/json",
            etag: '"e1"',
            "x-ratelimit-remaining": "4999",
          },
        });
      }
      seenIfNoneMatch = init.headers["If-None-Match"];
      return new Response(null, {
        status: 304,
        headers: { "x-ratelimit-remaining": "4998" },
      });
    });

    const first = await read("https://api.github.com/repos/o/r", { headers: {} });
    assert.equal(await first.text(), '{"v":1}');
    const second = await read("https://api.github.com/repos/o/r", { headers: {} });
    assert.equal(seenIfNoneMatch, '"e1"');
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-ratelimit-remaining"), "4998");
    assert.equal(await second.text(), '{"v":1}');
  });

  test("commitPulls logs HTTP status on GraphQL fallback and converts GraphQL nodes", async () => {
    const logs = [];
    const pulls = await commitPulls({
      repository: "melodic-software/standards",
      sha: "a".repeat(40),
      readRest: async () => {
        throw new GitHubError(502, "GET /commits/pulls");
      },
      readGraphQL: async () => ({
        repository: {
          object: {
            associatedPullRequests: {
              pageInfo: { hasNextPage: false },
              nodes: [
                {
                  number: 42,
                  state: "OPEN",
                  isDraft: false,
                  mergedAt: null,
                  headRefName: "feat/x",
                  headRefOid: "b".repeat(40),
                  baseRefName: "main",
                  baseRefOid: "c".repeat(40),
                  headRepository: { nameWithOwner: "melodic-software/standards" },
                  author: { __typename: "Bot", login: "dependabot", databaseId: 12345 },
                  labels: { pageInfo: { hasNextPage: false }, nodes: [{ name: "dependencies" }] },
                },
              ],
            },
          },
        },
      }),
      log: (line) => logs.push(line),
    });

    assert.equal(logs.length, 1);
    assert.match(logs[0], /GitHubError 502/);
    assert.equal(pulls.length, 1);
    assert.equal(pulls[0].user.login, "dependabot[bot]");
    assert.equal(pulls[0].state, "open");
  });

  test("commitPullsFromGraphQL marks incomplete responses vs paginated truncation", () => {
    assert.throws(
      () => commitPullsFromGraphQL({}),
      (error) => {
        assert.equal(error.incomplete, true);
        return true;
      },
    );
    assert.throws(
      () =>
        commitPullsFromGraphQL({
          repository: {
            object: {
              associatedPullRequests: {
                pageInfo: { hasNextPage: true },
                nodes: [],
              },
            },
          },
        }),
      (error) => error.incomplete === undefined,
    );
  });
});
