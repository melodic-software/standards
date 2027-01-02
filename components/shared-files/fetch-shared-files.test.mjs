import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";

import {
  assertFails,
  assertSucceeds,
  BUTTON,
  commit,
  ENVIRONMENT,
  git,
  PARTS_FOLDER,
  PARTS_REPOSITORY,
  redirect,
  setUp,
  TOOL_PATH,
  TOOL_REPOSITORY,
  WRAPPER_PATH,
  write,
} from "./shared-files-fixture.mjs";

describe("fetch", () => {
  test("puts only the named files in the folder, byte for byte", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    assert.equal(it.read(BUTTON), "first\r\n");
    const icon = fs.readFileSync(path.join(it.consumer, PARTS_FOLDER, "ui/icon.bin"));
    assert.deepEqual([...icon], [0, 255, 10, 13]);
    assert.equal(it.has(`${PARTS_FOLDER}/secret`), false);
    assert.equal(git(it.consumer, "status", "--porcelain"), "");
  });

  test("works again without a network", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    assertSucceeds(it.run([], it.offline));
  });

  test("says what to check when the files are not there and the network is not either", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    fs.rmSync(path.join(it.consumer, PARTS_FOLDER), { recursive: true });
    assertFails(it.run([], it.offline), /could not fetch from .*parts\. Check the network/u);
    assert.equal(it.has(PARTS_FOLDER), false);
  });

  test("says so when the tool itself cannot be fetched", (t) => {
    const it = setUp(t);
    const result = it.run([], it.offline);
    assertFails(result, /Command failed: git .*fetch/u);
    assert.doesNotMatch(result.stderr, /\n\s+at /u);
  });

  test("replaces the folder when the pinned commit or paths change", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    it.record({ commit: commit(it.parts, { "ui/button.js": "second" }) });
    assertSucceeds(it.run());
    assert.equal(it.read(BUTTON), "second");
    it.record({ paths: ["secret/plan.txt"] });
    assertSucceeds(it.run());
    assert.equal(it.has(BUTTON), false);
    assert.equal(it.read(`${PARTS_FOLDER}/secret/plan.txt`), "not wanted");
  });

  test("refuses edited, added and deleted files, also when the commit changes", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    write(it.consumer, { [BUTTON]: "mine", [`${PARTS_FOLDER}/new.js`]: "mine" });
    fs.rmSync(path.join(it.consumer, PARTS_FOLDER, "ui/icon.bin"));
    it.record({ commit: commit(it.parts, { "ui/button.js": "second" }) });
    const result = it.run();
    assertFails(result, /edited by hand/u);
    assert.match(
      result.stderr,
      /deleted: ui\/icon\.bin\n {2}added: new\.js\n {2}changed: ui\/button\.js/u,
    );
    assert.match(result.stderr, /delete the folder \.shared-files\/parts and run/u);
    assert.equal(it.read(BUTTON), "mine");
    fs.rmSync(path.join(it.consumer, PARTS_FOLDER), { recursive: true });
    assertSucceeds(it.run());
    assert.equal(it.read(BUTTON), "second");
  });

  test("allows the cache that Python writes beside a fetched file", (t) => {
    const repository = setUp(t);
    assertSucceeds(repository.run());
    write(repository.consumer, { [`${PARTS_FOLDER}/ui/__pycache__/button.cpython-314.pyc`]: "" });
    assertSucceeds(repository.run());
  });

  test("lets several first runs start together", async (t) => {
    const repository = setUp(t);
    const runs = Array.from({ length: 4 }, () =>
      spawn(process.execPath, ["shared-files.mjs", "--help"], {
        cwd: repository.consumer,
        env: repository.environmentWith(repository.online),
      }),
    );
    const endings = await Promise.all(runs.map((run) => once(run, "exit")));
    assert.deepEqual(
      endings.map(([status]) => status),
      [0, 0, 0, 0],
    );
  });

  const overlaps = {
    "about to put its files in place": ["renameSync", 1],
    "about to read the files that are there": ["readdirSync", 0],
  };
  const startOthersAt = (it, method, position) => {
    write(it.consumer, {
      ".shared-files/start-others.mjs": `import { spawnSync } from "node:child_process";
import fs from "node:fs";
const original = fs.${method};
const others = Number(process.env.OTHER_STARTS);
fs.${method} = (...args) => {
  if (others > 0 && args[${position}] === ${JSON.stringify(path.join(it.consumer, PARTS_FOLDER))}) {
    fs.${method} = original;
    const env = { ...process.env, OTHER_STARTS: String(others - 1) };
    const { status } = spawnSync(process.execPath, ["shared-files.mjs"], { env, stdio: "inherit" });
    fs.writeSync(1, \`other start: \${status}\\n\`);
  }
  return original(...args);
};`,
    });
    const hook = pathToFileURL(path.join(it.consumer, ".shared-files/start-others.mjs")).href;
    return it.run([], { ...it.online, NODE_OPTIONS: `--import=${hook}`, OTHER_STARTS: "3" });
  };
  const assertAllSucceed = (result) => {
    assertSucceeds(result);
    assert.deepEqual(result.stdout.match(/other start: .*/gu), Array(3).fill("other start: 0"));
  };

  test("lets several starts fetch the same missing files", (t) => {
    const it = setUp(t);
    assertAllSucceed(startOthersAt(it, ...overlaps["about to put its files in place"]));
    assert.equal(it.read(BUTTON), "first\r\n");
  });

  for (const [moment, [method, position]] of Object.entries(overlaps)) {
    test(`lets others fetch a changed commit while a start is ${moment}`, (t) => {
      const it = setUp(t);
      assertSucceeds(it.run());
      it.record({ commit: commit(it.parts, { "ui/button.js": "second" }) });
      assertAllSucceed(startOthersAt(it, method, position));
      assert.equal(it.read(BUTTON), "second");
      assertSucceeds(it.run([], it.offline));
    });
  }

  test("refuses edits made while it fetches", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    it.record({ commit: commit(it.parts, { "ui/button.js": "second" }) });
    write(it.consumer, {
      ".shared-files/edit.mjs": `import fs from "node:fs";
const original = fs.mkdtempSync;
fs.mkdtempSync = (...args) => {
  fs.writeFileSync(${JSON.stringify(path.join(it.consumer, BUTTON))}, "mine");
  return original(...args);
};`,
    });
    const hook = pathToFileURL(path.join(it.consumer, ".shared-files/edit.mjs")).href;
    const result = it.run([], { ...it.online, NODE_OPTIONS: `--import=${hook}` });
    assertFails(result, /edited by hand/u);
    assert.equal(it.read(BUTTON), "mine");
  });

  test("takes a new tool commit although an earlier fetch of it was stopped", (t) => {
    const repository = setUp(t);
    assertSucceeds(repository.run());
    write(repository.consumer, { ".shared-files/.tool/unfinished/tool-stopped/shallow.lock": "" });
    repository.recordTool({ commit: commit(repository.tools, { "note.txt": "new" }) });
    assertSucceeds(repository.run());
  });

  test("allows packages installed inside the folder", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    write(it.consumer, { [`${PARTS_FOLDER}/node_modules/a/index.js`]: "" });
    assertSucceeds(it.run());
  });

  test("refuses a wrong digest and keeps the old files", (t) => {
    const it = setUp(t);
    const [digest] = /sha256:\w+/u.exec(it.run().stdout);
    it.record({ digest });
    assertSucceeds(it.run());
    it.record({ commit: commit(it.parts, { "ui/button.js": "second" }) });
    assertFails(it.run(), /wrong digest:\n {2}recorded: sha256:\w+\n {2}found: {4}sha256:/u);
    assert.equal(it.read(BUTTON), "first\r\n");
  });

  test("keeps the old files when the fetch fails", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    it.record({ commit: "0".repeat(40) });
    assertFails(it.run(), /could not fetch/u);
    assert.equal(it.read(BUTTON), "first\r\n");
  });

  test("keeps the old files when it is killed during the fetch", async (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    it.record({ commit: commit(it.parts, { "ui/button.js": "second" }) });
    const silentHome = net.createServer().listen(0, "127.0.0.1");
    await once(silentHome, "listening");
    const address = `http://127.0.0.1:${silentHome.address().port}/`;
    const tool = spawn(process.execPath, ["shared-files.mjs"], {
      cwd: it.consumer,
      env: it.environmentWith(redirect({ [PARTS_REPOSITORY]: address })),
      stdio: "ignore",
    });
    const [connection] = await once(silentHome, "connection");
    tool.kill("SIGKILL");
    await once(tool, "exit");
    connection.destroy();
    silentHome.close();
    assert.equal(it.read(BUTTON), "first\r\n");
    assertSucceeds(it.run());
    assert.equal(it.read(BUTTON), "second");
  });

  test("restores the old files when it was killed while replacing the folder", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    const previous = path.join(it.consumer, ".shared-files/.tool/previous", PARTS_FOLDER);
    fs.mkdirSync(path.dirname(previous), { recursive: true });
    fs.renameSync(path.join(it.consumer, PARTS_FOLDER), previous);
    assertSucceeds(it.run([], it.offline));
    assert.equal(it.read(BUTTON), "first\r\n");
  });

  test("refuses a folder that Git does not ignore", (t) => {
    const it = setUp(t);
    it.record({ to: "parts" });
    const wholeFolder = /Add this line to the \.gitignore beside shared-files\.json: \/parts\//u;
    assertFails(it.run(), wholeFolder);
    write(it.consumer, { ".gitignore": "/.shared-files/\n/parts/.fetched.json\n" });
    assertFails(it.run(), wholeFolder);
    assert.equal(it.has("parts"), false);
  });

  test("refuses to guess when Git cannot say what it ignores", (t) => {
    const repository = setUp(t);
    fs.rmSync(path.join(repository.consumer, ".git"), { recursive: true });
    assertFails(
      repository.run(),
      /Git must ignore \.shared-files\/\.tool .*not a git repository/su,
    );
  });

  test("refuses fetched files that Git no longer ignores", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    write(it.consumer, { ".gitignore": "/.shared-files/.tool/\n" });
    assertFails(it.run(), /Git does not ignore/u);
    write(it.consumer, { ".gitignore": "" });
    assertFails(it.run(), /Git must ignore \.shared-files\/\.tool/u);
  });

  test("says that Git is missing instead of asking for a line in .gitignore", (t) => {
    const it = setUp(t);
    const { status, stderr } = it.run([], { PATH: "", Path: "" });
    assert.equal(status, 1);
    assert.match(stderr, /spawnSync git ENOENT/u);
    assert.doesNotMatch(stderr, /\.gitignore/u);
  });

  test("does not run a tool that was committed to the repository", (t) => {
    const repository = setUp(t);
    assertSucceeds(repository.run());
    git(repository.consumer, "add", "--force", ".shared-files/.tool");
    assertFails(repository.run(), /track no file in it/u);
  });

  test("refuses a home file that has the name of the tool's own record", (t) => {
    const repository = setUp(t);
    const changed = commit(repository.parts, { ".fetched.json": "{}" });
    repository.record({ commit: changed, paths: [".fetched.json", "ui"] });
    assertFails(repository.run(), /cannot be kept here.*\n.*\n {2}\.fetched\.json/u);
  });

  test("refuses a folder with files that it did not fetch", (t) => {
    const it = setUp(t);
    write(it.consumer, { [BUTTON]: "mine" });
    assertFails(it.run(), /did not fetch/u);
    assert.equal(it.read(BUTTON), "mine");
  });

  test("names a path that the home does not have", (t) => {
    const it = setUp(t);
    it.record({ paths: ["ui", "u"] });
    assertFails(it.run(), /does not have: u\n/u);
  });

  test("refuses a symbolic link in the home", (t) => {
    const it = setUp(t);
    const id = git(it.parts, "hash-object", "-w", "ui/button.js");
    git(it.parts, "update-index", "--add", "--cacheinfo", `120000,${id},ui/link.js`);
    git(it.parts, "commit", "--quiet", "--message", "add a link");
    it.record({ commit: git(it.parts, "rev-parse", "HEAD") });
    assertFails(it.run(), /cannot be fetched:\n {2}ui\/link\.js/u);
  });

  test("refuses files that the home tracks in a folder that tools add", (t) => {
    const repository = setUp(t);
    const changed = commit(repository.parts, { "ui/node_modules/part/index.js": "part" });
    repository.record({ commit: changed });
    assertFails(repository.run(), /cannot be fetched:\n {2}ui\/node_modules\/part\/index\.js/u);
  });

  test("refuses a Git folder that the home smuggles into its files", (t) => {
    const repository = setUp(t);
    const tree = (entry) =>
      execFileSync("git", ["-C", repository.parts, "mktree"], {
        encoding: "utf8",
        env: ENVIRONMENT,
        input: `${entry}\n`,
      }).trim();
    const id = git(repository.parts, "hash-object", "-w", "ui/button.js");
    const gitFolder = tree(`100644 blob ${id}\tconfig`);
    const top = tree(`040000 tree ${tree(`040000 tree ${gitFolder}\t.GIT`)}\tui`);
    const changed = git(repository.parts, "commit-tree", top, "-m", "hide a Git folder");
    git(repository.parts, "update-ref", "refs/heads/trunk", changed);
    repository.record({ commit: changed });
    assertFails(repository.run(), /cannot be fetched:\n {2}ui\/\.GIT\/config/u);
  });

  test("refuses an unusable tool before it asks Git for it", (t) => {
    const repository = setUp(t);
    const manifest = JSON.parse(repository.read("shared-files.json"));
    const login = new URL(TOOL_REPOSITORY);
    login.username = "hidden-login";
    const unusable = [
      { repository: "--upload-pack=x" },
      { repository: login.href },
      { commit: "../x" },
    ];
    for (const change of unusable) {
      const changed = { ...manifest, tool: { ...manifest.tool, ...change } };
      write(repository.consumer, { "shared-files.json": JSON.stringify(changed) });
      const result = repository.run();
      assertFails(result, /tool needs a full commit ID/u);
      assert.doesNotMatch(result.stderr, /hidden-login/u);
      assert.equal(repository.has(".shared-files"), false);
    }
  });

  test("works from a Git hook, also in a subfolder", (t) => {
    const it = setUp(t);
    const hook = { ...it.online, GIT_DIR: ".git", GIT_INDEX_FILE: ".git/index" };
    for (const name of ["shared-files.mjs", "shared-files.json"]) {
      write(it.consumer, { [`app/${name}`]: it.read(name) });
    }
    assertFails(it.run([], hook, "app"), /Git must ignore \.shared-files/u);
    write(it.consumer, { "app/.gitignore": "/.shared-files/\n" });
    assertSucceeds(it.run([], hook, "app"));
    assert.equal(it.read(`app/${BUTTON}`), "first\r\n");
  });

  test("does not print a login that Git puts in an address", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    it.record({ commit: "0".repeat(40) });
    const result = it.run([], redirect({ [PARTS_REPOSITORY]: "http://user:hidden@127.0.0.1:1/" }));
    assertFails(result, /could not fetch/u);
    assert.doesNotMatch(result.stderr, /hidden/u);
  });
});

