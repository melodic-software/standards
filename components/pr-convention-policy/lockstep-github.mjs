import process from "node:process";

import { downloadWithRetry } from "../../.github/capabilities/ci-tools/download-with-retry.ts";
import {
  API_BASE,
  COMPOSITE_DIRECTORY,
  contentsUrl,
  FetchError,
  WORKFLOW_SCAN_PRIORITY,
} from "./lockstep-constants.mjs";
import { detectArtifactPin, listSourcedModules } from "./lockstep-parsers.mjs";

const GENERATED_TEMPLATE_PATH = "components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md";
const TEMPLATE_HISTORY_DEPTH = 10;
const RETRY_DELAY_MS = 2000;
const RAW_CONTENT = "application/vnd.github.raw+json";
const JSON_CONTENT = "application/vnd.github+json";
const ACCESS_REFUSED = [401, 403];
const NOT_FOUND = 404;

function apiHeaders(accept) {
  const token = process.env.LOCKSTEP_GITHUB_TOKEN || process.env.GITHUB_TOKEN;
  const headers = { Accept: accept };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function describeFix(status) {
  if (ACCESS_REFUSED.includes(status)) {
    return "set LOCKSTEP_GITHUB_TOKEN or GITHUB_TOKEN to a valid token that can read the contents of that repository; if it is one, its rate limit is used up, so run this check again in an hour";
  }
  return status === NOT_FOUND
    ? "correct the path that names this file, or give the token read access to that repository"
    : "run this check again later, when GitHub serves the file";
}

async function downloadOrNull(url, accept, transport = {}) {
  const headers = apiHeaders(accept);
  const download = await downloadWithRetry(url, {
    headers,
    retryDelayMs: RETRY_DELAY_MS,
    ...transport,
  });
  if ("text" in download) {
    return download.text;
  }
  const { reason, status, attempts } = download.failure;
  if (status === NOT_FOUND) {
    return null;
  }
  throw fetchError(url, `${reason}, attempts: ${attempts}`, status);
}

const fetchError = (url, reason, status) =>
  new FetchError(
    `fetch-error: ${url}: ${reason}. This file was not compared, so this is not drift. Fix: ${describeFix(status)}. Not a fix: editing a copy, or skipping this check.`,
  );

function requireFound(url, text) {
  if (text === null) {
    throw fetchError(url, `HTTP ${NOT_FOUND}`, NOT_FOUND);
  }
  return text;
}

export async function fetchTextOrNull(url, transport) {
  return await downloadOrNull(url, RAW_CONTENT, transport);
}

export async function fetchText(url, transport) {
  return requireFound(url, await fetchTextOrNull(url, transport));
}

export async function readCompositeScript(read) {
  const entry = await read("run.sh");
  const modules = await Promise.all(listSourcedModules(entry).map(read));
  return [entry, ...modules].join("\n");
}

export async function readGateComposite(readOrNull) {
  const read = async (file) => {
    const url = contentsUrl("ci-workflows", "main", `${COMPOSITE_DIRECTORY}/${file}`);
    return requireFound(url, await readOrNull(url));
  };
  return { gateRun: await readCompositeScript(read), gateAction: await read("action.yml") };
}

async function fetchDirectory(url) {
  return JSON.parse((await downloadOrNull(url, JSON_CONTENT)) ?? "[]");
}

function scanOrder(names) {
  const rank = (name) => {
    const index = WORKFLOW_SCAN_PRIORITY.indexOf(name);
    return index === -1 ? WORKFLOW_SCAN_PRIORITY.length : index;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

async function listWorkflowNames(repo) {
  const entries = await fetchDirectory(`${API_BASE}/${repo}/contents/.github/workflows?ref=main`);
  return entries
    .filter((entry) => entry.type === "file" && /\.ya?ml$/.test(entry.name))
    .map((entry) => entry.name);
}

export async function resolveConsumerArtifact(repo, cachedText, listNames = listWorkflowNames) {
  const names = await listNames(repo);
  for (const name of scanOrder(names)) {
    const text = await cachedText(contentsUrl(repo, "main", `.github/workflows/${name}`));
    const found = detectArtifactPin(text);
    if (found) {
      return found;
    }
  }
  return { kind: "none" };
}

export function requirePinScanToken(env) {
  if (!(env.LOCKSTEP_GITHUB_TOKEN || env.GITHUB_TOKEN)) {
    throw new FetchError(
      "fetch-error: the pin scan reads private gate callers and needs LOCKSTEP_GITHUB_TOKEN or GITHUB_TOKEN; neither is set",
    );
  }
}

export function cachedFetcher(fetcher) {
  const cache = new Map();
  return async (url) => {
    if (!cache.has(url)) {
      cache.set(url, await fetcher(url));
    }
    return cache.get(url);
  };
}

export async function readCommittedTemplates() {
  const url = `${API_BASE}/standards/commits?sha=main&path=${GENERATED_TEMPLATE_PATH}&per_page=${TEMPLATE_HISTORY_DEPTH}`;
  const commits = JSON.parse(requireFound(url, await downloadOrNull(url, JSON_CONTENT)));
  return Promise.all(
    commits.map((commit) =>
      fetchText(contentsUrl("standards", commit.sha, GENERATED_TEMPLATE_PATH)),
    ),
  );
}
