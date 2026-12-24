export const TEST_FILE_PATTERNS = {
  js: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/u,
  python: /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/u,
  csharp: /(?:^|\/)(?:[^/]*Tests?|Test[^/]*)\.cs$/u,
  go: /(?:^|\/)[^/]+_test\.go$/u,
  bash: /(?:^|\/)(?:[^/]+\.bats|test_[^/]+\.sh|[^/]+_test\.sh|tests\/[^/]+\.sh)$/u,
  powershell: /(?:^|\/)[^/]+\.Tests\.ps1$/iu,
};
