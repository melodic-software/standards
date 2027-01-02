#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

good='components/dotnet-analysis/fixtures/good/good.csproj'
bad='components/dotnet-analysis/fixtures/bad/bad.csproj'
xunit_v3='components/dotnet-analysis/fixtures/xunit-v3/xunit-v3.csproj'
xunit_v3_bad='components/dotnet-analysis/fixtures/xunit-v3-bad/xunit-v3-bad.csproj'

command -v dotnet >/dev/null 2>&1 || skip_suite 'dotnet sdk not installed'
export DOTNET_CLI_USE_MSBUILD_SERVER=false UseSharedCompilation=false

out="$(dotnet build "$good" --configuration Release --nologo --no-incremental -p:RestoreLockedMode=true 2>&1)"
assert_exit 'dotnet build: good fixture builds clean' 0 "$?"
assert_not_contains 'dotnet build: a method of cognitive complexity 15 is allowed (S3776)' "$out" 'S3776'
assert_not_contains 'dotnet build: a method with 5 parameters is allowed (S107)' "$out" 'S107'
assert_not_contains 'dotnet build: an await needs no ConfigureAwait (CA2007)' "$out" 'CA2007'
assert_not_contains 'dotnet build: a clock read through TimeProvider is allowed (RS0030)' "$out" 'RS0030'

unreachable_audit="$(mktemp -d)" || exit 2
cat >"$unreachable_audit/nuget.config" <<'XML'
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />
  </packageSources>
  <auditSources>
    <clear />
    <add key="unreachable" value="https://127.0.0.1:9/v3/index.json" />
  </auditSources>
</configuration>
XML
out="$(dotnet restore "$good" --force --configfile "$unreachable_audit/nuget.config" 2>&1)"
assert_exit 'dotnet restore: an unreachable audit source fails no build' 0 "$?"
assert_contains 'dotnet restore: an unreachable audit source is a warning (NU1900)' "$out" 'warning NU1900'
assert_contains 'dotnet restore: an audit source without data is a warning (NU1905)' "$out" 'warning NU1905'
rm -rf "$unreachable_audit"

assert_contains 'dotnet.globalconfig enables IDE0100 as warning' \
  "$(cat components/dotnet-analysis/dotnet.globalconfig)" 'dotnet_diagnostic.IDE0100.severity = warning'

out="$(dotnet build "$bad" --configuration Release --nologo 2>&1)"
assert_nonzero 'dotnet build: bad fixture exits non-zero' "$?"
assert_contains 'dotnet build: bad fixture enforces code-style (IDE0161)' "$out" 'IDE0161'
assert_contains 'dotnet build: bad fixture enforces redundant boolean comparison removal (IDE0100)' "$out" 'error IDE0100'
assert_contains 'dotnet build: bad fixture enforces conditional simplification (IDE0075)' "$out" 'error IDE0075'
assert_contains 'dotnet build: bad fixture enforces code-quality (CA1051)' "$out" 'CA1051'
assert_contains 'dotnet build: bad fixture enforces Sonar rules (S1104)' "$out" 'S1104'
assert_contains 'dotnet build: a method with 6 parameters fails the build (S107)' "$out" \
  'error S107: Method has 6 parameters, which is greater than the 5 authorized.'
assert_contains 'dotnet build: bad fixture enforces redundant boolean literal removal (S1125)' "$out" 'error S1125'
assert_contains 'dotnet build: bad fixture enforces inverted boolean comparison ban (S1940)' "$out" 'error S1940'
for clock in DateTime.Now DateTime.Today DateTime.UtcNow DateTimeOffset.Now DateTimeOffset.UtcNow; do
  assert_contains "dotnet build: bad fixture may not read $clock (RS0030)" "$out" \
    "error RS0030: The symbol '$clock' is banned in this project: Take a TimeProvider and call"
done
assert_contains 'dotnet build: bad fixture bans Assembly.GetTypes reflection scanning (RS0030)' "$out" 'Assembly.GetTypes()'
assert_contains 'dotnet build: bad fixture enforces threading rules (VSTHRD100)' "$out" 'error VSTHRD100'
assert_contains 'dotnet build: a method of cognitive complexity 16 fails the build (S3776)' "$out" \
  'error S3776: Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed.'
