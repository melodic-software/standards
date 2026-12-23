# Repository text

Cross-platform text normalization for editors and Git.

The root [`.editorconfig`](../../.editorconfig) and
[`.gitattributes`](../../.gitattributes) jointly define whitespace, encoding,
and line-ending behavior. Their tool-mandated root locations are the canonical
source; this directory contains only the component documentation, not duplicate
copies.

| Component | File | Enroll a repository in it |
| --- | --- | --- |
| `repository-text` | `.gitattributes` | By default. It requires `editorconfig`, so the repository gets both files. |
| `editorconfig` | `.editorconfig` | Alone, when the repository needs Git attributes of its own, such as Git LFS filters. |

EditorConfig validation is a separate capability in
[`editorconfig-checker`](../editorconfig-checker/). Git index normalization is
enforced by the `check-line-endings` action in `ci-workflows`
(`eol-renormalize` in `run-checks.yml`).
