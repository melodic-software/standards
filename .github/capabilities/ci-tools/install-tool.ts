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

export interface ReleaseToolSpec extends ArchAssetSpec {
  readonly name: string;
  readonly version: string;
  readonly arch: SupportedArch;
  readonly archiveType: "tar.gz" | "raw";
}

const SHELLCHECK_VERSION = "0.12.0";
const SHELLCHECK_SHA256 = "11b3672390576d2dc9d7172d52d51a90f917100b07e0f840a1a96bcc6bc9294e";
const LYCHEE_VERSION = "0.24.2";
const LYCHEE_SHA256 = "1f4e0ef7f6554a6ed33dd7ac144fb2e1bbed98598e7af973042fc5cd43951c9a";
const YQ_VERSION = "4.55.1";
const YQ_SHA256 = "6e92be74575f4a03255b0aff9f7fcba37071a26c955387d4f62ca21ed4e190e9";
const GOLANGCI_LINT_VERSION = "2.16.0";
const GOLANGCI_LINT_SHA256 = "9bb2f6f4a1d527a30f4dbf185efcb6435e86578f3bef62eb0a476467ca15e758";

const HYPERFINE_VERSION = "2.0.0";
const HYPERFINE_SHA256 = "38e59087bd65520930a13cf513d8a493b7043741e8ad62349a8a9929eb61bc5c";

const SCC_VERSION = "3.7.0";
const SCC_SHA256 = "3d9d65b00ca874c2b29151abe7e1480736f5229edc3ce8e4b2791460cdfabf5a";

const ARM64_SHA256 = Object.freeze({
  shellcheck: "67c620344c90f87fe229844d537bc45499c9e6bb93efeb136d0ccf05b6f51aed",
  lychee: "91a7bd65685da41b90ccb9bc867a3d649a7818042dae04ff405e55a25bddee4c",
  yq: "69d0349df0e6b6bcedc7261d4672c09169505fbbbce277e4a20dcec8ee7580e9",
  "golangci-lint": "528fd13315d32c624407cbd1f8e0193cbb469c3911ff5c998fbc5a40091e1066",
  hyperfine: "f0591c2cb8f66f2d2624d23979cf96dc99a67cb935f9925c82b9a4e3ffe5b2e1",
  scc: "dcb05c6e993bb2d8d2da4765ff018f2e752325dd205a41698929c55e4123575d",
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
  hyperfine: Object.freeze({
    name: "hyperfine",
    version: HYPERFINE_VERSION,
    archiveType: "tar.gz" as const,
    assets: Object.freeze({
      x64: Object.freeze({
        sha256: HYPERFINE_SHA256,
        url: `https://github.com/sharkdp/hyperfine/releases/download/v${HYPERFINE_VERSION}/hyperfine-v${HYPERFINE_VERSION}-x86_64-unknown-linux-musl.tar.gz`,
        binarySubpath: `hyperfine-v${HYPERFINE_VERSION}-x86_64-unknown-linux-musl/hyperfine`,
      }),
      arm64: Object.freeze({
        sha256: ARM64_SHA256.hyperfine,
        url: `https://github.com/sharkdp/hyperfine/releases/download/v${HYPERFINE_VERSION}/hyperfine-v${HYPERFINE_VERSION}-aarch64-unknown-linux-musl.tar.gz`,
        binarySubpath: `hyperfine-v${HYPERFINE_VERSION}-aarch64-unknown-linux-musl/hyperfine`,
      }),
    }),
  }),
  scc: Object.freeze({
    name: "scc",
    version: SCC_VERSION,
    archiveType: "tar.gz" as const,
    assets: Object.freeze({
      x64: Object.freeze({
        sha256: SCC_SHA256,
        url: `https://github.com/boyter/scc/releases/download/v${SCC_VERSION}/scc_Linux_x86_64.tar.gz`,
        binarySubpath: "scc",
      }),
      arm64: Object.freeze({
        sha256: ARM64_SHA256.scc,
        url: `https://github.com/boyter/scc/releases/download/v${SCC_VERSION}/scc_Linux_arm64.tar.gz`,
        binarySubpath: "scc",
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
      `Unsupported tool '${toolName}'. Expected one of: ${Object.keys(TOOL_SPECS).join(", ")}`,
    );
  }
  const resolvedArch = normalizeArch(arch);
  return {
    name: tool.name,
    version: tool.version,
    arch: resolvedArch,
    archiveType: tool.archiveType,
    ...tool.assets[resolvedArch],
  };
}

const MAX_DOWNLOAD_BYTES = 100_000_000;
const CURL_FILE_TOO_LARGE = 63;

function run(cmd: string, args: readonly string[]): void {
  execFileSync(cmd, [...args], { stdio: "inherit" });
}

function download(url: string, file: string): void {
  try {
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
      "--max-filesize",
      String(MAX_DOWNLOAD_BYTES),
      "--retry",
      "8",
      "--retry-all-errors",
      "--retry-max-time",
      "300",
      "--output",
      file,
      "--",
      url,
    ]);
  } catch (error) {
    if ((error as { status?: unknown }).status !== CURL_FILE_TOO_LARGE) {
      throw error;
    }
    throw new Error(
      `${url} is larger than the download limit of ${String(MAX_DOWNLOAD_BYTES / 1_000_000)} MB, set as MAX_DOWNLOAD_BYTES in ${import.meta.filename}`,
    );
  }
}

function installReleaseTool(spec: ReleaseToolSpec): void {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `install-${spec.name}-`));
  try {
    const downloadPath = path.join(
      workDir,
      spec.archiveType === "tar.gz" ? `${spec.name}.tar.gz` : spec.name,
    );
    download(spec.url, downloadPath);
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
  installReleaseTool(resolveToolSpec(process.argv[2] ?? ""));
}
