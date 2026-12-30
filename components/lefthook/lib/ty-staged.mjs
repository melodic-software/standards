#!/usr/bin/env node

import process from "node:process";

import { typeCheckFiles } from "../../preflight-providers/ty-check.mjs";
import { openScope } from "./static-analysis-scope.mjs";

// Why: a commit does not wait for a download. ty still finds the packages in a .venv.
const withoutInstall = (_, use) =>
  use({ problem: "a commit installs nothing", isToolMissing: false });

const describe = ({ file, line, rule, message, remediation }) =>
  `${[file, line].filter(Boolean).join(":")}: [${rule}] ${message}\n  ${remediation}\n`;

try {
  const scope = openScope("ty");
  const files = scope.selectFiles(process.argv.slice(2));
  const all = await typeCheckFiles({
    repoRoot: process.cwd(),
    files,
    env: process.env,
    usePackages: withoutInstall,
  });
  const findings = all.filter(scope.isKept);
  process.stderr.write(findings.map(describe).join(""));
  if (findings.some(({ severity }) => severity === "error")) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`standards-ty: ${error.message}\n`);
  process.exitCode = 1;
}
