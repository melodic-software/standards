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

## File

[`dotnet-tools.json`](dotnet-tools.json) is a template for a consuming
repository's `.config/dotnet-tools.json` pinning the local tool manifest.

There is no shared CSharpier configuration. CSharpier takes the indentation and the
line endings from [`.editorconfig`](../../.editorconfig), and its
[default print width](https://csharpier.com/docs/Configuration#print-width) is 100.

## Adoption

1. Add the pinned `csharpier` entry from `dotnet-tools.json` to
   `.config/dotnet-tools.json` and run `dotnet tool restore`.
2. Wire a staged pre-commit job in `.lefthook/repository.yml`:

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
