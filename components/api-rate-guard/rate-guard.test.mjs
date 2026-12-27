import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  apiLimits,
  classify,
  createRateLimitLatch,
  createScriptCalls,
  routeOf,
  WAIT_BUDGET_SECONDS,
} from "./rate-guard.mjs";

const VECTORS = JSON.parse(
  readFileSync(new URL("./fixtures/rate-guard.vectors.json", import.meta.url), "utf8"),
);
const CLI_VECTORS = JSON.parse(
  readFileSync(new URL("./fixtures/rate-guard-cli.vectors.json", import.meta.url), "utf8"),
);

test("classify matches all canonical rate-guard.vectors.json cases", () => {
  const now = VECTORS.vector_now * 1000;
  assert.equal(VECTORS.vectors.length, 42);
  for (const vector of VECTORS.vectors) {
    const got = classify(vector.input, {
      now,
      readFloor: vector.read_floor ?? null,
      stopFloor: vector.stop_floor ?? null,
      floorGraceMs: vector.floor_grace_ms ?? 0,
      secondaryOn429: Boolean(vector.secondary_on_429),
    });
    assert.equal(got.latched, vector.expect.latched, vector.name);
    if (vector.expect.pool !== undefined) {
      assert.equal(got.pool, vector.expect.pool, vector.name);
    }
    if (vector.expect.reset !== undefined) {
      assert.equal(got.reset, vector.expect.reset, vector.name);
    }
  }
});

test("WAIT_BUDGET_SECONDS exposes all shared budget keys", () => {
  assert.deepEqual(WAIT_BUDGET_SECONDS, {
    step: 60,
    ciStatusReads: 765,
    rerunCiStatus: 600,
    rerunCiStatusRate: 720,
    mergeGroup: 600,
    workResolveIssue: 1200,
  });
});

test("rate-limits.json loads built-in defaults", () => {
  const defaults = apiLimits({ resolvedPath: "" });
  assert.equal(defaults["github-token"]["read-floor"], 0.1);
  assert.equal(defaults["content-creation"]["per-minute"], 80);
});

test("createScriptCalls supports both plain and notice formats", () => {
  const plain = createScriptCalls({ format: "plain" });
  assert.equal(plain.line("demo"), "");
  plain.count("github-token", "200 5000 4999 1 1800000000 core pulls\n");
  plain.count("github-token", "304 5000 4999 1 1800000000 core pulls\n");
  assert.equal(plain.line("demo"), "api-calls script=demo github-token=1 not-modified=1\n");

  const notice = createScriptCalls({ format: "notice" });
  notice.count("github-token", "200 5000 4999 1 1800000000 core pulls\n");
  notice.count("lanes-app", "200 5000 4999 1 1800000000 graphql graphql\n");
  notice.count("github-token", "304 5000 4999 1 1800000000 core pulls\n");
  assert.equal(
    notice.line("who"),
    "::notice title=api-calls::script=who github-token=1 lanes-app=1 not-modified=1 graphql=1\n",
  );
});

test("observe accepts both 3-arg options object and 4-arg method+options signatures", async () => {
  const logs = [];
  const latch = createRateLimitLatch({
    stopFile: null,
    now: () => 1_800_000_000_000,
    log: (line) => logs.push(line),
    fail: () => {},
  });
  const okResponse = new Response("{}", {
    status: 200,
    headers: {
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": "4999",
      "x-ratelimit-reset": "1800003600",
    },
  });
  const v3 = await latch.observe("https://api.github.com/repos/o/r", okResponse, { token: "" });
  assert.equal(v3.latched, false);

  const limitedResponse = new Response("{}", {
    status: 403,
    headers: {
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "1800003600",
    },
  });
  const v4 = await latch.observe("https://api.github.com/repos/o/r", limitedResponse, "POST", {
    token: "",
    resend: false,
  });
  assert.equal(v4.latched, true);
  assert.match(logs[0] ?? "", /POST https:\/\/api\.github\.com\/repos\/o\/r/u);
});

test("routeOf matches all shipped route vectors", () => {
  assert.ok(Array.isArray(CLI_VECTORS.routes) && CLI_VECTORS.routes.length > 0);
  for (const { url, route } of CLI_VECTORS.routes) {
    assert.equal(routeOf(url), route, String(url));
  }
});
