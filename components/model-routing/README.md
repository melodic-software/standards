# Model levels

[`levels.json`](levels.json) says which Claude Code [model alias](https://code.claude.com/docs/en/model-config#model-aliases) each model level stands for. Automation asks for a level, and no file holds a model version: [ADR 0011](../../docs/adr/0011-choose-models-by-level-and-store-no-version.md) gives the reasons and says when a person changes a word.

The sync carries the file to `melodic-software/ci-workflows`, its only reader. Edit it here, never there.
