# .NET analysis

Strict first-party .NET analysis, delivered to `eng/dotnet-analysis/` plus
`nuget.config` at the repository root. Each repository keeps its own `global.json`: the
`dotnet-sdk` entry of its `dependabot.yml` updates the SDK version.

- `Directory.Packages.props` declares central `PackageVersion` entries for the three shared analyzer packages wired by `Directory.Build.targets`; consuming repositories import `eng/dotnet-analysis/Directory.Packages.props` from their root `Directory.Packages.props`.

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
  `SonarLint.xml`, `BannedSymbols.txt` and any repository-local `BannedSymbols.txt`,
  and avoids duplicates.
- `dotnet.globalconfig` (`global_level = 50`) owns analyzer and code-style
  severities and leaves whitespace to `dotnet format`. It turns off
  [`S1075`](https://github.com/SonarSource/sonar-dotnet/blob/master/analyzers/rspec/cs/S1075.html)
  (hard-coded URI): in the consuming repositories it reports public addresses that
  are part of the program, and a `/` that joins two parts of an address.
- `dotnet.tests.globalconfig` (`global_level = 150`) turns off `CA1515`,
  `CA1707` and `CA2007` for test projects, above `dotnet.globalconfig`.
- `BannedSymbols.txt` provides shared banned-API defaults.
- `SonarLint.xml` sets the parameters of the Sonar rules. The analyzer package reads them
  [from an additional file of this name](https://github.com/SonarSource/sonar-dotnet/blob/master/README.md#configuring-rules).
- `nuget.config` makes nuget.org the only package and audit source, whatever the
  machine configures. NuGet reads it only
  [in the solution folder or above it](https://learn.microsoft.com/nuget/consume-packages/configuring-nuget-behavior#config-file-locations-and-uses).

## Complexity and code-quality rules

- [`S3776`](https://github.com/SonarSource/sonar-dotnet/blob/master/analyzers/rspec/cs/S3776.html) fails the build for a method whose
  cognitive complexity is over 15, the default limit of the rule. To fix one, extract a
  well-named method, return early, or replace nested conditions with a pattern match. A
  higher limit, a suppression, or a split into parts that make sense only together is not
  a fix.
- [`S107`](https://github.com/SonarSource/sonar-dotnet/blob/master/analyzers/rspec/cs/S107.html) fails the build for a method,
  constructor, delegate, lambda, or local function with more than 5 parameters. The
  constructor of a record and the arguments passed on to a base constructor do not
  count. `SonarLint.xml` holds the limit. To fix one, group the parameters that travel together into a
  record, or split a method or class that does two things. A higher limit, a suppression,
  or a record that holds unrelated values is not a fix.
- `dotnet.globalconfig` also enforces `IDE0075` (simplify conditional expressions),
  `IDE0100` (redundant boolean equality), `S1125` (redundant boolean literals), and
  `S1940` (inverted boolean comparisons).
- `S109` (magic numbers), `S134` (nesting depth), `S1067` (boolean operators per
  expression), and `S1226` (parameter reassignment) stay off, as in the analyzer's
  [default profile](https://github.com/SonarSource/sonar-dotnet/blob/master/analyzers/rspec/cs/Sonar_way_profile.json).
  `S3776` counts nesting too.

## Banned APIs and opt-outs

`BannedSymbols.txt` bans ambient clocks (`DateTime.Today`, and `Now` and `UtcNow` of
`DateTime` and `DateTimeOffset`), blocking `Thread.Sleep` (use `Task.Delay`), insecure
`BinaryFormatter`, legacy `WebClient`, and `AutoMapper.IMapper`.
`BannedSymbols.production.txt` adds runtime assembly scanning (`Assembly.GetTypes`,
`Assembly.GetExportedTypes`) for projects that are no tests: a test may inspect the
types of the application.

`new HttpClient(...)` is allowed: Microsoft
[recommends](https://learn.microsoft.com/dotnet/fundamentals/networking/http/httpclient-guidelines#recommended-use)
one long-lived client with `PooledConnectionLifetime`, or short-lived clients from
`IHttpClientFactory`. A new client for each request is the fault to look for in review.

Read the time through a
[`TimeProvider`](https://learn.microsoft.com/dotnet/standard/datetime/timeprovider-overview)
that the caller passes in, so a test can set the clock. Where nothing passes one, use
`TimeProvider.System`, so no clock ban needs an opt-out.

To opt out of another ban for a narrow justified site, prefer a targeted
`#pragma warning disable RS0030` with a documented reason; set
`<EnableStandardsAnalyzers>false</EnableStandardsAnalyzers>` only for projects that
explicitly own their analyzer pipeline.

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

### As a package (draft)

Nothing is published, and the names are not final. `package/` packs the same files as an
[MSBuild project SDK](https://learn.microsoft.com/visualstudio/msbuild/how-to-use-project-sdk).
`global.json` names the version under `msbuild-sdks`, and the two root files import it:

```xml
<Import Project="Sdk.props" Sdk="MelodicSoftware.Platform.CodeAnalysis" />
<Import Project="Sdk.targets" Sdk="MelodicSoftware.Platform.CodeAnalysis" />
```

The versions of the analyzers stay in the root `Directory.Packages.props`: for an SDK,
Dependabot changes only `global.json`, so a version in the package would leave
`packages.lock.json` stale and stop a locked restore. `package.test.sh` proves how a
repository changes one rule, one banned API, one build property or one project.

`fixtures/` and `dotnet-analysis.test.sh` prove one diagnostic from the SDK and
from each analyzer package, the complexity and parameter limits, three rules that are off and
three that stay on in an xunit v3 test project, the NuGet sources, whitespace, and
System-first import ordering. Contract fixtures are not distributed.

Dependabot updates the fixture packages. Its image has no .NET 11 SDK, and it
[installs the SDK that a `global.json` names](https://github.com/dependabot/dependabot-core/blob/main/nuget/updater/common.ps1),
so `fixtures/global.json` names the first one that builds `net11.0`.
