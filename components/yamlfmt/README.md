# `yamlfmt`

Shared `yamlfmt` formatter configuration aligned with `.editorconfig` (2-space
indentation, LF line endings, trailing newline) and `yamllint` (`document-start`
disabled, 2 spaces before inline comments, indented sequence items, single blank
lines preserved).

## Usage

```bash
yamlfmt -conf components/yamlfmt/.yamlfmt.yaml -lint .github/workflows .github/actions
```
