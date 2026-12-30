# CSharpier

Fast, opinionated C# formatting for local pre-commit hooks, paired with
[`components/dotnet-analysis/`](../dotnet-analysis/README.md) in CI.

## Hybrid local / CI split

- **Local (`pre-commit`, within the [hook budget](../check-defaults/README.md#git-hook-budget)):** CSharpier formats staged `.cs` files
  without invoking MSBuild or loading Roslyn solutions (`~150–300 ms`).
- **CI:** `dotnet build` and `dotnet format` enforce Roslyn analyzers,
  `SonarAnalyzer.CSharp`, `BannedApiAnalyzers`, code-style rules (`IDE*`), and
  import ordering (`IDE0055`).

Because CSharpier is a third-party formatter outside the .NET SDK, its
maintenance and OpenSSF Scorecard health are monitored by the quarterly
ecosystem radar.

## Files

- [`.csharpierrc.json`](.csharpierrc.json): canonical formatting options
  (`printWidth: 100`, 4-space indentation, LF line endings), aligned with
  [`.editorconfig`](../../.editorconfig).
- [`dotnet-tools.json`](dotnet-tools.json): template for a consuming
  repository's `.config/dotnet-tools.json` pinning the local tool manifest.

## Adoption

1. Copy `.csharpierrc.json` to the repository root. It is not synced.
2. Add the pinned `csharpier` entry from `dotnet-tools.json` to
   `.config/dotnet-tools.json` and run `dotnet tool restore`.
3. Wire a staged pre-commit job in `.lefthook/repository.yml`:

```yaml
pre-commit:
  jobs:
    - name: format-csharp
      tags: [format, csharp, csharpier]
      glob:
        - "*.cs"
        - "**/*.cs"
      run: dotnet csharpier format {staged_files}
      stage_fixed: true
```

In CI, run `dotnet csharpier check .` (or rely on `dotnet format whitespace`
where CSharpier is not yet adopted).

## Verification

`csharpier.test.sh` validates `.csharpierrc.json` and `dotnet-tools.json`
structure and pins unconditionally, and exercises `csharpier check` against
`fixtures/good/Clean.cs` and `fixtures/bad/Messy.cs.txt` when `csharpier` is
installed.
