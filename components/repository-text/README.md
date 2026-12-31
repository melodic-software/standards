# Repository text

Cross-platform text normalization for editors and Git.

The root [`.editorconfig`](../../.editorconfig) and
[`.gitattributes`](../../.gitattributes) jointly define whitespace, encoding,
and line-ending behavior. Their tool-mandated root locations are the canonical
source; this directory contains only the component documentation, not duplicate
copies.

| Component | File | Enroll a repository in it |
| --- | --- | --- |
| `repository-text` | `.gitattributes` | Only while it has an earlier version of the file. A repository with the current version keeps it as a file of its own, and a new repository starts with that version. |
| `editorconfig` | `.editorconfig` | By default. `repository-text` requires it, so a repository that still gets `.gitattributes` from the sync lists both. |

EditorConfig validation is a separate capability in
[`editorconfig-checker`](../editorconfig-checker/). Git index normalization is
enforced by the `check-line-endings` action in `ci-workflows`
(`eol-renormalize` in `run-checks.yml`).
