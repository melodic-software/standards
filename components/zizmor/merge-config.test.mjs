import assert from "node:assert/strict";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import { mergeZizmorConfigs } from "./merge-config.mjs";

const BASE_CONFIG = `rules:
  dependabot-cooldown:
    config:
      days: 3
  unpinned-uses:
    config:
      policies:
        "melodic-software/*": ref-pin
        "*": hash-pin
`;

test("merges explicit dangerous-triggers ignore paths while preserving base security rules", () => {
  const overlay = `rules:
  dangerous-triggers:
    ignore:
      - on-pull-request-review.yml
      - file-demotion-issues.yml
`;
  const merged = parseYaml(mergeZizmorConfigs(BASE_CONFIG, overlay));
  assert.equal(merged.rules["dependabot-cooldown"].config.days, 3);
  assert.equal(merged.rules["unpinned-uses"].config.policies["*"], "hash-pin");
  assert.deepEqual(merged.rules["dangerous-triggers"].ignore, [
    "on-pull-request-review.yml",
    "file-demotion-issues.yml",
  ]);
});

test("returns base config unchanged when overlay is absent", () => {
  const merged = parseYaml(mergeZizmorConfigs(BASE_CONFIG, null));
  assert.equal(merged.rules["dependabot-cooldown"].config.days, 3);
  assert.equal(merged.rules["dangerous-triggers"], undefined);
});

test("allow-full-config extracts dangerous-triggers without altering base unpinned-uses", () => {
  const fullRepoConfig = `rules:
  unpinned-uses:
    config:
      policies:
        "*": hash-pin
  dangerous-triggers:
    ignore:
      - on-pull-request-review.yml
`;
  const merged = parseYaml(mergeZizmorConfigs(BASE_CONFIG, fullRepoConfig, { strictRules: false }));
  assert.equal(merged.rules["unpinned-uses"].config.policies["melodic-software/*"], "ref-pin");
  assert.deepEqual(merged.rules["dangerous-triggers"].ignore, ["on-pull-request-review.yml"]);
});

test("accepts indentless YAML block sequences in repository overlays", () => {
  const indentlessOverlay = `rules:
  dangerous-triggers:
    ignore:
    - on-pull-request-review.yml
    - file-demotion-issues.yml
`;
  const merged = parseYaml(mergeZizmorConfigs(BASE_CONFIG, indentlessOverlay));
  assert.deepEqual(merged.rules["dangerous-triggers"].ignore, [
    "on-pull-request-review.yml",
    "file-demotion-issues.yml",
  ]);
});

test("rejects overlays attempting to modify unpinned-uses, disable rules, or use wildcards", () => {
  assert.throws(
    () => mergeZizmorConfigs(BASE_CONFIG, "rules:\n  unpinned-uses:\n    disable: true\n"),
    /disallowed rule "unpinned-uses"/,
  );
  assert.throws(
    () => mergeZizmorConfigs(BASE_CONFIG, "rules:\n  dangerous-triggers:\n    disable: true\n"),
    /may only set "ignore"/,
  );
  assert.throws(
    () =>
      mergeZizmorConfigs(
        BASE_CONFIG,
        'rules:\n  dangerous-triggers:\n    ignore:\n      - "*.yml"\n',
      ),
    /without wildcards/,
  );
});

test("merges line-pinned github-app ignores and rejects unpinned github-app entries", () => {
  const overlay = `rules:
  dangerous-triggers:
    ignore:
      - on-pull-request-review.yml:6
  github-app:
    ignore:
      - sync-standards.yml:185
`;
  const merged = parseYaml(mergeZizmorConfigs(BASE_CONFIG, overlay));
  assert.deepEqual(merged.rules["dangerous-triggers"].ignore, ["on-pull-request-review.yml:6"]);
  assert.deepEqual(merged.rules["github-app"].ignore, ["sync-standards.yml:185"]);
  assert.throws(
    () =>
      mergeZizmorConfigs(
        BASE_CONFIG,
        "rules:\n  github-app:\n    ignore:\n      - sync-standards.yml\n",
      ),
    /line-pinned/,
  );
});
