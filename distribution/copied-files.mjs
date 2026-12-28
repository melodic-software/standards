const WORKFLOW_CALLER = /^\.github\/workflows\/[a-z0-9-]+\.yml$/u;

const READ_ONLY_INSIDE_A_REPOSITORY = [
  ".editorconfig",
  ".gitattributes",
  ".github/dependabot.yml",
  ".node-version",
  ".npmrc",
  "global.json",
  "lefthook.yml",
  "nuget.config",
];

const UNTIL_A_REFERENCE_IS_PROVEN = [
  ".github/ISSUE_TEMPLATE/agent-ready.yml",
  ".github/ISSUE_TEMPLATE/bug-report.yml",
  ".github/ISSUE_TEMPLATE/feature-request.yml",
  ".github/ISSUE_TEMPLATE/task.yml",
  ".github/actions/check-comment-markers/comment-hygiene-patterns.sh",
  ".github/actions/check-machine-paths/machine-path-patterns.sh",
  ".github/actions/resolve-run-checks-options/check-defaults.json",
  ".github/actions/run-automation-core/levels.json",
  ".github/governance-verify/switches.json",
  ".github/governance-verify/trusted-actors.json",
  ".github/scripts/lib/fixtures/standards/components/trusted-actors/trusted-actors.json",
  ".github/scripts/standards-engines/github-actions-conventions/workflow-yaml.mjs",
  ".github/standards/biome/biome-complexity.json",
  ".github/standards/biome/biome.json",
  ".github/standards/tsconfig/tsconfig.json",
  ".golangci.yml",
  ".ruff-standards.toml",
  "PSScriptAnalyzerSettings.psd1",
  "data/WinGetExitCodes.json",
  "dot_markdownlint-cli2.jsonc",
  "eng/dotnet-analysis/BannedSymbols.production.txt",
  "eng/dotnet-analysis/BannedSymbols.txt",
  "eng/dotnet-analysis/Directory.Build.props",
  "eng/dotnet-analysis/Directory.Build.targets",
  "eng/dotnet-analysis/Directory.Packages.props",
  "eng/dotnet-analysis/dotnet.globalconfig",
  "eng/dotnet-analysis/dotnet.tests.globalconfig",
  "ruff.toml",
  "schemas/v1/ratchet-overrides.schema.json",
  "src/ClaudeCodeAccountRotation.Core/Configuration/switches.json",
  "tools/user-packages/WinGetExitCodes.json",
];

const LEAVING_WITH_THEIR_READER = [
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/scripts/standards-engines/vendor-module-purity/vendor-module-purity.mjs",
  "dot_local/bin/executable_pages-publish",
  "src/lanes-token-broker/test/vendor-module-purity.mjs",
];

const DECISION =
  "docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md";

export function copiedFilesProblems({ targets }) {
  const named = new Set([
    ...READ_ONLY_INSIDE_A_REPOSITORY,
    ...UNTIL_A_REFERENCE_IS_PROVEN,
    ...LEAVING_WITH_THEIR_READER,
  ]);
  const problems = [];
  for (const [repository, files] of Object.entries(targets)) {
    for (const file of files) {
      if (named.has(file) || WORKFLOW_CALLER.test(file)) continue;
      problems.push(
        `${repository} would get a copy of ${file}. Fetch it with shared-files.json instead. ${DECISION} names the files that may be copied. Not a fix: adding the file to distribution/copied-files.mjs without a change to that decision.`,
      );
    }
  }
  const copied = new Set(Object.values(targets).flat());
  for (const file of named) {
    if (copied.has(file)) continue;
    problems.push(`${file} is no longer copied. Remove it from distribution/copied-files.mjs.`);
  }
  return problems;
}