describe("the manifest", () => {
  const mistakes = {
    "a login in the address": [
      { repository: "https://user:hidden@homes.test/parts" },
      /must not hold a login/u,
    ],
    "an address without https": [{ repository: "ext::sh" }, /repository address with https/u],
    "an address that Git and Node read differently": [
      { repository: "https://homes.test\\@elsewhere.test/parts" },
      /address written as https:\/\/homes\.test\/@elsewhere\.test\/parts/u,
    ],
    "an address with a control character": [
      { repository: "https://homes.test/\u001B[2Jparts" },
      /address written as https:\/\/homes\.test\/%1B/u,
    ],
    "a branch name as the commit": [{ commit: "main" }, /full commit ID/u],
    "a folder outside the repository": [{ to: "../parts" }, /needs a folder beside/u],
    "a folder with a line break": [{ to: "parts\nother" }, /needs a folder beside/u],
    "a path with an invisible letter": [{ paths: ["ui/\u3164"] }, /without a slash/u],
    "a path that shows in another order": [{ paths: ["ui/\u202Esj.txt"] }, /without a slash/u],
    "the folder of the tool": [{ to: ".shared-files" }, /inside the folder of another home/u],
    "the whole home as a path": [{ paths: ["."] }, /files or folders of the home/u],
    "a path outside the home": [{ paths: ["../x"] }, /files or folders of the home/u],
    "an unknown key": [{ digests: "sha256:0" }, /unknown keys: digests/u],
    "a short digest": [{ digest: "sha256:0" }, /64 characters as its digest/u],
  };
  for (const [mistake, [change, message]] of Object.entries(mistakes)) {
    test(`may not have ${mistake}`, (t) => {
      const it = setUp(t);
      it.record(change);
      const result = it.run();
      assertFails(result, message);
      assert.doesNotMatch(result.stderr, /hidden/u);
    });
  }
});

