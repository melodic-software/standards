# Upstream contributions

How a bug report, feature request, or pull request is filed against a project this organization
does not own. Some projects ban AI-generated contributions outright and ban the contributor who
breaks the rule; filing agent-written text there costs the human their standing in that project.

## Check the policy before filing

Before filing anything upstream, read the target project's contribution policy: `CONTRIBUTING.md`
and `CODE_OF_CONDUCT.md` in every
[folder that GitHub reads them from](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/setting-guidelines-for-repository-contributors),
and the issue and pull-request templates, which can carry the rule in a comment.
A root-only check misses policies kept under `.github/`.

## When the project bans AI-generated contributions

- **A human writes and files it personally.** The report, issue, comment, or pull request is
  authored and submitted by the human, in their own words. An agent does not file it and does not
  draft the text that gets submitted, including a draft the human then edits.
- **An agent may gather facts into a private note.** Versions, reproduction steps, and code
  locations an agent verified can go into a note kept for the human. The note is not submitted,
  quoted, or pasted upstream. The human re-verifies each fact before relying on it; this is the
  organization's line, not permission granted by the project, and a project whose policy reaches
  AI-assisted research as well is honored as written.
- **When the policy is ambiguous**, treat it as a ban.

## Examples

Two projects with such a ban:

- chezmoi keeps its rule in [`CONTRIBUTING.md`](https://github.com/twpayne/chezmoi/blob/HEAD/.github/CONTRIBUTING.md),
  [`CODE_OF_CONDUCT.md`](https://github.com/twpayne/chezmoi/blob/HEAD/.github/CODE_OF_CONDUCT.md) and the
  [bug report template](https://github.com/twpayne/chezmoi/blob/HEAD/.github/ISSUE_TEMPLATE/03_bug_report.md), all under
  `.github/`.
- Gentoo keeps its rule on its wiki, outside the repository:
  [AI policy](https://wiki.gentoo.org/wiki/Project:Council/AI_policy).

## Named readers

- `melodic-software/standards` [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index) and [`standards/process/agent-prompt-overrides.md`](https://github.com/melodic-software/standards/blob/main/standards/process/agent-prompt-overrides.md): route agent sessions to this policy before filing upstream.
- Maintainers and agents preparing a bug report, feature request, comment, or pull request against any repository outside `melodic-software` and `kyle-sexton`.
