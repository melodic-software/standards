import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

export type SupportedArch = "x64" | "arm64";

export const SUPPORTED_ARCHES: readonly SupportedArch[] = Object.freeze(["x64", "arm64"]);

export interface ArchAssetSpec {
  readonly sha256: string;
  readonly url: string;
  readonly binarySubpath?: string;
}

export interface MultiArchToolSpec {
  readonly name: string;
  readonly version: string;
  readonly archiveType: "tar.gz" | "raw";
  readonly assets: Readonly<Record<SupportedArch, ArchAssetSpec>>;
}

export interface ReleaseToolSpec {
  readonly name: string;
  readonly version: string;
  readonly arch: SupportedArch;
  readonly sha256: string;
  readonly url: string;
  readonly archiveType: "tar.gz" | "raw";
  readonly binarySubpath?: string;
}

const SHELLCHECK_VERSION = "0.11.0";
const SHELLCHECK_SHA256 = "b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6";
const LYCHEE_VERSION = "0.24.2";
const LYCHEE_SHA256 = "1f4e0ef7f6554a6ed33dd7ac144fb2e1bbed98598e7af973042fc5cd43951c9a";
const YQ_VERSION = "4.55.1";
const YQ_SHA256 = "6e92be74575f4a03255b0aff9f7fcba37071a26c955387d4f62ca21ed4e190e9";
const GOLANGCI_LINT_VERSION = "2.12.2";
const GOLANGCI_LINT_SHA256 = "8df580d2670fed8fa984aac0507099af8df275e665215f5c7a2ae3943893a553";

const ARM64_SHA256 = Object.freeze({
  shellcheck: "68a8133197a50beb8803f8d42f9908d1af1c5540d4bb05fdfca8c1fa47decefc",
  lychee: "91a7bd65685da41b90ccb9bc867a3d649a7818042dae04ff405e55a25bddee4c",
  yq: "69d0349df0e6b6bcedc7261d4672c09169505fbbbce277e4a20dcec8ee7580e9",
  "golangci-lint": "44cd40a8c76c86755375adfeea52cfd3533cb43d7bd647771e0ae065e166df3a",
});

export const TOOL_SPECS: Readonly<Record<string, MultiArchToolSpec>> = Object.freeze({
  shellcheck: Object.freeze({
    name: "shellcheck",
    version: SHELLCHECK_VERSION,
    archiveType: "tar.gz" as const,
    assets: Object.freeze({
      x64: Object.freeze({
        sha256: SHELLCHECK_SHA256,
        url: `https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/shellcheck-v${SHELLCHECK_VERSION}.linux.x86_64.tar.gz`,
        binarySubpath: `shellcheck-v${SHELLCHECK_VERSION}/shellcheck`,
      }),
      arm64: Object.freeze({
        sha256: ARM64_SHA256.shellcheck,
        url: `https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/shellcheck-v${SHELLCHECK_VERSION}.linux.aarch64.tar.gz`,
        binarySubpath: `shellcheck-v${SHELLCHECK_VERSION}/shellcheck`,
      }),
    }),
  }),
  lychee: Object.freeze({
    name: "lychee",
    version: LYCHEE_VERSION,
    archiveType: "tar.gz" as const,
    assets: Object.freeze({
      x64: Object.freeze({
        sha256: LYCHEE_SHA256,
        url: `https://github.com/lycheeverse/lychee/releases/download/lychee-v${LYCHEE_VERSION}/lychee-x86_64-unknown-linux-gnu.tar.gz`,
        binarySubpath: "lychee-x86_64-unknown-linux-gnu/lychee",
      }),
      arm64: Object.freeze({
        sha256: ARM64_SHA256.lychee,
        url: `https://github.com/lycheeverse/lychee/releases/download/lychee-v${LYCHEE_VERSION}/lychee-aarch64-unknown-linux-gnu.tar.gz`,
        binarySubpath: "lychee-aarch64-unknown-linux-gnu/lychee",
      }),
    }),
  }),
  yq: Object.freeze({
    name: "yq",
    version: YQ_VERSION,
    archiveType: "raw" as const,
    assets: Object.freeze({
      x64: Object.freeze({
        sha256: YQ_SHA256,
        url: `https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_amd64`,
      }),
      arm64: Object.freeze({
        sha256: ARM64_SHA256.yq,
        url: `https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_arm64`,
      }),
    }),
  }),
  "golangci-lint": Object.freeze({
    name: "golangci-lint",
    version: GOLANGCI_LINT_VERSION,
    archiveType: "tar.gz" as const,
    assets: Object.freeze({
      x64: Object.freeze({
        sha256: GOLANGCI_LINT_SHA256,
        url: `https://github.com/golangci/golangci-lint/releases/download/v${GOLANGCI_LINT_VERSION}/golangci-lint-${GOLANGCI_LINT_VERSION}-linux-amd64.tar.gz`,
        binarySubpath: `golangci-lint-${GOLANGCI_LINT_VERSION}-linux-amd64/golangci-lint`,
      }),
      arm64: Object.freeze({
        sha256: ARM64_SHA256["golangci-lint"],
        url: `https://github.com/golangci/golangci-lint/releases/download/v${GOLANGCI_LINT_VERSION}/golangci-lint-${GOLANGCI_LINT_VERSION}-linux-arm64.tar.gz`,
        binarySubpath: `golangci-lint-${GOLANGCI_LINT_VERSION}-linux-arm64/golangci-lint`,
      }),
    }),
  }),
});

export function normalizeArch(arch: string = process.arch): SupportedArch {
  if (arch === "x64" || arch === "arm64") {
    return arch;
  }
  throw new Error(
    `Unsupported architecture '${arch}'. Expected one of: ${SUPPORTED_ARCHES.join(", ")}`,
  );
}

export function resolveToolSpec(toolName: string, arch: string = process.arch): ReleaseToolSpec {
  const tool = TOOL_SPECS[toolName];
  if (!tool) {
    throw new Error(
      `Unsupported tool '${toolName}'. Expected one of: ${Object.keys(TOOL_SPECS).join(", ")}, gawk`,
    );
  }
  const resolvedArch = normalizeArch(arch);
  const asset = tool.assets[resolvedArch];
  return {
    name: tool.name,
    version: tool.version,
    arch: resolvedArch,
    sha256: asset.sha256,
    url: asset.url,
    archiveType: tool.archiveType,
    ...(asset.binarySubpath ? { binarySubpath: asset.binarySubpath } : {}),
  };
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