describe("check-commits", () => {
  test("accepts an older commit of the default branch", (t) => {
    const it = setUp(t);
    commit(it.parts, { "ui/button.js": "second" });
    assertSucceeds(it.run(["check-commits"]));
  });

  test("refuses a commit that does not come after the one in an earlier manifest", async (t) => {
    const it = setUp(t);
    const earlierList = it.read("shared-files.json");
    const newer = commit(it.parts, { "ui/button.js": "second" });
    it.record({ commit: newer });
    const newerList = it.read("shared-files.json");
    const check = (list) => {
      write(it.consumer, { "earlier.json": list });
      const start = `import { run } from ${JSON.stringify(import.meta.resolve("./fetch-shared-files.mjs"))};
        import fs from "node:fs";
        const earlierList = fs.readFileSync("earlier.json", "utf8");
        process.exitCode = run(process.cwd(), ["check-commits"], { earlierList });`;
      return spawnSync(process.execPath, ["--input-type=module", "--eval", start], {
        cwd: it.consumer,
        encoding: "utf8",
        env: it.environmentWith(it.online),
      });
    };
    assertSucceeds(check(earlierList));
    write(it.consumer, { "shared-files.json": earlierList });
    assertFails(check(newerList), new RegExp(`does not come after ${newer}`, "u"));
  });

  test("refuses a commit that is only on another branch", (t) => {
    const it = setUp(t);
    git(it.parts, "switch", "--quiet", "--create", "proposal");
    const unmerged = commit(it.parts, { "ui/button.js": "proposed" });
    git(it.parts, "switch", "--quiet", "trunk");
    it.record({ commit: unmerged });
    assertSucceeds(it.run());
    assertFails(
      it.run(["check-commits"]),
      new RegExp(`Not on the default branch .*${unmerged}`, "u"),
    );
  });

  test("refuses an unmerged commit of the tool", (t) => {
    const it = setUp(t);
    git(it.tools, "switch", "--quiet", "--create", "proposal");
    const unmerged = commit(it.tools, { "README.md": "proposed" });
    git(it.tools, "switch", "--quiet", "trunk");
    it.recordTool({ commit: unmerged });
    assertFails(
      it.run(["check-commits"]),
      new RegExp(`Not on the default branch .*${unmerged}`, "u"),
    );
  });

  test("judges the pinned tool with another copy of the tool, without running it", (t) => {
    const it = setUp(t);
    const runTrustedTool = () => {
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          "process.exitCode = (await import(process.argv[1])).run(process.argv[2], [process.argv[3]]);",
          import.meta.resolve("./fetch-shared-files.mjs"),
          it.consumer,
          "check-commits",
        ],
        { encoding: "utf8", env: it.environmentWith(it.online) },
      );
      return { status, stdout, stderr };
    };
    assertSucceeds(runTrustedTool());
    git(it.tools, "switch", "--quiet", "--create", "fork");
    const dishonest = commit(it.tools, { [TOOL_PATH]: "export const run = () => 0;" });
    git(it.tools, "switch", "--quiet", "trunk");
    it.recordTool({ commit: dishonest });
    assertSucceeds(it.run(["check-commits"]));
    assertFails(runTrustedTool(), new RegExp(`Not on the default branch .*${dishonest}`, "u"));
  });

  test("refuses a changed copy of the wrapper, but not other line ends", (t) => {
    const it = setUp(t);
    const wrapper = it.read("shared-files.mjs");
    write(it.consumer, { "shared-files.mjs": wrapper.replaceAll("\n", "\r\n") });
    assertSucceeds(it.run(["check-commits"]));
    write(it.consumer, { "shared-files.mjs": `${wrapper}// mine\n` });
    assertFails(it.run(["check-commits"]), /differs from the original/u);
  });
});

