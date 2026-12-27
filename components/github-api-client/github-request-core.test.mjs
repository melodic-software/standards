import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  detailSuffix,
  failedAnswer,
  GitHubError,
  githubHeaders,
  isFault,
  paginate,
  redactText,
  requestGitHub,
  responseDetail,
} from "./github-request-core.mjs";

const FAKE_GHS = `ghs_${"A".repeat(40)}`;
const FAKE_GHP = `ghp_${"B".repeat(40)}`;
const FAKE_PAT = `github_pat_${"C".repeat(30)}`;
const FAKE_ANTHROPIC = `sk-ant-${"D".repeat(28)}`;

describe("github-api-client/github-request-core", () => {
  test("redactText and responseDetail always redact active token and CREDENTIAL_SHAPES", async () => {
    const activeToken = "custom-runtime-secret-token";
    const body = `leaked ${activeToken} ${FAKE_GHS} ${FAKE_GHP} ${FAKE_PAT} ${FAKE_ANTHROPIC} 100%`;
    assert.equal(
      redactText(body, activeToken),
      "leaked [redacted] [redacted] [redacted] [redacted] [redacted] 100%",
    );

    const response = new Response(body, {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "1700000000",
        "x-ratelimit-resource": "core",
        "retry-after": "60",
      },
    });
    const detail = await responseDetail(response, { token: activeToken });
    assert.equal(detail.includes(activeToken), false);
    assert.equal(detail.includes(FAKE_GHS), false);
    assert.equal(detail.includes(FAKE_GHP), false);
    assert.equal(detail.includes(FAKE_PAT), false);
    assert.equal(detail.includes(FAKE_ANTHROPIC), false);
    assert.match(detail, /status=403/);
    assert.match(detail, /retry-after=60/);
    assert.match(detail, /100%25/);
  });

  test("failedAnswer extracts JSON message/errors, strips control characters, and redacts secrets", async () => {
    const response = new Response(
      JSON.stringify({ message: `Bad\r\n\t${FAKE_GHS}`, errors: [{ code: "invalid" }] }),
      { status: 422 },
    );
    const answer = await failedAnswer(response, "");
    assert.equal(answer.includes(FAKE_GHS), false);
    assert.equal(answer.includes("\n"), false);
    assert.match(answer, /\[redacted\]/);
    assert.match(answer, /invalid/);
  });

  test("requestGitHub throws GitHubError with redacted detail and supports allow404", async () => {
    const token = "active-bearer-token-value";
    const notFound = await requestGitHub({
      send: async () => new Response("missing", { status: 404 }),
      url: "https://api.github.com/repos/o/r",
      token,
      allow404: true,
    });
    assert.equal(notFound, null);

    await assert.rejects(
      () =>
        requestGitHub({
          send: async () => new Response(`echo ${token} ${FAKE_PAT}`, { status: 500 }),
          url: "https://api.github.com/repos/o/r",
          token,
          errorLabel: "GET /repos/o/r",
        }),
      (error) => {
        assert.ok(error instanceof GitHubError);
        assert.equal(error.status, 500);
        assert.equal(error.detail.includes(token), false);
        assert.equal(error.detail.includes(FAKE_PAT), false);
        assert.match(detailSuffix(error), /^ \[status=500 /);
        assert.equal(isFault(error), true);
        return true;
      },
    );
  });

  test("githubHeaders supports lowercase mode and paginate drains multiple pages", async () => {
    const headers = githubHeaders("tok", { hasBody: true, lowercase: true });
    assert.equal(headers.authorization, "Bearer tok");
    assert.equal(headers["content-type"], "application/json");

    const page1 = Array.from({ length: 100 }, (_, i) => i);
    const page2 = [100, 101];
    let pageCalls = 0;
    const all = await paginate(async (_method, path) => {
      pageCalls += 1;
      assert.match(path, /per_page=100/);
      return pageCalls === 1 ? page1 : page2;
    }, "/repos/o/r/issues?state=open");
    assert.equal(all.length, 102);
  });
});
