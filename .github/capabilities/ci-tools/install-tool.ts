import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

export interface ReleaseToolSpec {
  readonly name: string;
  readonly version: string;
  readonly sha256: string;
  readonly url: string;
  readonly archiveType: "tar.gz" | "raw";
  readonly binarySubpath?: string;
}

const SHELLCHECK_VERSION = "0.11.0";
const SHELLCHECK_SHA256 = "b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6";
const LYCHEE_VERSION = "0.24.2";
const LYCHEE_SHA256 = "1f4e0ef7f6554a6ed33dd7ac144fb2e1bbed98598e7af973042fc5cd43951c9a";
const YQ_VERSION = "4.53.3";
const YQ_SHA256 = "fa52a4e758c63d38299163fbdd1edfb4c4963247918bf9c1c5d31d84789eded4";
const GOLANGCI_LINT_VERSION = "2.12.2";
const GOLANGCI_LINT_SHA256 = "8df580d2670fed8fa984aac0507099af8df275e665215f5c7a2ae3943893a553";

export const TOOL_SPECS: Readonly<Record<string, ReleaseToolSpec>> = Object.freeze({
  shellcheck: {
    name: "shellcheck",
    version: SHELLCHECK_VERSION,
    sha256: SHELLCHECK_SHA256,
    url: `https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/shellcheck-v${SHELLCHECK_VERSION}.linux.x86_64.tar.gz`,
    archiveType: "tar.gz",
    binarySubpath: `shellcheck-v${SHELLCHECK_VERSION}/shellcheck`,
  },
  lychee: {
    name: "lychee",
    version: LYCHEE_VERSION,
    sha256: LYCHEE_SHA256,
    url: `https://github.com/lycheeverse/lychee/releases/download/lychee-v${LYCHEE_VERSION}/lychee-x86_64-unknown-linux-gnu.tar.gz`,
    archiveType: "tar.gz",
    binarySubpath: "lychee-x86_64-unknown-linux-gnu/lychee",
  },
  yq: {
    name: "yq",
    version: YQ_VERSION,
    sha256: YQ_SHA256,
    url: `https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_amd64`,
    archiveType: "raw",
  },
  "golangci-lint": {
    name: "golangci-lint",
    version: GOLANGCI_LINT_VERSION,
    sha256: GOLANGCI_LINT_SHA256,
    url: `https://github.com/golangci/golangci-lint/releases/download/v${GOLANGCI_LINT_VERSION}/golangci-lint-${GOLANGCI_LINT_VERSION}-linux-amd64.tar.gz`,
    archiveType: "tar.gz",
    binarySubpath: `golangci-lint-${GOLANGCI_LINT_VERSION}-linux-amd64/golangci-lint`,
  },
});

export function resolveToolSpec(toolName: string): ReleaseToolSpec {
  const spec = TOOL_SPECS[toolName];
  if (!spec) {
    throw new Error(
      `Unsupported tool '${toolName}'. Expected one of: ${Object.keys(TOOL_SPECS).join(", ")}, gawk`,
    );
  }
  return spec;
}

function run(cmd: string, args: readonly string[]): void {
  execFileSync(cmd, [...args], { stdio: "inherit" });
}

function installGawk(): void {
  try {
    execFileSync("gawk", ["--version"], { stdio: "pipe" });
  } catch {
    run("sudo", ["apt-get", "update", "-qq"]);
    run("sudo", ["apt-get", "install", "-y", "-qq", "--no-install-recommends", "gawk"]);
  }
  const version = execFileSync("gawk", ["--version"], { encoding: "utf8" })
    .split(/\r?\n/u)[0]
    ?.trim();
  process.stdout.write(`${version ?? "gawk"}\n`);
}

function installReleaseTool(spec: ReleaseToolSpec): void {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `install-${spec.name}-`));
  try {
    const downloadPath = path.join(
      workDir,
      spec.archiveType === "tar.gz" ? `${spec.name}.tar.gz` : spec.name,
    );
    run("curl", [
      "--fail",
      "--silent",
      "--show-error",
      "--location",
      "--proto",
      "=https",
      "--proto-redir",
      "=https",
      "--connect-timeout",
      "10",
      "--max-time",
      "120",
      "--retry",
      "2",
      "--retry-max-time",
      "300",
      "--output",
      downloadPath,
      "--",
      spec.url,
    ]);
    execFileSync("sha256sum", ["-c", "-"], {
      input: `${spec.sha256}  ${downloadPath}\n`,
      stdio: ["pipe", "inherit", "inherit"],
    });

    let binaryPath = downloadPath;
    if (spec.archiveType === "tar.gz") {
      run("tar", ["-xzf", downloadPath, "-C", workDir]);
      binaryPath = path.join(workDir, spec.binarySubpath ?? spec.name);
    }

    const installDir = path.join(process.env.RUNNER_TEMP || "/tmp", "standards-bin");
    fs.mkdirSync(installDir, { recursive: true });
    const targetBin = path.join(installDir, spec.name);
    fs.copyFileSync(binaryPath, targetBin);
    fs.chmodSync(targetBin, 0o755);

    if (process.env.GITHUB_PATH) {
      fs.appendFileSync(process.env.GITHUB_PATH, `${installDir}\n`, "utf8");
    }
    if (fs.existsSync("/usr/local/bin")) {
      try {
        run("sudo", ["install", "-m", "0755", binaryPath, `/usr/local/bin/${spec.name}`]);
      } catch {
        process.stdout.write(`Installed ${spec.name} to ${targetBin}\n`);
      }
    }
    run(targetBin, ["--version"]);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("install-tool.ts")) {
  const tool = process.argv[2] ?? "";
  if (tool === "gawk") {
    installGawk();
  } else {
    installReleaseTool(resolveToolSpec(tool));
  }
}