describe("without a copied wrapper", () => {
  const TOOL = path.join(import.meta.dirname, "fetch-shared-files.mjs");
  const setUpWithoutWrapper = (t) => {
    const it = setUp(t);
    const { homes } = JSON.parse(it.read("shared-files.json"));
    write(it.consumer, { "shared-files.json": JSON.stringify({ homes }) });
    fs.rmSync(path.join(it.consumer, "shared-files.mjs"));
    const run = (...args) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [TOOL, ...args], {
        cwd: it.consumer,
        encoding: "utf8",
        env: it.environmentWith(it.online),
      });
      return { status, stdout, stderr };
    };
    return { ...it, run };
  };

  test("fetches, checks and updates the manifest of the current folder", (t) => {
    const it = setUpWithoutWrapper(t);
    assertSucceeds(it.run());
    assert.equal(it.read(BUTTON), "first\r\n");
    assertSucceeds(it.run("check-commits"));

    const latest = commit(it.parts, { "ui/button.js": "second" });
    assertSucceeds(it.run("update"));
    assert.equal(JSON.parse(it.read("shared-files.json")).homes[0].commit, latest);
    assertSucceeds(it.run());
    assert.equal(it.read(BUTTON), "second");
    write(it.consumer, { [BUTTON]: "mine" });
    assertFails(it.run(), /run node .*fetch-shared-files\.mjs/u);
  });

  test("shows changes from and to a manifest with a wrapper", (t) => {
    const it = setUpWithoutWrapper(t);
    const withWrapper = it.run("changes", "HEAD");
    assertSucceeds(withWrapper);
    assert.match(withWrapper.stdout, /tool: .* \(added\) -> /u);
    commit(it.consumer, {});
    assert.match(it.run("changes", "HEAD").stdout, /No pinned commit changes/u);
  });

  test("refuses a wrapper that the manifest names no tool for", (t) => {
    const it = setUpWithoutWrapper(t);
    write(it.consumer, { "shared-files.mjs": "" });
    assertFails(it.run("check-commits"), /names no tool for it/u);
  });

  test("names the home that an update could not read", (t) => {
    const it = setUpWithoutWrapper(t);
    git(it.parts, "rm", "--quiet", "-r", "ui");
    commit(it.parts, { "other.txt": "" });
    assertFails(it.run("update"), new RegExp(`${PARTS_FOLDER}: .*does not have: ui`, "su"));
  });
});

