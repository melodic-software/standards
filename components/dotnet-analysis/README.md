# .NET analysis

Strict first-party .NET analysis, delivered to `eng/dotnet-analysis/` and one
`nuget.config` at the repository root:

- `Directory.Build.props` enables nullable analysis, the SDK analyzers with
  `AnalysisMode=All`, build-time code style, warnings-as-errors,
  `NuGetAuditMode=all`, and NuGet lock files. Advisories of low or moderate
  severity (`NU1901`, `NU1902`) and vulnerability data that cannot be read
  (`NU1900`, `NU1905`) stay warnings. `AnalysisMode=All` does not enable
  the code-metrics rules (`CA1502`, `CA1505`, `CA1506`), so no build enforces
  them.
- `Directory.Build.targets` counts a project as a test project when
  `IsTestProject` or `IsTestingPlatformApplication` is `true`; xunit v3 sets only
  the second. It gives the compiler `dotnet.tests.globalconfig` in test projects.
  In CI and inside a Git checkout, it maps the repository path to `/_/` in all
  others, so their binaries do not hold the path of the build machine.
  When `ManagePackageVersionsCentrally=true`, it adds the analyzer packages
  (`SonarAnalyzer.CSharp`, `Microsoft.CodeAnalysis.BannedApiAnalyzers`,
  `Microsoft.VisualStudio.Threading.Analyzers`) without a version, plus
  `BannedSymbols.txt` and any repository-local `BannedSymbols.txt`, and avoids
  duplicates.
- `dotnet.globalconfig` (`global_level = 50`) owns analyzer and code-style
  severities and leaves whitespace to `dotnet format`. It turns off `S1075`
  (hard-coded URI): every use found in the consuming repositories was a public
  address that is part of the program's identity, not a machine path or a setting.
- `dotnet.tests.globalconfig` (`global_level = 150`) relaxes rules for test
  projects above `dotnet.globalconfig`.
- `BannedSymbols.txt` provides shared banned-API defaults.
- `nuget.config` makes nuget.org the only package and audit source, whatever the
  machine configures. NuGet reads it only
  [in the project folder or above it](https://learn.microsoft.com/nuget/consume-packages/configuring-nuget-behavior#config-file-locations-and-uses).

## Complexity and code-quality rules

- [`S3776`](https://github.com/SonarSource/sonar-dotnet/blob/master/analyzers/rspec/cs/S3776.html) reports a method whose
  cognitive complexity is over 15, the default limit of the rule. It is a warning
  that does not fail the build, because consuming repositories still have methods
  over the limit. To fix one, extract a well-named method, return early, or replace
  nested conditions with a pattern match. A higher limit, a suppression, or a split
  into parts that make sense only together is not a fix.
- `dotnet.globalconfig` also enforces `IDE0075` (simplify conditional expressions),
  `IDE0100` (redundant boolean equality), `S1067` (max 3 boolean operators per
  expression), `S107` (excessive parameter lists), `S109` (magic numbers, disabled
  in `dotnet.tests.globalconfig` for test projects), `S134` (max 3 nested control
  flow statements), `S1125` (redundant boolean literals), `S1226` (parameter
  reassignment), and `S1940` (inverted boolean comparisons).

## Banned APIs and opt-outs

`BannedSymbols.txt` bans ambient clocks (`DateTime.Today`, and `Now` and `UtcNow` of `DateTime`
and `DateTimeOffset` — use `TimeProvider`), blocking `Thread.Sleep` (use `Task.Delay`), insecure
`BinaryFormatter`, legacy `WebClient`, direct `new HttpClient(...)` construction
(use `IHttpClientFactory`), and runtime reflection scanning (`Assembly.GetTypes`,
`Assembly.GetExportedTypes`, `AutoMapper.IMapper`).

To opt out for a narrow justified site (such as a composition-root test or
standalone CLI without DI), prefer a targeted `#pragma warning disable RS0030`
with a documented reason; set `<EnableStandardsAnalyzers>false</EnableStandardsAnalyzers>`
only for projects that explicitly own their analyzer pipeline.

## Vertical-slice architecture tests and test naming

For cross-slice dependency boundaries, prefer
[`ArchUnitNET`](https://github.com/TNG/ArchUnitNET) (`0.13.5`+) in architecture
test projects over the unmaintained `NetArchTest.Rules` package:

```csharp
IObjectProvider<IType> domainLayer = ArchRuleDefinition.Types()
    .That().ResideInNamespace("MyApp.Domain.*", useRegularExpressions: true)
    .As("Domain layer");

IObjectProvider<IType> infrastructureLayer = ArchRuleDefinition.Types()
    .That().ResideInNamespace("MyApp.Infrastructure.*", useRegularExpressions: true)
    .As("Infrastructure layer");

ArchRuleDefinition.Types().That().Are(domainLayer)
    .Should().NotDependOnAny(infrastructureLayer)
    .Check(Architecture);
```

Name unit tests with `SubjectUnderTest_DoesX_WhenY` as the primary convention
(`Given_When_Then` is permitted for BDD/integration specs; stay consistent per
suite and test one invariant without `And`/`Or`). `dotnet.tests.globalconfig`
disables `CA1707` so underscore-delimited test names build clean.

## Adoption

Consumers import `eng/dotnet-analysis/Directory.Build.props` from their root
`Directory.Build.props`, import `eng/dotnet-analysis/Directory.Build.targets`
from their root `Directory.Build.targets`, and pin analyzer `<PackageVersion>`
entries in their root `Directory.Packages.props`. `TargetFramework` and
`LangVersion` stay project/runtime decisions.

The `dotnet-build` and `dotnet-format` actions in `ci-workflows` own execution.
Managed consumers do not edit the payload; a repository with an established
`Directory.Build.props` either imports the component intact or
[opts out](../../distribution/ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)
and owns its complete .NET analysis policy locally.

`fixtures/` and `dotnet-analysis.test.sh` prove one diagnostic from the SDK and
from each analyzer package, the complexity limit, the xunit v3 test relaxations,
the NuGet sources, whitespace, and System-first import ordering. Contract
fixtures are not distributed.
