#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

good='components/dotnet-analysis/fixtures/good/good.csproj'
bad='components/dotnet-analysis/fixtures/bad/bad.csproj'

command -v dotnet >/dev/null 2>&1 || skip_suite 'dotnet sdk not installed'

dotnet build "$good" --configuration Release --nologo >/dev/null 2>&1
assert_exit 'dotnet build: good fixture builds clean' 0 "$?"

out="$(dotnet build "$bad" --configuration Release --nologo 2>&1)"
assert_nonzero 'dotnet build: bad fixture exits non-zero' "$?"
assert_contains 'dotnet build: bad fixture enforces code-style (IDE0161)' "$out" 'IDE0161'
assert_contains 'dotnet build: bad fixture enforces code-quality (CA1051)' "$out" 'CA1051'
assert_contains 'dotnet build: bad fixture enforces Sonar rules (S1104)' "$out" 'S1104'
assert_not_contains 'dotnet build: bad fixture allows a constant URI (S1075)' "$out" 'S1075'

dotnet format whitespace "$good" --verify-no-changes >/dev/null 2>&1
assert_exit 'dotnet format: good fixture is already formatted' 0 "$?"

assert_command_fails 'dotnet format: bad fixture needs formatting' \
  dotnet format whitespace "$bad" --verify-no-changes

dotnet format style "$good" --diagnostics IDE0055 --verify-no-changes >/dev/null 2>&1
assert_exit 'dotnet format style: good fixture imports are organized' 0 "$?"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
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
assert_command_fails 'dotnet format style: System-first using order is enforced' \
  dotnet format style --diagnostics IDE0055 --verify-no-changes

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
pkgs="$(dotnet msbuild "$cpm/cpm.csproj" -nologo -getItem:PackageReference 2>&1)"
assert_exit 'cpm msbuild evaluates PackageReference cleanly' 0 "$?"
assert_contains 'cpm targets include SonarAnalyzer.CSharp' "$pkgs" 'SonarAnalyzer.CSharp'
assert_contains 'cpm targets include BannedApiAnalyzers' "$pkgs" 'Microsoft.CodeAnalysis.BannedApiAnalyzers'
assert_contains 'cpm targets include Threading.Analyzers' "$pkgs" 'Microsoft.VisualStudio.Threading.Analyzers'
assert_eq 'cpm targets do not duplicate existing SonarAnalyzer.CSharp' '1' \
  "$(printf '%s\n' "$pkgs" | grep -c '"Identity": "SonarAnalyzer.CSharp"' || true)"
assert_eq 'cpm targets keep all three analyzers private' '3' \
  "$(printf '%s\n' "$pkgs" | grep -c '"PrivateAssets": "all"' || true)"
assert_eq 'cpm targets set the same IncludeAssets on all three analyzers' '3' \
  "$(printf '%s\n' "$pkgs" | grep -c '"IncludeAssets": "runtime; build; native; contentfiles; analyzers; buildtransitive"' || true)"
add_files="$(dotnet msbuild "$cpm/cpm.csproj" -nologo -getItem:AdditionalFiles 2>&1)"
assert_contains 'cpm targets include shared BannedSymbols.txt' "$add_files" 'BannedSymbols.txt'

[[ $FAILED -eq 0 ]] || exit 1