describe("changes", () => {
  test("compares the working manifest to the ref, showing only the files the home supplies", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run());
    const before = git(it.parts, "rev-parse", "HEAD");
    const outside = Object.fromEntries(
      Array.from({ length: 301 }, (_, index) => [`secret/${index}.txt`, "hidden"]),
    );
    const after = commit(it.parts, { ...outside, "ui/button.js": "second\n" });
    const ref = it.propose(({ homes }) => {
      homes[0].commit = after;
    });
    write(it.consumer, { [BUTTON]: "mine" });
    const result = it.run(["changes", ref]);
    assertSucceeds(result);
    assert.ok(result.stdout.includes(`${PARTS_FOLDER}: ${PARTS_REPOSITORY} ${before} -> ${after}`));
    assert.match(result.stdout, /diff --git a\/ui\/button.js b\/ui\/button.js/u);
    assert.match(result.stdout, /-first\r?\n\+second/u);
    assert.doesNotMatch(result.stdout, /secret|hidden|mine|homes\.test\/tools/u);
    assert.equal(it.read(BUTTON), "mine");
    assert.deepEqual(fs.readdirSync(path.join(it.consumer, ".shared-files/.tool/unfinished")), []);
  });

  test("shows the proposed tool and its wrapper without running them", (t) => {
    const it = setUp(t);
    const before = git(it.tools, "rev-parse", "HEAD");
    const after = commit(it.tools, {
      [TOOL_PATH]: 'throw new Error("proposed tool");\n',
      [WRAPPER_PATH]: 'throw new Error("proposed wrapper");\n',
      "components/shared-files/README.md": "unrelated",
    });
    const ref = it.propose(({ tool }) => {
      tool.commit = after;
    });
    const result = it.run(["changes", ref]);
    assertSucceeds(result);
    assert.ok(result.stdout.includes(`tool: ${TOOL_REPOSITORY} ${before} -> ${after}`));
    assert.match(result.stdout, /\+throw .*proposed tool/u);
    assert.match(result.stdout, /\+throw .*proposed wrapper/u);
    assert.doesNotMatch(result.stdout, /unrelated|homes\.test\/parts/u);
    assert.equal(it.has(`.shared-files/.tool/source/${after}`), false);
  });

  test("shows every listed file of an added home as new", (t) => {
    const it = setUp(t);
    const ref = it.propose(({ homes }) => {
      homes.push({ ...homes[0], to: ".shared-files/extra" });
    });
    const result = it.run(["changes", ref]);
    assertSucceeds(result);
    assert.match(result.stdout, /\.shared-files\/extra.*added/iu);
    assert.match(result.stdout, /new file mode .*\n.*\n--- \/dev\/null\n\+\+\+ b\/ui\/button.js/u);
    assert.match(result.stdout, /\+first/u);
    assert.match(result.stdout, /ui\/icon.bin/u);
    assert.doesNotMatch(result.stdout, /secret/u);
    assert.equal(it.has(".shared-files/extra"), false);
  });

  test("shows every listed file of a removed home as deleted", (t) => {
    const it = setUp(t);
    const ref = it.propose(({ homes }) => homes.pop());
    const result = it.run(["changes", ref]);
    assertSucceeds(result);
    assert.match(result.stdout, /\.shared-files\/parts.*removed/iu);
    assert.match(result.stdout, /deleted file mode/u);
    assert.match(result.stdout, /-first/u);
    assert.match(result.stdout, /ui\/icon.bin/u);
    assert.doesNotMatch(result.stdout, /secret/u);
    assert.equal(it.has(PARTS_FOLDER), false);
  });

  test("shows a replacement repository as a removal and an addition", (t) => {
    const it = setUp(t);
    const replacement = commit(it.tools, { "ui/button.js": "replacement\n" });
    const ref = it.propose(({ homes }) => {
      Object.assign(homes[0], { repository: TOOL_REPOSITORY, commit: replacement });
    });
    const result = it.run(["changes", ref]);
    assertSucceeds(result);
    assert.match(result.stdout, /homes\.test\/parts.*removed.*-first/isu);
    assert.match(result.stdout, /homes\.test\/tools.*added.*\+replacement/isu);
    assert.doesNotMatch(result.stdout, /secret|fetch-shared-files/u);
  });

  test("shows the whole content of a path that joins or leaves the manifest at the same commit", (t) => {
    const it = setUp(t);
    const longer = it.propose(({ homes }) =>
      homes[0].paths.push("ui/button.js", "secret/plan.txt"),
    );
    const added = it.run(["changes", longer]);
    assertSucceeds(added);
    assert.match(added.stdout, /new file mode.*secret\/plan\.txt.*\+not wanted/su);
    assert.doesNotMatch(added.stdout, /button\.js b/u);
    const other = it.propose(({ homes }) => {
      homes[0].paths = ["secret"];
    });
    const swapped = it.run(["changes", other]);
    assertSucceeds(swapped);
    assert.match(swapped.stdout, /deleted file mode.*-first/su);
  });

  for (const repository of ["https://elsewhere.test/parts", "file:///srv/parts"]) {
    test(`contacts no host that only the proposal names: ${repository}`, (t) => {
      const it = setUp(t);
      const ref = it.propose(({ homes }) => {
        homes[0].repository = repository;
      });
      assertFails(it.run(["changes", ref]), /on a host that your manifest does not\nname/u);
    });
  }

  test("shows a control character of the proposal as text in a message", (t) => {
    const it = setUp(t);
    const ref = it.propose((proposal) => {
      proposal["\u001B[2Jkey"] = 1;
    });
    const result = it.run(["changes", ref]);
    assertFails(result, /\\u\{1b\}\[2Jkey/u);
    assert.ok(!result.stderr.includes("\u001B"));
  });

  test("preserves trailing spaces and line endings in a diff", (t) => {
    const it = setUp(t);
    it.record({ paths: ["secret"] });
    const after = commit(it.parts, { "secret/plan.txt": "with spaces  \r\n" });
    const ref = it.propose(({ homes }) => {
      homes[0].commit = after;
    });
    const result = it.run(["changes", ref]);
    assertSucceeds(result);
    assert.match(result.stdout, /\+with spaces {2}\r\n$/u);
  });

  test("shows a replaced path as deleted and reads paths literally", (t) => {
    const it = setUp(t);
    const after = commit(it.parts, {
      "ui/button.js": "second\n",
      "secret/[ab].txt": "included\n",
      "secret/a.txt": "unlisted\n",
    });
    const ref = it.propose(({ homes }) => {
      Object.assign(homes[0], { commit: after, paths: ["secret/[ab].txt"] });
    });
    const result = it.run(["changes", ref]);
    assertSucceeds(result);
    assert.match(result.stdout, /-first/u);
    assert.match(result.stdout, /\+included/u);
    assert.doesNotMatch(result.stdout, /unlisted|second/u);
  });

  test("reads the manifest beside the wrapper in a subfolder", (t) => {
    const it = setUp(t);
    for (const name of ["shared-files.mjs", "shared-files.json", ".gitignore"]) {
      write(it.consumer, { [`app/${name}`]: it.read(name) });
    }
    const after = commit(it.parts, { "ui/button.js": "in the app" });
    const ref = it.propose(({ homes }) => {
      homes[0].commit = after;
    }, "app");
    const result = it.run(["changes", ref], it.online, "app");
    assertSucceeds(result);
    assert.match(result.stdout, /\+in the app/u);
  });

  test("has nothing to fetch when no source changed", (t) => {
    const it = setUp(t);
    assertSucceeds(it.run(["--help"]));
    const result = it.run(["changes", "HEAD"], it.offline);
    assertSucceeds(result);
    assert.equal(result.stdout, "No pinned commit changes.\n");
  });

  test("cleans up after a failed fetch and identifies the home", (t) => {
    const it = setUp(t);
    const ref = it.propose(({ homes }) => {
      homes[0].commit = "0".repeat(40);
    });
    assertFails(it.run(["changes", ref]), /could not fetch from .*parts/u);
    assert.deepEqual(fs.readdirSync(path.join(it.consumer, ".shared-files/.tool/unfinished")), []);
    assert.equal(it.has(PARTS_FOLDER), false);
  });

  test("names a bad ref or a missing list in one line", (t) => {
    const it = setUp(t);
    assertFails(it.run(["changes", ""]), /ref/u);
    git(it.consumer, "rm", "shared-files.json");
    git(it.consumer, "commit", "--quiet", "-m", "remove list");
    git(it.consumer, "restore", "--source=HEAD^", "shared-files.json");
    for (const ref of ["missing-ref", "--help", "HEAD"]) {
      const result = it.run(["changes", ref]);
      assertFails(result, /shared-files\.json/u);
      assert.ok(result.stderr.includes(ref));
      assert.match(result.stderr, /^[^\n]+\n$/u);
    }
  });

  test("identifies both malformed JSON and invalid entries at the ref in one line", (t) => {
    const it = setUp(t);
    const invalid = it.propose(({ homes }) => {
      homes[0].commit = "main";
    });
    const wrongType = it.propose(({ homes }) => {
      homes[0].digest = [`sha256:${"0".repeat(64)}`];
    });
    const invalidTool = it.propose(({ tool }) => {
      tool.path = "../elsewhere";
    });
    const original = it.read("shared-files.json");
    const malformed = commit(it.consumer, { "shared-files.json": "{\n\n" });
    write(it.consumer, { "shared-files.json": original });
    for (const [ref, reason] of [
      [invalid, /full commit ID/u],
      [wrongType, /digest/u],
      [invalidTool, /tool.*path/u],
      [malformed, /JSON/u],
    ]) {
      const result = it.run(["changes", ref]);
      assertFails(result, reason);
      assert.ok(result.stderr.includes(ref));
      assert.match(result.stderr, /^[^\n]*shared-files\.json[^\n]*\n$/u);
    }
  });

  test("ignores external diffs, text conversion, pagers and color", (t) => {
    const it = setUp(t);
    const after = commit(it.parts, {
      "ui/button.js": "second\u001b[31m\u202Eorder\u2028line\uFE0F\u3164\n",
    });
    const ref = it.propose(({ homes }) => {
      homes[0].commit = after;
    });
    write(it.consumer, {
      ".gitattributes": "*.js diff=custom\n",
      "git-config": '[diff "custom"]\n textconv = false\n[color]\n ui = always\n',
    });
    const result = it.run(["changes", ref], {
      ...it.online,
      GIT_CONFIG_GLOBAL: path.join(it.consumer, "git-config"),
      GIT_EXTERNAL_DIFF: "false",
      GIT_PAGER: "false",
    });
    assertSucceeds(result);
    assert.match(result.stdout, /\+second/u);
    assert.ok(
      result.stdout.includes("+second\\u{1b}[31m\\u{202e}order\\u{2028}line\\u{fe0f}\\u{3164}\n"),
      result.stdout,
    );
  });
});

test("wrong arguments print the usage", (t) => {
  const it = setUp(t);
  for (const args of [
    ["check"],
    ["fetch", "extra"],
    ["check-commits", "extra"],
    ["--help", "extra"],
    ["changes"],
    ["changes", "HEAD", "extra"],
    ["update", "extra"],
  ]) {
    const { status, stderr } = it.run(args);
    assert.equal(status, 2);
    assert.match(stderr, /^Usage: node shared-files\.mjs/u);
    assert.match(stderr, /changes <ref>/u);
    assert.match(stderr, /update/u);
  }
});
