import assert from "node:assert/strict";
import process from "node:process";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";

import {
  assertFails,
  assertSucceeds,
  commit,
  git,
  PARTS_FOLDER,
  STARTER_PATH,
  setUp,
  TOOL_PATH,
  write,
} from "./shared-files-fixture.mjs";

describe("update", () => {
  test("keeps the recorded commit when the listed files change and change back", (t) => {
    const it = setUp(t);
    const before = it.read("shared-files.json");
    commit(it.parts, { "ui/button.js": "second" });
    commit(it.parts, { "ui/button.js": "first\r\n" });
    const result = it.run(["update"]);
    assertSucceeds(result);
    assert.equal(result.stdout, "No recorded commit changes.\n");
    assert.equal(it.read("shared-files.json"), before);
  });

  test("ignores changes outside the listed paths, including beside the tool", (t) => {
    const it = setUp(t);
    const before = it.read("shared-files.json");
    commit(it.parts, { "secret/plan.txt": "new plan" });
    commit(it.tools, { "components/shared-files/README.md": "new instructions" });
    assertSucceeds(it.run(["update"]));
    assert.equal(it.read("shared-files.json"), before);
  });

  test("moves only the affected home to the newest commit and preserves the JSON", (t) => {
    const it = setUp(t);
    const { tool, homes } = JSON.parse(it.read("shared-files.json"));
    const [home] = homes;
    const other = { ...home, to: home.commit, paths: ["secret"] };
    const before = JSON.stringify({ homes: [other, home], tool }, null, "\t")
      .replaceAll("\n", "\r\n")
      .replaceAll('"commit": ', '"commit"  :  ');
    write(it.consumer, { "shared-files.json": before });
    commit(it.parts, { "ui/icon.bin": Buffer.from([255, 0]) });
    const latest = commit(it.parts, { elsewhere: "unlisted" });
    const result = it.run(["update"]);
    assertSucceeds(result);
    assert.ok(result.stdout.includes(`${home.commit} -> ${latest}`));
    const index = before.lastIndexOf(home.commit);
    assert.equal(
      it.read("shared-files.json"),
      before.slice(0, index) + latest + before.slice(index + home.commit.length),
    );
    assert.equal(it.has(PARTS_FOLDER), false);
  });

  test("reports a home with a digest that is behind, and leaves it alone", (t) => {
    const it = setUp(t);
    it.record({ digest: `sha256:${"0".repeat(64)}` });
    const before = it.read("shared-files.json");
    commit(it.parts, { elsewhere: "unlisted" });
    assert.equal(it.run(["update"]).stdout, "No recorded commit changes.\n");
    const latest = commit(it.parts, { "ui/button.js": "second" });
    const result = it.run(["update"]);
    assertSucceeds(result);
    assert.match(result.stdout, new RegExp(`Behind, not updated: .*-> ${latest}`, "u"));
    assert.equal(it.read("shared-files.json"), before);
  });

  test("updates the other homes when a home with a digest cannot be compared", (t) => {
    const it = setUp(t);
    const list = JSON.parse(it.read("shared-files.json"));
    const [home] = list.homes;
    const reviewed = {
      ...home,
      to: "reviewed",
      commit: "f".repeat(40),
      digest: `sha256:${"0".repeat(64)}`,
    };
    write(it.consumer, {
      "shared-files.json": JSON.stringify({ ...list, homes: [reviewed, home] }),
    });
    const latest = commit(it.parts, { "ui/button.js": "second" });
    const result = it.run(["update"]);
    assertSucceeds(result);
    assert.match(result.stdout, /Not compared: reviewed: /u);
    assert.deepEqual(
      JSON.parse(it.read("shared-files.json")).homes.map(({ commit: recorded }) => recorded),
      [reviewed.commit, latest],
    );
  });

  test("records no commit that lost a listed path", (t) => {
    const it = setUp(t);
    const before = it.read("shared-files.json");
    git(it.parts, "rm", "-r", "--quiet", "ui");
    const latest = commit(it.parts, { "buttons/button.js": "moved" });
    const refusal = new RegExp(`${latest} does not have: ui`, "u");
    assertFails(it.run(["update"]), refusal);
    assert.equal(it.read("shared-files.json"), before);
    const ref = it.propose(({ homes }) => {
      homes[0].commit = latest;
    });
    assertFails(it.run(["changes", ref]), refusal);
  });

  test("updates the other homes when one lost a listed path, and names the one that did", (t) => {
    const it = setUp(t);
    const list = JSON.parse(it.read("shared-files.json"));
    const [home] = list.homes;
    list.homes = [
      { ...home, to: "lost", paths: ["ui/icon.bin"] },
      { ...home, to: "kept", paths: ["ui/button.js"] },
    ];
    write(it.consumer, { "shared-files.json": JSON.stringify(list) });
    git(it.parts, "rm", "--quiet", "ui/icon.bin");
    const latest = commit(it.parts, { "ui/button.js": "second" });
    assertFails(
      it.run(["update"]),
      new RegExp(`lost: .*${latest} does not have: ui/icon.bin`, "su"),
    );
    const { homes } = JSON.parse(it.read("shared-files.json"));
    assert.deepEqual(
      homes.map(({ commit: recorded }) => recorded),
      [home.commit, latest],
    );
  });

  test("updates a matching starter even when only the starter changed", (t) => {
    const it = setUp(t);
    const before = `${it.read("shared-files.json")}\n`;
    const starter = 'throw new Error("do not run the new starter");\n';
    const latest = commit(it.tools, { [STARTER_PATH]: starter });
    write(it.consumer, { "shared-files.json": before });
    assertSucceeds(it.run(["update"]));
    assert.equal(
      it.read("shared-files.json"),
      before.replace(JSON.parse(before).tool.commit, latest),
    );
    assert.equal(it.read("shared-files.mjs"), starter);
  });

  test("updates the tool without running it or overwriting a local starter edit", (t) => {
    const it = setUp(t);
    const starter = `${it.read("shared-files.mjs")}\n`;
    write(it.consumer, { "shared-files.mjs": starter });
    const latest = commit(it.tools, { [TOOL_PATH]: 'throw new Error("do not run");' });
    assertSucceeds(it.run(["update"]));
    assert.equal(JSON.parse(it.read("shared-files.json")).tool.commit, latest);
    assert.equal(it.read("shared-files.mjs"), starter);
  });

  test("leaves a locally edited starter alone when its original changes", (t) => {
    const it = setUp(t);
    const starter = `${it.read("shared-files.mjs")}\n`;
    write(it.consumer, { "shared-files.mjs": starter });
    commit(it.tools, { [STARTER_PATH]: "new starter" });
    assertSucceeds(it.run(["update"]));
    assert.equal(it.read("shared-files.mjs"), starter);
  });

  test("leaves the starter and list alone when a later home cannot be fetched", (t) => {
    const it = setUp(t);
    const starter = it.read("shared-files.mjs");
    commit(it.tools, { [STARTER_PATH]: "new starter" });
    it.record({ commit: "0".repeat(40) });
    const before = it.read("shared-files.json");
    assertFails(it.run(["update"]), /could not fetch from .*parts/u);
    assert.equal(it.read("shared-files.json"), before);
    assert.equal(it.read("shared-files.mjs"), starter);
    assert.equal(git(it.consumer, "ls-files", "--others", "--exclude-standard"), "");
  });

  test("stops before another fetch once the update runs out of time", async (t) => {
    const it = setUp(t);
    const { update } = await import("./fetch-shared-files.mjs");
    it.recordTool({ repository: pathToFileURL(it.tools).href });
    it.record({ repository: pathToFileURL(it.parts).href });
    const before = it.read("shared-files.json");
    commit(it.parts, { "ui/button.js": "second" });
    assert.throws(() => update(it.consumer, { deadline: Date.now() }), /out of time/u);
    assert.equal(it.read("shared-files.json"), before);
  });

  test("restores the starter if the manifest cannot be replaced", (t) => {
    const it = setUp(t);
    const starter = it.read("shared-files.mjs");
    const before = it.read("shared-files.json");
    commit(it.tools, { [STARTER_PATH]: "new starter" });
    write(it.consumer, {
      "fail-write.mjs": `import fs from "node:fs";
import path from "node:path";
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to === path.resolve("shared-files.json")) throw new Error("cannot replace list");
  return rename(from, to);
};`,
    });
    const result = it.run(["update"], {
      ...it.online,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=./fail-write.mjs`,
    });
    assertFails(result, /cannot replace list/u);
    assert.equal(it.read("shared-files.json"), before);
    assert.equal(it.read("shared-files.mjs"), starter);
  });
});
