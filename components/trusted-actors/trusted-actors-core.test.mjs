import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  loadTrustedList,
  parseTrustedList,
  readRawTrustedActors,
  STANDARDS_LIST_PATH,
  trustedListPath,
} from "./trusted-actors-core.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const REAL_LIST_PATH = path.join(REPO_ROOT, STANDARDS_LIST_PATH);

describe("trusted-actors-core", () => {
  test("trustedListPath prefers STANDARDS_DIR over fallback path and fails closed when both are unset", () => {
    assert.equal(
      trustedListPath({ STANDARDS_DIR: "/tmp/standards" }, "/tmp/fallback.json"),
      `/tmp/standards/${STANDARDS_LIST_PATH}`,
    );
    assert.equal(trustedListPath({}, "/tmp/fallback.json"), "/tmp/fallback.json");
    assert.throws(
      () => trustedListPath({}, ""),
      /no standards checkout \(STANDARDS_DIR is unset\)/,
    );
  });

  test("loadTrustedList and readRawTrustedActors parse the real trusted-actors.json", () => {
    const raw = readRawTrustedActors(REAL_LIST_PATH);
    assert.equal(raw.version, 1);
    assert.ok(Array.isArray(raw.actors) && raw.actors.length > 0);

    const loaded = loadTrustedList(REAL_LIST_PATH);
    assert.equal(loaded.ids.size, raw.actors.length);
    for (const actor of raw.actors) {
      assert.equal(loaded.ids.has(actor.id), true);
      assert.equal(loaded.humans.has(actor.id), actor.kind === "human");
      assert.equal(loaded.logins.get(actor.login.toLowerCase()), actor.id);
    }
  });

  test("parseTrustedList rejects malformed top-level shapes", () => {
    for (const bad of [
      null,
      [],
      "invalid",
      { version: 2, actors: [] },
      { version: 1, actors: "not-array" },
      { version: 1, actors: [], extra: true },
      { actors: [] },
    ]) {
      assert.throws(() => parseTrustedList(bad), /trusted-actor list does not match its schema/);
    }
  });

  test("parseTrustedList rejects malformed actor entries including non-positive or unsafe IDs", () => {
    for (const actor of [
      null,
      [],
      { id: 0, login: "zero", kind: "human" },
      { id: -5, login: "neg", kind: "human" },
      { id: 1.5, login: "float", kind: "human" },
      { id: Number.MAX_SAFE_INTEGER + 2, login: "unsafe", kind: "human" },
      { id: "1", login: "string-id", kind: "human" },
      { id: 1, login: 123, kind: "human" },
      { id: 1, login: "bad-kind", kind: "app" },
      { id: 1, login: "extra-key", kind: "human", extra: true },
      { id: 1, login: "missing-kind" },
    ]) {
      assert.throws(
        () => parseTrustedList({ version: 1, actors: [actor] }),
        /trusted-actor entry does not match its schema/,
      );
    }
  });

  test("parseTrustedList lowercases login keys and separates humans from bots", () => {
    const parsed = parseTrustedList({
      version: 1,
      actors: [
        { id: 10, login: "MixedCaseUser", kind: "human" },
        { id: 20, login: "Example[Bot]", kind: "bot" },
      ],
    });
    assert.deepEqual([...parsed.ids], [10, 20]);
    assert.deepEqual([...parsed.humans], [10]);
    assert.equal(parsed.logins.get("mixedcaseuser"), 10);
    assert.equal(parsed.logins.get("example[bot]"), 20);
  });

  test("loadTrustedList reads from disk and fails on invalid JSON", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "trusted-actors-core-"));
    try {
      const badFile = path.join(dir, "bad.json");
      writeFileSync(badFile, "{not json", "utf8");
      assert.throws(() => loadTrustedList(badFile), SyntaxError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("is synchronously loadable via CommonJS require() on Node 24", () => {
    const require = createRequire(import.meta.url);
    const mod = require("./trusted-actors-core.mjs");
    assert.equal(mod.STANDARDS_LIST_PATH, STANDARDS_LIST_PATH);
    assert.equal(typeof mod.loadTrustedList, "function");
  });
});
