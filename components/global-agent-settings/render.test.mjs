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

test("Claude Code publishes no artifact pages and keeps its folder for temporary files", () => {
  const settings = JSON.parse(renderAll()["claude-code.json"]);
  assert.ok(settings.permissions.deny.includes("Artifact"));
  assert.equal(settings.enableArtifact, true);
});

test("Antigravity CLI gets no rule that could never match", () => {
  const { deny } = JSON.parse(renderAll()["antigravity.json"]).permissions;
  assert.deepEqual(deny, ["command(gh pr merge --admin)", "command(git credential fill)"]);
});

test("the Grok Build command line refuses the shared commands and files", () => {
  const settings = renderAll()["grok-build.toml"];
  for (const line of [
    "[memory]\nenabled = false",
    "[memory_v2]\nenabled = false",
    '[ui]\npermission_mode = "auto"',
    '"Bash(gh *pr *merge *--admin*)"',
    '"Bash(git -* credential fill*)"',
    '"Read(**/.ssh/**)"',
    '"Read(**/.grok/auth.json)"',
  ]) {
    assert.ok(settings.includes(line), line);
  }
});

test("the Grok Build command line loads no configuration of other tools or of the account", () => {
  const settings = renderAll()["grok-build.toml"];
  assert.match(settings, /\[compat\.claude\]\n(?:\w+ = false\n){5}/u);
  assert.match(settings, /\[compat\.codex\]\n(?:\w+ = false\n){2}/u);
  assert.match(settings, /\[managed_mcps\]\n(?:\w+ = false\n){2}/u);
});

test("the Grok Build desktop app steers auto-review away from each refused command", () => {
  const { autoRun } = JSON.parse(renderAll()["grok-build-desktop.json"]);
  assert.equal(autoRun.block_instructions.length, readPreferences().refusedCommands.length);
  assert.ok(autoRun.block_instructions[0].includes("`gh pr merge` with `--admin`"));
});
