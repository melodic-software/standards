import process from "node:process";

import {
  API_BASE,
  COMPOSITE_DIRECTORY,
  contentsUrl,
  FACTORY_CHECKS_WORKFLOW,
  FetchError,
  WORKFLOW_SCAN_PRIORITY,
} from "./lockstep-constants.mjs";
import { detectArtifactPin } from "./lockstep-parsers.mjs";

const GENERATED_TEMPLATE_PATH = "components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md";
const TEMPLATE_HISTORY_DEPTH = 10;

function apiHeaders(accept) {
  const token = process.env.LOCKSTEP_GITHUB_TOKEN || process.env.GITHUB_TOKEN;
  const headers = { Accept: accept };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchWithRetry(url, accept, { notFoundIsNull = false } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: apiHeaders(accept) });
      if (response.ok) {
        return response;
      }
      if (notFoundIsNull && response.status === 404) {
        return null;
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
  throw new FetchError(`fetch-error: ${url}: ${lastError.message}`);
}

export async function fetchText(url) {
  const response = await fetchWithRetry(url, "application/vnd.github.raw+json");
  return await response.text();
}

export async function fetchTextOrNull(url) {
  const response = await fetchWithRetry(url, "application/vnd.github.raw+json", {
    notFoundIsNull: true,
  });
  return response === null ? null : await response.text();
}

export async function readGateComposite(readOrNull) {
  const read = async (file) => {
    const url = contentsUrl("ci-workflows", "main", `${COMPOSITE_DIRECTORY}/${file}`);
    const text = await readOrNull(url);
    if (text === null) {
      throw new FetchError(`fetch-error: ${url}: HTTP 404`);
    }
    return text;
  };
  return { gateRun: await read("run.sh"), gateAction: await read("action.yml") };
}

async function fetchDirectory(url) {
  const response = await fetchWithRetry(url, "application/vnd.github+json", {
    notFoundIsNull: true,
  });
  if (response === null) {
    return [];
  }
  return await response.json();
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
  let reusable = null;
  for (const name of scanOrder(names)) {
    const text = await cachedText(contentsUrl(repo, "main", `.github/workflows/${name}`));
    const found = detectArtifactPin(text);
    if (!found) {
      continue;
    }
    if (found.kind === "composite") {
      return found;
    }
    if (found.kind === "factory-checks") {
      const facadeText = await cachedText(
        contentsUrl("ci-workflows", found.sha, FACTORY_CHECKS_WORKFLOW),
      );
      const inner = detectArtifactPin(facadeText);
      if (inner?.kind === "composite") {
        return { kind: "composite", sha: "local" in inner ? found.sha : inner.sha };
      }
      continue;
    }
    reusable ??= found;
  }
  return reusable ?? { kind: "none" };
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
  const response = await fetchWithRetry(
    `${API_BASE}/standards/commits?sha=main&path=${GENERATED_TEMPLATE_PATH}&per_page=${TEMPLATE_HISTORY_DEPTH}`,
    "application/vnd.github+json",
  );
  const commits = await response.json();
  return Promise.all(
    commits.map((commit) =>
      fetchText(contentsUrl("standards", commit.sha, GENERATED_TEMPLATE_PATH)),
    ),
  );
}
