import fs from "node:fs";
import path from "node:path";

import type { ExternalUse } from "#components/workflow-contracts/external-uses.mts";

import { callGhApi, OWNER } from "../shared/github.ts";

export interface ReadTokens {
  readonly publicToken: string;
  readonly ownToken: string;
}

interface CalledFile {
  readonly file: string;
  readonly text: string;
}

const FILE_QUERY =
  "query($owner: String!, $name: String!, $expression: String!) { repository(owner: $owner, name: $name) { object(expression: $expression) { ... on Blob { text } } } }";
const readFiles = new Map<string, CalledFile>();

function readFile(use: ExternalUse, file: string, token: string): string | undefined {
  const { data } = callGhApi(
    [
      "graphql",
      ...["-f", `query=${FILE_QUERY}`],
      ...["-f", `owner=${use.owner}`],
      ...["-f", `name=${use.repo}`],
      ...["-f", `expression=${use.ref}:${file}`],
    ],
    undefined,
    token,
  ) as { data: { repository: { object: { text?: string | null } | null } } };
  return data.repository.object?.text ?? undefined;
}

function readCalledFile(use: ExternalUse, token: string): CalledFile {
  const files = /\.ya?ml$/u.test(use.path)
    ? [use.path]
    : ["action.yml", "action.yaml", "Dockerfile"].map((name) => path.posix.join(use.path, name));
  for (const file of files) {
    const text = readFile(use, file, token);
    if (text !== undefined) return { file, text };
  }
  throw new Error(`no ${files.join(", ")} at this ref`);
}

function readWithFirstToken(use: ExternalUse, { publicToken, ownToken }: ReadTokens): CalledFile {
  const isOwn = use.owner.toLowerCase() === OWNER;
  if (!isOwn || ownToken === publicToken) return readCalledFile(use, publicToken);
  try {
    return readCalledFile(use, publicToken);
  } catch {
    return readCalledFile(use, ownToken);
  }
}

export function fetchCalledActions(
  uses: readonly ExternalUse[],
  dest: string,
  tokens: ReadTokens,
): string[] {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const unread: string[] = [];
  for (const use of uses) {
    const name = [use.owner, use.repo, use.path].filter(Boolean).join("/");
    const key = `${name}@${use.ref}`;
    try {
      const called = readFiles.get(key) ?? readWithFirstToken(use, tokens);
      readFiles.set(key, called);
      const checkout = `${use.repo}@${encodeURIComponent(use.ref)}`;
      const target = path.join(dest, use.owner, checkout, called.file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, called.text, "utf8");
    } catch (error) {
      unread.push(`${key}: ${error instanceof Error ? error.message.trim() : String(error)}`);
    }
  }
  return unread;
}
