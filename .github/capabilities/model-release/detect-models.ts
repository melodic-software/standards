export interface Model {
  readonly id: string;
  readonly name: string;
  readonly major: number;
  readonly minor: number;
}

interface Source {
  readonly name: string;
  readonly url: string;
  readonly provesAvailability: boolean;
  readonly listIds: (text: string) => string[];
}

interface Reading {
  readonly source: Source;
  readonly download: { readonly text: string } | { readonly failure: string };
}

const DROPPED_SUFFIXES = /(?:-(?:\d{8}|v\d+|fast|think|thinking))+$/u;
const MODEL_ID = /^claude-(?<name>[a-z]+(?:-[a-z]+)*)-(?<major>\d{1,2})(?:-(?<minor>\d{1,2}))?$/u;

const findIds = (pattern: RegExp) => (text: string) =>
  [...text.matchAll(pattern)].map(([, id = ""]) => id);

export const listIdsInMarkdown = findIds(/`(claude-[^`\s]+)`/gu);

function listIdsInModelsDev(text: string): string[] {
  const providers = JSON.parse(text) as { anthropic?: { models?: object } };
  return Object.keys(providers.anthropic?.models ?? {});
}

export const SOURCES: readonly Source[] = [
  {
    name: "Python SDK",
    url: "https://raw.githubusercontent.com/anthropics/anthropic-sdk-python/main/src/anthropic/types/model.py",
    provesAvailability: false,
    listIds: findIds(/"(claude-[^"\s]+)"/gu),
  },
  {
    name: "TypeScript SDK",
    url: "https://raw.githubusercontent.com/anthropics/anthropic-sdk-typescript/main/src/resources/messages/messages.ts",
    provesAvailability: false,
    listIds: findIds(/\|\s*'(claude-[^'\s]+)'/gu),
  },
  {
    name: "models.dev",
    url: "https://models.dev/api.json",
    provesAvailability: true,
    listIds: listIdsInModelsDev,
  },
  {
    name: "models page",
    url: "https://platform.claude.com/docs/en/about-claude/models/overview.md",
    provesAvailability: true,
    listIds: listIdsInMarkdown,
  },
];

export function parseModel(id: string): Model | undefined {
  const normalized = id
    .replace(/[@:].*$/u, "")
    .replaceAll(".", "-")
    .replace(DROPPED_SUFFIXES, "");
  const { name, major, minor = "0" } = MODEL_ID.exec(normalized)?.groups ?? {};
  if (name === undefined) return undefined;
  return { id: normalized, name, major: Number(major), minor: Number(minor) };
}

export function parseModels(ids: readonly string[]): Model[] {
  const models = ids.map(parseModel).filter((model) => model !== undefined);
  return [...new Map(models.map((model) => [model.id, model])).values()].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
}

function readModels({ source, download }: Reading): { models: Model[]; failure?: string } {
  if ("failure" in download) return { models: [], failure: download.failure };
  let ids: string[] = [];
  try {
    ids = source.listIds(download.text);
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
  }
  const models = parseModels(ids);
  return models.length > 0 ? { models } : { models, failure: "no model ID found" };
}

export function compareSources(readings: readonly Reading[]) {
  const results = readings.map((reading) => ({ ...reading, ...readModels(reading) }));
  const listedBy = (isSource: (source: Source) => boolean) =>
    parseModels(
      results
        .filter(({ source }) => isSource(source))
        .flatMap(({ models }) => models.map(({ id }) => id)),
    );
  const available = new Set(
    listedBy(({ provesAvailability }) => provesAvailability).map(({ id }) => id),
  );
  const inSdks = listedBy(({ provesAvailability }) => !provesAvailability);
  return {
    released: inSdks.filter(({ id }) => available.has(id)),
    sdkOnly: inSdks.filter(({ id }) => !available.has(id)),
    failures: results.flatMap(({ source, failure }) =>
      failure === undefined ? [] : [`${source.name}: ${failure}`],
    ),
  };
}
