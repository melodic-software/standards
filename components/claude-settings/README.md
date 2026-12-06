# Claude settings targets

Exact per-repository `.claude/settings.json` payloads and the shared base fragment (`base/settings.json`).

- **Conformance check:** [`distribution/check-claude-settings-targets.sh`](../../distribution/check-claude-settings-targets.sh) asserts shared marketplace registration and SessionStart hooks across every target file under `targets/`.
- **Ownership & delivery:** byte-exact sync via [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) ([distribution contract](../../distribution/README.md#ownership-model)).
