# Comment policy

The org comment policy, as one file:
[`comment-policy.org.yaml`](comment-policy.org.yaml). No other repository holds a copy.
It holds what every repository shares: `comment_posture: necessary`,
`comment_lint: block`, the [doc-comment rule](#doc-comments), and the `comment_lint_allow` patterns for markers that
more than one repository uses, each with its reader's link.
Which comments `necessary` keeps, and what replaces the others, is the
[comment rule](https://github.com/melodic-software/claude-code-plugins/blob/main/lib/references/comment-keep-list.md).

## Why few comments

The posture is our own judgment: a stale comment misleads its reader, and no tool
checks a comment against the code; [wrong documentation greatly hindered language
models](https://arxiv.org/abs/2404.03114) while missing documentation had no
significant effect, and changes that left a comment inconsistent were [about 1.5 times
more likely to lead to a bug-introducing commit](https://arxiv.org/abs/2409.10781). The evidence is mixed:
comments had [no significant effect on correctness](https://doi.org/10.1007/s10664-018-9664-z)
for 277 programmers in small tasks, and made automated bug fixing [up to three times as
accurate](https://arxiv.org/abs/2601.23059).

## What reads it

The comment lint's resolver,
[`comment-settings.sh`](../lefthook/comment-lint/comment-settings.sh), reads it as the `org` layer, below the repository's own
`automation.json` (`conventions.commentPolicy.*`, canonical) and legacy
`docs/conventions/comment-policy.yaml` (fallback during migration; keys in `automation.json` win). The comment-lint hook and CI step, and
`/code-tidying:remove-comments`, take their posture and lint level from that
resolution. This repository owns the resolver and the lint. The code-tidying plugin in
[claude-code-plugins](https://github.com/melodic-software/claude-code-plugins) ships copies of
them, which are [frozen](../lefthook/README.md#copies-in-claude-code-plugins). List keys are the union of both files, org entries first; legacy YAML files may
tighten `comment_lint`, `comment_posture`, `doc_scope` or `doc_max_lines`, never
loosen them. Through `automation.json` (`conventions.commentPolicy`), a repository
may opt `comment_lint` down from `block` to `report` (never `off`) or raise
`doc_max_lines` (up to the schema ceiling of `40`). Under `necessary`, concise
local invariant/"why" comments starting with `Why:`, `Invariant:`, `Safety:`, or
`Constraint:` (at most `class_c_max_lines` lines) pass without requiring an
external URL. `class_c_max_lines` sets how many lines one linked or local-invariant
comment may hold; its default is our own judgment, since no source gives a number. Keys and
value types:
[`comment-policy.schema.json`](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/code-tidying/schemas/comment-policy.schema.json)
and `ci-workflows`' [`conventions.schema.json`](https://github.com/melodic-software/ci-workflows/blob/main/schemas/v1/conventions.schema.json).

## How a repository takes it

A repository takes this policy in `automation.json` (canonical config home):

```json
{
  "conventions": {
    "standardsRepository": "melodic-software/standards"
  }
}
```

Legacy `docs/conventions/source-control.yaml` (`standards_repository: melodic-software/standards`) remains supported as a fallback during migration (`automation.json` wins when set).

The [lint in this repository](../lefthook/comment-lint/comment-lint.sh) then reads the org file from
this folder as its `org` layer and prints
`melodic-software/standards:components/comment-policy/comment-policy.org.yaml` as
the source of its values. A `comment-policy.org.yaml` in that repository is not
read, and the lint names one that differs from this folder's file.

A copy of the lint outside this repository, and any copy when the line names another
repository, reads that repository's `components/comment-policy/comment-policy.org.yaml` from the
checkout lefthook keeps in the clone. For `melodic-software/standards`, the folder in
`STANDARDS_DIR` goes first. Without that file, the repository's own `comment-policy.org.yaml`
applies; when that is missing too, the lint says why it did not run, and a checkout of this
repository without the file is an error. The file counts only when git tracks it there, so
`STANDARDS_DIR` must be the root of a git checkout. A file there that git does not track is
reported, and the repository's own org file does not replace it.

Without the line, a repository takes the policy only from a `comment-policy.org.yaml` of its own.

Check out `components/comment-policy` together with `components/lefthook`: in a repository with
the line, the lint fails when the org file gives no valid level and posture.
[`comment-lint-ci.sh`](../lefthook/comment-lint/comment-lint-ci.sh) reads the line at the merge
base, so a pull request cannot opt itself out.

## Doc comments

A doc comment stays only if code outside the repository relies on it, or a tool turns
it into docs or help. Two keys set this:

- `doc_scope`: which doc comments may stay. `all`: every one. `public`: only those in the
  table below. `none`: none but the text a program reads.
- `doc_max_lines`: how many lines of text one doc comment may hold. The shared value is
  our own judgment. A line with only markers, XML tags or a help keyword such as
  `.SYNOPSIS` is not a line of text. Lines about a parameter, a result, an
  error or an example do not count either:
  [.NET](https://learn.microsoft.com/dotnet/csharp/language-reference/xmldoc/recommended-tags)
  and [PEP 257](https://peps.python.org/pep-0257/) want every parameter described. The lint knows the
  C# elements, tags such as `@param`, the Google, NumPy and Sphinx sections of a Python
  docstring, and the PowerShell help keywords; Go has no such parts.

A file that sets neither key keeps every doc comment.

| Language | Stays under `public` |
| --- | --- |
| C# | XML docs on a `public` or `protected` member whose containing types are all `public` or `protected` |
| JavaScript, TypeScript | JSDoc on an export, or on a member of one that is not private |
| Python | A docstring on a name with no leading underscore, in public classes and modules; `__all__` decides when the module sets it |
| PowerShell | Comment-based help on a function that `Export-ModuleMember` or the manifest's `FunctionsToExport` names, or on any function of a `.psm1` file when neither is set |
| Go | Docs on an exported name of an exported type, and one package doc per package: the one in `doc.go`, else in the first file by name. Nothing in a package under [`internal/`](https://pkg.go.dev/cmd/go#hdr-Internal_packages), and only the package doc in [`package main`](https://go.dev/ref/spec#Program_execution) |

Code in a test file, or in a folder named `test`, `tests`, `__tests__` or `<name>Tests`, has no readers outside the repository, so its doc
comments do not stay. In another language, the lint cannot tell what is public, so only
`doc_max_lines` applies.

[`Get-Help`](https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_comment_based_help)
shows the help of an exported PowerShell function, so that help may have any length.

Text a program reads always stays, at any length:

- a Python docstring that the file prints through `__doc__`, or that click, Typer or Cyclopts
  shows as help
- a cgo [`//export Name`](https://pkg.go.dev/cmd/cgo#hdr-C_references_to_Go) line in the comment
  directly above the Go function it names
- comment-based help on a PowerShell script that runs commands; a file that only defines
  functions, classes and variables is a library, and its file help does not stay
- JSDoc type tags in a JavaScript file that a type checker reads: the file starts with
  `// @ts-check`, or a `tsconfig` or `jsconfig` above it sets `checkJs` and does not exclude it

A doc comment that fails prints one finding. To clear it, delete the comment, move the fact
to the document that owns it, or shorten it. [`doc_comments.py`](../lefthook/comment-lint/doc_comments.py)
holds the rule, and [`doc_reference.py`](../lefthook/comment-lint/doc_reference.py) says which lines count.

## Lua doc comments

The lint judges a Lua `---` comment as an ordinary comment, so the
[doc-comment rule](#doc-comments) does not apply to it.
A `---` line that is a tool directive, such as `---@diagnostic`, still passes.

## What goes where

- Here: a value every repository takes, and an allow pattern for a marker
  used in two or more repositories.
- A repository's own [settings](#what-reads-it): its stricter values, optional
  `automation.json` opt-downs (`conventions.commentPolicy.lint: "report"` or a higher
  `docMaxLines`), and its own allow, exclude and keep-opening entries, each with a
  linked reason. A repository with none omits those keys.

## Changing it

Edit [`comment-policy.org.yaml`](comment-policy.org.yaml) and copy it byte for
byte to this repository's `docs/conventions/comment-policy.org.yaml`. The lint here reads
only the file in this folder. The code-tidying plugin reads the copy when it runs in a clone of
this repository with no `STANDARDS_DIR` and no checkout from `lefthook install`.

Every reason above an allow entry is at most 2 comment lines and ends in
a link to the marker's reader or generator, the shape the lint accepts under
`necessary`. [`comment-policy.test.sh`](comment-policy.test.sh) fails when the
file holds a repository-specific key, a pattern misses its marker or matches an
ordinary comment, a reason breaks that shape, or the copy differs.

Rollback: change the value in the org file, the copy and the pins in
[`comment-policy.test.sh`](comment-policy.test.sh). CI reads the new value with its next run, a
clone with its next Lefthook fetch. Keep this folder while any repository's
`automation.json` (`conventions.standardsRepository`) or legacy
`docs/conventions/source-control.yaml` names `melodic-software/standards`.
