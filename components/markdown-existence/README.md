# Markdown existence

Refuses a new or renamed Markdown file that [documentation existence](../../standards/engineering/documentation-existence.md#the-files-that-remain) does not keep. A file that the base already has can be edited or deleted.

[`policy.json`](policy.json) holds what is allowed without configuration ([schema](policy.schema.json)). A repository adds `{ "glob", "reason" }` entries to `allow` in `.github/markdown-existence.json` ([schema](repository-config.schema.json)).

```sh
node components/markdown-existence/check-markdown-existence.mjs --base-ref origin/main
node components/markdown-existence/check-markdown-existence.mjs --files -- path/to/staged.md
```

The `standards-markdown-existence` [hook job](../lefthook/README.md) runs it in every repository that has `.github/markdown-existence.json`; an empty `allow` list is enough. The policy checks of a pull request run it against the base branch.
