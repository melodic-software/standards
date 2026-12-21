import { lstat, readFile } from "node:fs/promises";

import { ConfigurationError, parseUniqueJson } from "../policy-input.mjs";
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_PUBLIC_REPOSITORY_CONFIG,
  GITHUB_REPOSITORY,
  isMeteredVisibility,
} from "./constants.mjs";

export async function readJson(filePath, location) {
  let source;
  try {
    source = await readFile(filePath, "utf8");
  } catch (error) {
    throw new ConfigurationError(`${location} could not be read at ${filePath}: ${error.message}`);
  }
  return parseUniqueJson(source, `${location} at ${filePath}`);
}

export async function readRepositoryConfig(filePath, { configPath, repositoryVisibility }) {
  let source;
  try {
    source = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && configPath === DEFAULT_CONFIG_PATH) {
      let existsAsLink = false;
      try {
        await lstat(filePath);
        existsAsLink = true;
      } catch {}
      if (!existsAsLink) {
        if (repositoryVisibility === "public") {
          return DEFAULT_PUBLIC_REPOSITORY_CONFIG;
        }
        const requirement =
          repositoryVisibility && isMeteredVisibility(repositoryVisibility)
            ? `${repositoryVisibility} repositories must declare .github/runner-policy.json`
            : '.github/runner-policy.json may be omitted only when CI_REPOSITORY_VISIBILITY or --repository-visibility is "public"';
        throw new ConfigurationError(
          `repository runner config could not be read at ${filePath}: ${error.message} (${requirement})`,
        );
      }
    }
    throw new ConfigurationError(
      `repository runner config could not be read at ${filePath}: ${error.message}`,
    );
  }
  return parseUniqueJson(source, `repository runner config at ${filePath}`);
}

export function resolveRepositoryOwner(config, githubRepository) {
  if (githubRepository === undefined) {
    return undefined;
  }
  if (typeof githubRepository !== "string" || !GITHUB_REPOSITORY.test(githubRepository)) {
    throw new ConfigurationError("GITHUB_REPOSITORY evidence must be an owner/repository name");
  }
  const githubOwner = githubRepository.slice(0, githubRepository.indexOf("/")).toLowerCase();
  const configuredOwner = config.repositoryOwner?.toLowerCase();
  if (configuredOwner && githubOwner !== configuredOwner) {
    throw new ConfigurationError(
      `GITHUB_REPOSITORY owner evidence is ${githubOwner}, but .github/runner-policy.json declares ${configuredOwner}`,
    );
  }
  return githubOwner;
}
