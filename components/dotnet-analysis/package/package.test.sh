#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
command -v dotnet >/dev/null 2>&1 || skip_suite 'dotnet sdk not installed'

component="$root/components/dotnet-analysis"
id=MelodicSoftware.Platform.CodeAnalysis
work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export UseSharedCompilation=false MSBUILDDISABLENODEREUSE=1 DOTNET_NOLOGO=1

pack() {
  dotnet pack "$component/package/Platform.CodeAnalysis.csproj" -v q -p:Version="$1" -p:BaseIntermediateOutputPath="$work/obj/" -o "$work/feed" 2>&1
}
out="$(pack 1.0.0)"
assert_exit 'the package packs' 0 "$?"
assert_not_contains 'the package packs without a warning' "$out" 'warning'
entries="$(unzip -Z1 "$work/feed/$id.1.0.0.nupkg")"
for file in Sdk/Sdk.props Sdk/Sdk.targets rules/dotnet.globalconfig rules/dotnet.tests.globalconfig rules/BannedSymbols.txt rules/BannedSymbols.production.txt rules/SonarLint.xml README.md; do
  assert_contains "the package holds $file" "$entries" "$file"
done
assert_not_contains 'the package holds no assembly' "$entries" '.dll'
nuspec="$(unzip -p "$work/feed/$id.1.0.0.nupkg" "$id.nuspec")"
for part in '<license type="expression">MIT</license>' '<readme>README.md</readme>' '<packageType name="MSBuildSdk" />' 'url="https://github.com/melodic-software/standards'; do
  assert_contains "the metadata holds $part" "$nuspec" "$part"
done

consumer="$work/consumer"
mkdir -p "$consumer"/{app,tests,legacy}
cp "$component/fixtures/bad/"*.cs "$consumer/app/"
cp "$component/fixtures/bad/"*.cs "$consumer/legacy/"
cp "$component/fixtures/xunit-v3/"*.cs "$consumer/tests/"
cat >"$consumer/nuget.config" <<XML
<configuration>
  <config><add key="globalPackagesFolder" value="$work/packages" /></config>
  <packageSources><clear /><add key="nuget.org" value="https://api.nuget.org/v3/index.json" /><add key="local" value="$work/feed" /></packageSources>
  <packageSourceMapping><clear />
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
    <packageSource key="local"><package pattern="$id" /></packageSource>
  </packageSourceMapping>
</configuration>
XML
use_version() {
  printf '{ "sdk": { "version": "11.0.100", "rollForward": "latestFeature" }, "msbuild-sdks": { "%s": "%s" } }\n' "$id" "$1" >"$consumer/global.json"
}
use_version 1.0.0
props() {
  printf '<Project><Import Project="Sdk.props" Sdk="%s" /><PropertyGroup><TargetFramework>net11.0</TargetFramework>%s</PropertyGroup></Project>\n' "$id" "$1" >"$consumer/Directory.Build.props"
}
props ''
printf '<Project><Import Project="Sdk.targets" Sdk="%s" /></Project>\n' "$id" >"$consumer/Directory.Build.targets"
sed 's#^</Project>#<PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup><ItemGroup><PackageVersion Include="xunit.v3.mtp-v2" Version="4.0.4" /></ItemGroup></Project>#' \
  "$component/Directory.Packages.props" >"$consumer/Directory.Packages.props"
printf '<Project Sdk="Microsoft.NET.Sdk" />\n' >"$consumer/app/app.csproj"
printf '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><EnableStandardsAnalyzers>false</EnableStandardsAnalyzers></PropertyGroup></Project>\n' >"$consumer/legacy/legacy.csproj"
printf '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup><ItemGroup><PackageReference Include="xunit.v3.mtp-v2" /><Using Include="Xunit" /></ItemGroup></Project>\n' >"$consumer/tests/tests.csproj"

run() { out="$(cd "$consumer" && dotnet "$@" 2>&1)"; }
build() { run build "$1" -v q --no-incremental -m:1; }

build app
assert_nonzero 'a project with mistakes does not build' "$?"
for rule in CA1051 S1104 S107 S3776 RS0030 VSTHRD100; do
  assert_contains "a project gets $rule" "$out" "error $rule"
done
assert_file_exists 'the first restore writes a lock file' "$consumer/app/packages.lock.json"
build tests
assert_exit 'a test project gets the test relaxations' 0 "$?"
build legacy
for rule in S1104 RS0030 VSTHRD100; do
  assert_not_contains "a project that opts out gets no $rule" "$out" "error $rule"
done

printf 'is_global = true\ndotnet_diagnostic.S107.severity = none\n' >"$consumer/.globalconfig"
build app
assert_not_contains 'a repository turns one rule off' "$out" 'error S107'
assert_contains 'the other rules stay on' "$out" 'error S3776'
rm "$consumer/.globalconfig"

printf 'M:System.Reflection.Assembly.GetExecutingAssembly;Use typeof\n' >"$consumer/BannedSymbols.txt"
printf 'namespace App;\n\ninternal static class More\n{\n    public static object Here() => System.Reflection.Assembly.GetExecutingAssembly();\n}\n' >"$consumer/app/More.cs"
build app
assert_contains 'a repository bans one more API' "$out" "'Assembly.GetExecutingAssembly()' is banned"
assert_contains 'the shared bans stay' "$out" "'DateTime.Now' is banned"
rm "$consumer/BannedSymbols.txt" "$consumer/app/More.cs"

props '<Nullable>disable</Nullable>'
run msbuild app -getProperty:Nullable
assert_eq 'a repository changes one build property' disable "$out"
props ''

pack 1.1.0 >/dev/null
use_version 1.1.0
run restore app --locked-mode
assert_exit 'a new version of the rules needs no new lock file' 0 "$?"

[[ $FAILED -eq 0 ]] || exit 1