for rule in S109 S134 S1067 S1226; do
  assert_not_contains "dotnet build: bad fixture gets no report of $rule" "$out" "$rule"
done
assert_not_contains 'dotnet build: bad fixture allows a constant URI (S1075)' "$out" 'S1075'

out="$(dotnet build "$xunit_v3" --configuration Release --nologo -p:RestoreLockedMode=true 2>&1)"
assert_exit 'dotnet build: an xunit v3 project gets the test relaxations' 0 "$?"
assert_not_contains 'dotnet build: an xunit v3 project may use underscores in test names (CA1707)' "$out" 'CA1707'

out="$(dotnet build "$xunit_v3_bad" --configuration Release --nologo -p:RestoreLockedMode=true 2>&1)"
for rule in CA1822 S2699 VSTHRD200; do
  assert_contains "dotnet build: a test project gets no relaxation of $rule" "$out" "error $rule"
done

compiler_configs() {
  dotnet msbuild "$good" -nologo -getItem:EditorConfigFiles "$@" 2>&1
}
assert_contains 'the compiler gets the test relaxations when IsTestProject is true' \
  "$(compiler_configs -p:IsTestProject=true)" 'dotnet.tests.globalconfig'
assert_not_contains 'the compiler gets no test relaxations in another project' \
  "$(compiler_configs)" 'dotnet.tests.globalconfig'

compiled_path_map() {
  dotnet msbuild "$1" -nologo -t:_SetPathMapFromSourceRoots -getProperty:PathMap 2>&1
}
assert_eq 'CI keeps local source paths in an xunit v3 project, which is a test project' '' \
  "$(CI=true compiled_path_map "$xunit_v3")"
assert_contains 'CI maps the repository path to /_/ in another project' \
  "$(CI=true compiled_path_map "$good")" "$root/=/_/"
assert_eq 'a local build keeps local source paths' '' "$(CI='' compiled_path_map "$good")"

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

socket_refusal="$(python3 -c '
import socket, sys
try:
    server = socket.socket(socket.AF_UNIX)
    server.bind(sys.argv[1])
    server.listen()
except PermissionError as error:
    print(error)
' "$work/probe.socket" 2>/dev/null)"
needs_socket="dotnet format opens a Unix domain socket to load a project, and this machine refuses one ($socket_refusal)"

if [[ -z "$socket_refusal" ]]; then
  dotnet format whitespace "$good" --verify-no-changes >/dev/null 2>&1
  assert_exit 'dotnet format: good fixture is already formatted' 0 "$?"

  assert_command_fails 'dotnet format: bad fixture needs formatting' \
    dotnet format whitespace "$bad" --verify-no-changes

  dotnet format style "$good" --diagnostics IDE0055 --verify-no-changes >/dev/null 2>&1
  assert_exit 'dotnet format style: good fixture imports are organized' 0 "$?"
else
  cat >"$work/whitespace.globalconfig" <<'INI'
is_global = true
global_level = 200
dotnet_diagnostic.IDE0055.severity = warning
INI
  cat >"$work/whitespace.targets" <<XML
<Project>
  <ItemGroup>
    <EditorConfigFiles Include="$work/whitespace.globalconfig" />
  </ItemGroup>
</Project>
XML
  build_with_whitespace_rule() {
    dotnet build "$1" --configuration Release --nologo --no-incremental \
      -p:CustomAfterMicrosoftCommonTargets="$work/whitespace.targets" 2>&1
  }
  build_with_whitespace_rule "$good" >/dev/null
  assert_exit 'dotnet build: good fixture is already formatted (IDE0055)' 0 "$?"
  assert_contains 'dotnet build: bad fixture needs formatting (IDE0055)' \
    "$(build_with_whitespace_rule "$bad")" 'error IDE0055'

  skip_case "dotnet format style: good fixture imports are organized: $needs_socket"
fi

mkdir -p "$work/machine/repository"
cat >"$work/machine/nuget.config" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="other" value="https://packages.example.com/v3/index.json" />
  </packageSources>
  <auditSources>
    <add key="other" value="https://packages.example.com/v3/index.json" />
  </auditSources>
  <packageSourceMapping>
    <packageSource key="other">
      <package pattern="*" />
    </packageSource>
  </packageSourceMapping>
  <disabledPackageSources>
    <add key="nuget.org" value="true" />
  </disabledPackageSources>
