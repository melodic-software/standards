# Path detection

Shared regex bodies for detecting machine-specific absolute paths in tracked
files and generated content: Windows, macOS, and Linux user-home directories
and repo-checkout roots. A Windows home also counts as WSL mounts it, such as
`/mnt/c/Users/alice`. Each body matches a root and at least one child
segment: `C:\Users\Alice\project`, and equally the bare value form
`root = C:/Dev/GitHub` or `/home/alice` at end of line. The right boundary is
the segment class itself (it excludes whitespace and the double quote), not a
trailing separator. A root with no child segment (`C:\Users`, a lone
`D:/repos/`) never matches. Portable placeholders such as `C:\Users\<user>\`
and `<repo-root>/` stay clean by construction (the negative character classes
exclude `<`, `$`, `{`, and bare `~`); every body excludes `%` except immediately
before a digit, so percent-env interpolations stay clean in both the leading
(`C:\Users\%USERNAME%\`) and embedded (`C:\Users\build-%USERNAME%\`) forms,
because a Windows environment variable cannot start with a digit, while a literal `%`
in a real directory name (`build%2026`) stays inside the match. Excluding `%`
throughout truncated such a path's matched span at the `%`, handing drivers a
path that does not exist.

`machine-path-patterns.sh` is a define-only Bash library: the five `HPP_*`
pattern bodies and nothing else. Scan drivers own everything around them:
boundary prefixes, exclusion stages, exemptions, and exit-code mapping. The
known drivers are the `machine-specific-paths` composite action in
`ci-workflows` and the `guardrails` plugin's session-time hook lib in
`claude-code-plugins` (examples, not a fixed list: the manifest's target
assignments are the authoritative consumer record).

Before this component existed, each of those drivers carried its own
hand-synced copy of the bodies; the 8.3 short-name widening (`ALICE~1`) had to
be propagated by hand to every copy. The bodies now land here once and reach
the drivers through the sync, except in `claude-code-plugins`, which
[fetches them](../shared-files/README.md).
One in-repo driver holds a copy:
`cloud-environment/pages-publish` is installed as a single file, so it carries
the five definitions verbatim, and its test fails when they differ from this
file. The user and checkout rules in
[`gitleaks-content.toml`](../lefthook/guardrails/gitleaks-content.toml) repeat
the bodies in the syntax of Gitleaks. A body change here updates both copies in
the same change.

`machine-path-patterns.test.sh` pins the contract: each body matches the path
shapes it exists to catch (plain, forward-slash, JSON-escaped, 8.3 short-name,
and the bare value form at a natural boundary), and stays clean on the
placeholder forms, on roots with no child segment, and on prose. The old
trailing-separator right boundary is pinned OUT, since it both missed bare
config values and let the then space-permitting class match prose greedily.
