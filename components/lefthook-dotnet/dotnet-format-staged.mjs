#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const WORKSPACE_EXTENSIONS = new Set([".csproj", ".sln", ".slnx"]);
const DEFAULT_CONFIG_PATH = ".lefthook/dotnet-format.json";

function isWindowsShapedAbsolute(value) {
  return (
    path.win32.isAbsolute(value) &&
    (/^[A-Za-z]:[\\/]/.test(value) || /^\\/.test(value) || /^\/\/[^/]+\/[^/]+(?:\/|$)/.test(value))
  );
}

function isRelativeInside(pathApi, root, candidate) {
  const relative = pathApi.relative(root, candidate);
  return (
    !pathApi.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${pathApi.sep}`)
  );
}

export function isInside(root, candidate) {
  const rootIsWindows = isWindowsShapedAbsolute(root);
  const candidateIsWindows = isWindowsShapedAbsolute(candidate);
  if (rootIsWindows || candidateIsWindows) {
    return rootIsWindows && candidateIsWindows && isRelativeInside(path.win32, root, candidate);
  }
  if (!path.isAbsolute(root) || !path.isAbsolute(candidate)) {
    return false;
  }
  return isRelativeInside(path, root, candidate);
}

function portableRelative(root, candidate) {
  return path.relative(root, candidate).split(path.sep).join("/");
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function hasControlCharacter(value) {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint <= 0x1f || codePoint === 0x7f;
  });
}

function assertNonEmptyRepositoryRelative(candidate, label) {
  if (typeof candidate !== "string" || candidate.trim() === "") {
    throw new Error(`${label} must be a non-empty repository-relative path`);
  }
  if (
    path.isAbsolute(candidate) ||
    path.win32.isAbsolute(candidate) ||
    /^[A-Za-z]:/.test(candidate)
  ) {
    throw new Error(`${label} must be repository-relative, not absolute: ${candidate}`);
  }
}

function resolveRepositoryPath(root, candidate, label) {
  assertNonEmptyRepositoryRelative(candidate, label);
  const resolved = path.resolve(root, candidate);
  if (!isInside(root, resolved)) {
    throw new Error(`${label} escapes the repository: ${candidate}`);
  }
  return resolved;
}

function validateWorkspaceValue(candidate) {
  assertNonEmptyRepositoryRelative(candidate, "workspace");
  if (
    candidate !== candidate.trim() ||
    hasControlCharacter(candidate) ||
    /[<>:"|?*\\]/.test(candidate)
  ) {
    throw new Error(
      "workspace must use forward slashes and portable path characters without surrounding whitespace",
    );
  }
  return candidate;
}

export function loadDotnetFormatConfig({ root = process.cwd() } = {}) {
  const resolvedRoot = realpathSync(root);
  const resolvedConfig = path.resolve(resolvedRoot, DEFAULT_CONFIG_PATH);
  if (!existsSync(resolvedConfig)) {
    throw new Error(`missing required ${DEFAULT_CONFIG_PATH}`);
  }
  const configRealPath = realpathSync(resolvedConfig);
  if (!isInside(resolvedRoot, configRealPath) || !statSync(configRealPath).isFile()) {
    throw new Error(`${DEFAULT_CONFIG_PATH} must be a regular file inside the repository`);
  }
  let value;
  try {
    value = JSON.parse(readFileSync(configRealPath, "utf8"));
  } catch (error) {
    throw new Error(`${DEFAULT_CONFIG_PATH} must contain valid JSON: ${messageOf(error)}`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${DEFAULT_CONFIG_PATH} must contain an object`);
  }
  const allowedKeys = new Set(["schemaVersion", "workspace"]);
  const unknownKeys = Object.keys(value).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(
      `${DEFAULT_CONFIG_PATH} contains unknown keys: ${unknownKeys.sort((left, right) => left.localeCompare(right)).join(", ")}`,
    );
  }
  const missingKeys = [...allowedKeys].filter((key) => !Object.hasOwn(value, key));
  if (missingKeys.length > 0) {
    throw new Error(`${DEFAULT_CONFIG_PATH} is missing required keys: ${missingKeys.join(", ")}`);
  }
  if (value.schemaVersion !== 1) {
    throw new Error(`${DEFAULT_CONFIG_PATH}.schemaVersion must be 1`);
  }
  return { schemaVersion: 1, workspace: validateWorkspaceValue(value.workspace) };
}

