# Lefthook .NET

Opt-in staged C# whitespace verification. The fragment sets
`glob_matcher: doublestar` itself, so its `**/*.cs` glob also matches files at
the repository root. The consumer's root `lefthook.yml` extends it and sets
`min_version: "2.0.5"` and `assert_lefthook_installed: true` (see
[lefthook-base](../lefthook-base/README.md#remote-form)), then adds one
consumer-owned data file at `.lefthook/dotnet-format.json`:

```json
{
  "schemaVersion": 1,
  "workspace": "src/My Workspace.csproj"
}
```

The component owns one complete Lefthook [named job][1], including `run`,
`glob`, and `fail_text`; the consumer does not repeat or partially override
that job. The managed command never interpolates the workspace. The Node
wrapper reads the JSON file directly, validates exactly `schemaVersion` and
`workspace`, and rejects missing keys, unknown keys, malformed JSON, and schema
versions other than `1`.

The value is a repository-relative `.sln`, `.slnx`, or `.csproj` path. It is
required even when the repository currently has only one workspace, preventing
a later project or solution from silently changing hook behavior. It uses
forward slashes and portable path characters with no leading, trailing, or
control whitespace. Internal spaces and shell metacharacters remain ordinary
path data when those characters are otherwise portable, because the workspace
never enters a shell command.

The managed `dotnet-format-staged.mjs` wrapper validates both the configuration
and workspace stay inside the repository, rejects absolute, drive-qualified,
drive-relative, UNC, and cross-volume Windows paths, ignores deleted staged
files, normalizes existing C# paths relative to the repository root, and spawns
`dotnet` without a shell so workspace and staged-path spaces or shell
metacharacters remain argument data. It runs the equivalent of `dotnet format
whitespace --folder <workspace directory> --verify-no-changes --include
<files>`, passing only staged files under the workspace's directory, relative
to it.

Folder mode reads `.editorconfig` without restoring or loading the MSBuild
workspace, which keeps the job under the 3 s limit on local hook jobs. On
`claude-code-account-rotation` (350 C# files), workspace mode took 3.2 to 4.9 s
for one staged file and 3.8 to 10.0 s for all 350, and one commit recorded
14.47 s; folder mode took 1.5 to 2.4 s for one file and 2.0 to 2.5 s for all
350. Folder mode does not see project properties such as `DefineConstants` or
`Compile Remove`, so keep `dotnet format whitespace <workspace>
--verify-no-changes` in CI as the authoritative check.

The containment checks use Node's platform-specific and `path.win32` semantics,
including the documented per-drive behavior and UNC handling in the
[`node:path` reference][2].

Analyzer builds remain in CI because they are too broad and expensive for a
per-file pre-commit lane. The wrapper's Node runtime comes from the required
`node-runtime` component.

[1]: https://github.com/evilmartians/lefthook/blob/v2.1.9/docs/configuration/jobs.md
[2]: https://nodejs.org/api/path.html
