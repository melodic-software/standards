import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { RENDERED, readPreferences, renderAll } from "./render.mjs";

const contentOf = (name, text) => (name.endsWith(".json") ? JSON.parse(text) : text);

test("the rendered files match the preferences", () => {
  const expected = renderAll();
  assert.deepEqual(new Set(readdirSync(RENDERED)), new Set(Object.keys(expected)));
  for (const [name, content] of Object.entries(expected)) {
    const found = readFileSync(path.join(RENDERED, name), "utf8");
    assert.deepEqual(
      contentOf(name, found),
      contentOf(name, content),
      `${name} is stale. Fix: npm run render:global-agent-settings`,
    );
  }
});

test("a refused command is refused with options between its words, for tools that can match them", () => {
  const { deny } = JSON.parse(renderAll()["claude-code.json"]).permissions;
  for (const rule of [
    "Bash(gh *pr *merge *--admin*)",
    "Bash(gh *api *pulls/*/merge*)",
    "Bash(git credential fill*)",
    "PowerShell(git -* credential fill*)",
    "Read(//**/.ssh/**)",
  ]) {
    assert.ok(deny.includes(rule), rule);
  }
});

test("each own list of auto mode keeps the built-in rules", () => {
  const { autoMode } = JSON.parse(renderAll()["claude-code.json"]);
  for (const [name, rules] of Object.entries(autoMode)) {
    assert.ok(rules.includes("$defaults"), name);
  }
});

const refusedByClaudeCode = (command) =>
  JSON.parse(renderAll()["claude-code.json"])
    .permissions.deny.filter((rule) => rule.startsWith("Bash("))
    .map((rule) => rule.slice("Bash(".length, -1).split("*").map(RegExp.escape).join("[^]*"))
    .some((pattern) => new RegExp(`^${pattern}$`, "u").test(command));

test("a merge that bypasses the required checks is refused, however it is written", () => {
  for (const command of [
    "gh pr merge 7 --squash --admin",
    "gh pr -R acme/demo merge 7 --admin",
    "gh api -X PUT repos/acme/demo/pulls/7/merge",
    "gh api --method=PUT /repos/acme/demo/pulls/7/merge -f merge_method=squash",
    "gh api repos/acme/demo/pulls/7/merge -XPUT",
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"PR_7\"}) { clientMutationId } }'",
    "gh api -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }' graphql",
  ]) {
    assert.ok(refusedByClaudeCode(command), command);
  }
});

test("reading a pull request and merging it through the required checks stay allowed", () => {
  for (const command of [
    "gh pr merge 7 --squash --match-head-commit 0a337fda",
    "gh pr comment 7 --body-file note.md",
    "gh api repos/acme/demo/pulls/7 --jq .merged",
    "gh api repos/acme/demo/pulls/7/files",
    'gh api graphql -f query=\'{ repository(owner: "acme", name: "demo") { mergeQueue { url } } }\'',
  ]) {
    assert.ok(!refusedByClaudeCode(command), command);
  }
});

test("making a release or adding files to one is refused, and reading one is not", () => {
  for (const command of [
    "gh release create evidence-7 --draft before.png",
    "gh release new evidence-7 --draft",
    "gh -R acme/demo release upload evidence-7 film.webm",
  ]) {
    assert.ok(refusedByClaudeCode(command), command);
  }
  for (const command of ["gh release view v1.0.0", "gh release list", "gh release download"]) {
    assert.ok(!refusedByClaudeCode(command), command);
  }
});

test("Claude Code publishes no artifact pages and keeps its folder for temporary files", () => {
  const settings = JSON.parse(renderAll()["claude-code.json"]);
  assert.ok(settings.permissions.deny.includes("Artifact"));
  assert.equal(settings.enableArtifact, true);
});

test("Antigravity CLI gets no rule that could never match", () => {
  const { deny } = JSON.parse(renderAll()["antigravity.json"]).permissions;
  assert.deepEqual(deny, [
    "command(gh pr merge --admin)",
    "command(gh release create)",
    "command(gh release new)",
    "command(gh release upload)",
    "command(git credential fill)",
    "command(msedge.exe)",
    "command(chrome.exe)",
  ]);
});

test("a command that starts a Windows browser or names its path is refused, and others are not", () => {
  for (const command of [
    "msedge.exe https://example.com",
    '"/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" https://example.com',
    "/mnt/c/Chrome/chrome.exe",
    'powershell.exe -Command "Start-Process msedge https://example.com"',
    "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -c 'Start-Process chrome'",
    'powershell.exe -c "start msedge https://example.com"',
    "cmd.exe /c start msedge https://example.com",
    "/mnt/c/Windows/System32/cmd.exe /c start chrome",
    "ls /mnt/c/Chrome/chrome.exe",
  ]) {
    assert.ok(refusedByClaudeCode(command), command);
  }
  for (const command of [
    "playwright-cli open https://example.com",
    "playwright-cli attach --extension=chrome",
    "xdg-open https://example.com",
    "xdg-open /srv/reports/chrome-and-msedge.html",
    "powershell.exe -Command Get-Date",
    "cmd.exe /c dir",
  ]) {
    assert.ok(!refusedByClaudeCode(command), command);
  }
});

test("starting a Windows browser from PowerShell is refused, and starting another program is not", () => {
  const { deny } = JSON.parse(renderAll()["claude-code.json"]).permissions;
  const refused = (command) =>
    deny
      .filter((rule) => rule.startsWith("PowerShell("))
      .map((rule) =>
        rule.slice("PowerShell(".length, -1).split("*").map(RegExp.escape).join("[^]*"),
      )
      .some((pattern) => new RegExp(`^${pattern}$`, "u").test(command));
  assert.ok(refused("Start-Process msedge https://example.com"));
  assert.ok(refused("Start-Process -FilePath chrome"));
  assert.ok(!refused("Start-Process notepad"));
  assert.ok(!deny.some((rule) => rule.includes("*/Start-Process")));
});

const renderPlanted = (...refusedCommands) => renderAll({ ...readPreferences(), refusedCommands });

test("a planted command of one word is refused by Claude Code and Codex", () => {
  const planted = { command: ["planted.exe"], reason: 'Use "other" instead.' };
  const files = renderPlanted(planted, { command: ["bare.exe"] });
  const { deny } = JSON.parse(files["claude-code.json"]).permissions;
  assert.deepEqual(
    deny.filter((rule) => rule.includes("planted.exe")),
    [
      "Bash(planted.exe*)",
      "PowerShell(planted.exe*)",
      "Bash(*/planted.exe*)",
      "PowerShell(*/planted.exe*)",
    ],
  );
  assert.equal(
    files["codex.rules"],
    `prefix_rule(
    pattern = ["planted.exe"],
    decision = "forbidden",
    justification = "Use \\"other\\" instead.",
)

prefix_rule(
    pattern = ["bare.exe"],
    decision = "forbidden",
)
`,
  );
  assert.deepEqual(JSON.parse(files["codex-not-enforced.json"]), []);
});

test("a planted command that Codex cannot enforce is reported and gets no rule", () => {
  const files = renderPlanted(
    { command: ["planted.exe"], argument: "open*page" },
    { command: ["planted", "sub", "word"] },
  );
  assert.equal(files["codex.rules"], "");
  assert.deepEqual(JSON.parse(files["codex-not-enforced.json"]), [
    "planted.exe open*page",
    "planted sub word",
  ]);
});
