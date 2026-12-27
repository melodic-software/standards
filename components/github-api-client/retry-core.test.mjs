import assert from "node:assert/strict";
import { describe, test } from "node:test";

import * as rateGuard from "../api-rate-guard/rate-guard.mjs";
import {
  brokenText,
  createRetryCore,
  errorLabel,
  isGraphQLRead,
  networkFailure,
  RESEND_ONCE,
} from "./retry-core.mjs";

const noSleep = async () => {};

describe("github-api-client/retry-core", () => {
  test("networkFailure and errorLabel classify transient transport faults", () => {
    const timeoutErr = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const fetchErr = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ECONNRESET" },
    });
    const plainErr = new Error("bad input");

    assert.equal(networkFailure(timeoutErr), true);
    assert.equal(networkFailure(fetchErr), true);
    assert.equal(networkFailure(plainErr), false);
    assert.equal(errorLabel(fetchErr), "TypeError ECONNRESET");
    assert.equal(errorLabel(timeoutErr), "TimeoutError");
  });

  test("isGraphQLRead permits pure GraphQL queries and rejects mutations or operationName", () => {
    const url = "https://api.github.com/graphql";
    assert.equal(
      isGraphQLRead(url, {
        method: "POST",
        body: JSON.stringify({ query: "query { viewer { id } }" }),
      }),
      true,
    );
    assert.equal(
      isGraphQLRead(url, {
        method: "POST",
        body: JSON.stringify({ query: "# note\n{ viewer { id } }" }),
      }),
      true,
    );
    assert.equal(
      isGraphQLRead(url, {
        method: "POST",
        body: JSON.stringify({ query: "mutation { addLabel { id } }" }),
      }),
      false,
    );
    assert.equal(
      isGraphQLRead(url, {
        method: "POST",
        body: JSON.stringify({ query: "query Q { viewer { id } }", operationName: "Q" }),
      }),
      false,
    );
    assert.equal(
      isGraphQLRead("https://api.github.com/repos/o/r", { method: "POST", body: "{}" }),
      false,
    );
  });

  test("brokenText detects empty bodies and invalid JSON when content-type is JSON", () => {
    assert.equal(brokenText("", "application/json"), true);
    assert.equal(brokenText("{broken", "application/json; charset=utf-8"), true);
    assert.equal(brokenText('{"ok":true}', "application/json"), false);
    assert.equal(brokenText("plain text", "text/plain"), false);
  });

  test("retryServerErrors retries 502 and broken 200 JSON responses on GET", async () => {
    const { retryServerErrors } = createRetryCore(rateGuard, { defaultLog: () => {} });
    const latch = rateGuard.createRateLimitLatch({ hold: false });
    let calls = 0;
    const logs = [];
    const send = retryServerErrors(
      async () => {
        calls += 1;
        if (calls === 1) return new Response("bad gateway", { status: 502 });
        if (calls === 2) {
          return new Response("{truncated", {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response('{"ok":true}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      { sleep: noSleep, random: () => 0, log: (line) => logs.push(line), latch },
    );

    const response = await send("https://api.github.com/repos/o/r");
    assert.equal(response.status, 200);
    assert.equal(calls, 3);
    assert.equal(logs.length, 2);
  });

  test("retryRequest honors RESEND_ONCE for idempotent-marked writes only once", async () => {
    const { retryRequest } = createRetryCore(rateGuard, { defaultLog: () => {} });
    let calls = 0;
    const logs = [];
    const send = retryRequest(
      async () => {
        calls += 1;
        return new Response("upstream error", { status: 503 });
      },
      { sleep: noSleep, random: () => 0, log: (line) => logs.push(line), latch: null },
    );

    const response = await send("https://api.github.com/repos/o/r/issues", {
      method: "POST",
      [RESEND_ONCE]: true,
    });
    assert.equal(response.status, 503);
    assert.equal(calls, 2);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /safe to send twice/);
  });

  test("retryRequest waits inline on 429 when latch is null", async () => {
    const { retryRequest } = createRetryCore(rateGuard, { defaultLog: () => {} });
    let calls = 0;
    const sleeps = [];
    const send = retryRequest(
      async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("slow down", {
            status: 429,
            headers: { "retry-after": "2" },
          });
        }
        return new Response("ok", { status: 200 });
      },
      {
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        random: () => 0,
        log: () => {},
        now: () => 1_700_000_000_000,
        latch: null,
      },
    );

    const response = await send("https://api.github.com/repos/o/r");
    assert.equal(response.status, 200);
    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [2000]);
  });

  test("retryRequest enforces retryBudgetMs cumulatively across calls on the same client", async () => {
    const { retryRequest } = createRetryCore(rateGuard, { defaultLog: () => {} });
    let clock = 0;
    const attemptsByUrl = new Map();
    const send = retryRequest(
      async (url) => {
        const count = (attemptsByUrl.get(url) ?? 0) + 1;
        attemptsByUrl.set(url, count);
        clock += 6;
        return count === 1
          ? new Response("err", { status: 502 })
          : new Response("ok", { status: 200 });
      },
      {
        delaysMs: [2],
        retryBudgetMs: 10,
        sleep: async (ms) => {
          clock += ms;
        },
        random: () => 1,
        log: () => {},
        now: () => clock,
        latch: null,
      },
    );

    const first = await send("https://api.github.com/repos/o/one");
    const second = await send("https://api.github.com/repos/o/two");
    assert.equal(first.status, 200);
    assert.equal(second.status, 502);
    assert.equal(attemptsByUrl.get("https://api.github.com/repos/o/one"), 2);
    assert.equal(attemptsByUrl.get("https://api.github.com/repos/o/two"), 1);
  });
});