</configuration>
XML
cp components/dotnet-analysis/nuget.config "$work/machine/repository/"
assert_eq 'nuget.config at the repository root leaves nuget.org as the only source' \
  'E https://api.nuget.org/v3/index.json' \
  "$(cd "$work/machine/repository" && dotnet nuget list source --format short)"
assert_contains 'the machine configuration of this test has its own source mapping' \
  "$(cd "$work/machine" && dotnet nuget config get all 2>&1)" 'packageSource key="other"'
assert_not_contains 'nuget.config at the repository root drops the audit sources and source mapping of the machine' \
  "$(cd "$work/machine/repository" && dotnet nuget config get all 2>&1)" '"other"'

cat >"$work/scratch.csproj" <<XML
<Project Sdk="Microsoft.NET.Sdk">
  <Import Project="$root/components/dotnet-analysis/Directory.Build.props" />
  <PropertyGroup>
    <TargetFramework>net11.0</TargetFramework>
    <TreatWarningsAsErrors>false</TreatWarningsAsErrors>
  </PropertyGroup>
</Project>
XML
cat >"$work/Unsorted.cs" <<'CS'
using Microsoft.Win32.SafeHandles;
using System;

namespace Scratch;

public static class S
{
    public static string Go(SafeFileHandle? h) => h?.ToString() ?? string.Empty;
    public static int N() => Environment.ProcessId;
}
CS
cd "$work" || exit 1
if [[ -z "$socket_refusal" ]]; then
  assert_command_fails 'dotnet format style: System-first using order is enforced' \
    dotnet format style --diagnostics IDE0055 --verify-no-changes
else
  skip_case "dotnet format style: System-first using order is enforced: $needs_socket"
fi

cpm="$work/cpm"
mkdir -p "$cpm"
cat >"$cpm/Directory.Build.props" <<XML
<Project>
  <Import Project="$root/components/dotnet-analysis/Directory.Build.props" />
</Project>
XML
cat >"$cpm/Directory.Build.targets" <<XML
<Project>
  <Import Project="$root/components/dotnet-analysis/Directory.Build.targets" />
</Project>
XML
cat >"$cpm/Directory.Packages.props" <<'XML'
<Project>
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
  </PropertyGroup>
</Project>
XML
cat >"$cpm/cpm.csproj" <<'XML'
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net11.0</TargetFramework>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="SonarAnalyzer.CSharp" />
  </ItemGroup>
</Project>
XML
items="$(dotnet msbuild "$cpm/cpm.csproj" -nologo -getItem:PackageReference,AdditionalFiles 2>&1)"
assert_exit 'cpm msbuild evaluates PackageReference cleanly' 0 "$?"
assert_contains 'cpm targets include SonarAnalyzer.CSharp' "$items" 'SonarAnalyzer.CSharp'
assert_contains 'cpm targets include BannedApiAnalyzers' "$items" 'Microsoft.CodeAnalysis.BannedApiAnalyzers'
assert_contains 'cpm targets include Threading.Analyzers' "$items" 'Microsoft.VisualStudio.Threading.Analyzers'
assert_eq 'cpm targets do not duplicate existing SonarAnalyzer.CSharp' '1' \
  "$(printf '%s\n' "$items" | grep -c '"Identity": "SonarAnalyzer.CSharp"' || true)"
assert_eq 'cpm targets keep all three analyzers private' '3' \
  "$(printf '%s\n' "$items" | grep -c '"PrivateAssets": "all"' || true)"
assert_eq 'cpm targets set the same IncludeAssets on all three analyzers' '3' \
  "$(printf '%s\n' "$items" | grep -c '"IncludeAssets": "runtime; build; native; contentfiles; analyzers; buildtransitive"' || true)"
assert_contains 'cpm targets include shared BannedSymbols.txt' "$items" 'BannedSymbols.txt'
assert_contains 'a production project gets the production bans' "$items" 'BannedSymbols.production.txt'
assert_not_contains 'a test project does not get the production bans' \
  "$(dotnet msbuild "$cpm/cpm.csproj" -nologo -getItem:AdditionalFiles -p:IsTestProject=true 2>&1)" 'BannedSymbols.production.txt'

[[ $FAILED -eq 0 ]] || exit 1