function workspaceProjectPaths(workspaceRealPath) {
  const ext = path.extname(workspaceRealPath).toLowerCase();
  const baseDir = path.dirname(workspaceRealPath);
  if (ext === ".csproj") {
    return [workspaceRealPath];
  }
  const source = readFileSync(workspaceRealPath, "utf8");
  const pattern =
    ext === ".slnx"
      ? /<Project\b[^>]*\bPath="([^"]+\.(?:cs|fs|vb)proj)"/giu
      : /^Project\([^)]*\)\s*=\s*"[^"]*",\s*"([^"]+\.(?:cs|fs|vb)proj)"/gimu;
  const projects = [];
  for (const match of source.matchAll(pattern)) {
    const rel = match[1].replaceAll("\\", "/");
    projects.push(path.resolve(baseDir, rel));
  }
  return projects;
}

function workspaceHasRestoredAssets(workspaceRealPath) {
  const projects = workspaceProjectPaths(workspaceRealPath);
  return (
    projects.length > 0 &&
    projects.every((projectPath) =>
      existsSync(path.join(path.dirname(projectPath), "obj", "project.assets.json")),
    )
  );
}

export function buildDotnetInvocation({ root = process.cwd(), workspace, files = [] } = {}) {
  const resolvedRoot = realpathSync(root);
  const workspaceValue = validateWorkspaceValue(workspace);
  const resolvedWorkspace = resolveRepositoryPath(resolvedRoot, workspaceValue, "workspace");
  if (!existsSync(resolvedWorkspace) || !statSync(resolvedWorkspace).isFile()) {
    throw new Error(`workspace does not name a file: ${workspaceValue}`);
  }
  const workspaceRealPath = realpathSync(resolvedWorkspace);
  if (!isInside(resolvedRoot, workspaceRealPath)) {
    throw new Error(`workspace resolves outside the repository: ${workspaceValue}`);
  }
  if (!WORKSPACE_EXTENSIONS.has(path.extname(workspaceRealPath).toLowerCase())) {
    throw new Error(`workspace must name a .sln, .slnx, or .csproj file: ${workspaceValue}`);
  }

  const includedFiles = new Set();
  for (const file of files) {
    const resolved = resolveRepositoryPath(resolvedRoot, file, "staged file");
    if (!existsSync(resolved)) {
      continue;
    }
    const fileRealPath = realpathSync(resolved);
    if (!isInside(resolvedRoot, fileRealPath)) {
      throw new Error(`staged file resolves outside the repository: ${file}`);
    }
    if (!statSync(fileRealPath).isFile() || path.extname(fileRealPath).toLowerCase() !== ".cs") {
      throw new Error(`staged file must name an existing C# source file: ${file}`);
    }
    includedFiles.add(portableRelative(resolvedRoot, resolved));
  }

  const hasRestoredAssets = workspaceHasRestoredAssets(workspaceRealPath);

  return {
    command: "dotnet",
    args: [
      "format",
      "whitespace",
      portableRelative(resolvedRoot, resolvedWorkspace),
      "--verify-no-changes",
      ...(hasRestoredAssets ? ["--no-restore"] : []),
      ...(includedFiles.size > 0 ? ["--include", ...includedFiles] : []),
    ],
    cwd: resolvedRoot,
    skip: includedFiles.size === 0,
  };
}

export function runDotnetFormat({
  root = process.cwd(),
  files = process.argv.slice(2),
  spawn = spawnSync,
} = {}) {
  const { workspace } = loadDotnetFormatConfig({ root });
  const invocation = buildDotnetInvocation({ root, workspace, files });
  if (invocation.skip) {
    return 0;
  }
  const result = spawn(invocation.command, invocation.args, {
    cwd: invocation.cwd,
    shell: false,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (typeof result.status !== "number") {
    throw new Error(
      `dotnet format ended without an exit status${result.signal ? ` (${result.signal})` : ""}`,
    );
  }
  return result.status;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = runDotnetFormat();
  } catch (error) {
    process.stderr.write(`dotnet-format-staged: ${messageOf(error)}\n`);
    process.exitCode = 2;
  }
}
