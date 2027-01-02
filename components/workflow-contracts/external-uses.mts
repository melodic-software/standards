import fs from "node:fs";
import path from "node:path";

import { parse } from "yaml";

import { flatSteps } from "./slices/action-calls.mjs";

export interface ExternalUse {
  readonly owner: string;
  readonly repo: string;
  readonly path: string;
  readonly ref: string;
}

const EXTERNAL_USE =
  /^(?<owner>[\w-]+)\/(?<repo>[\w.-]+)(?:\/(?<path>(?!\.{1,2}(?:\/|@))[\w.-]+(?:\/(?!\.{1,2}(?:\/|@))[\w.-]+)*))?@(?<ref>\S+)$/u;
const LOCAL_OR_IMAGE = /^(?:\.\/|\$\/|docker:\/\/)/u;

interface Step {
  readonly uses?: unknown;
}

interface WorkflowOrAction {
  readonly jobs?: Readonly<Record<string, (Step & { readonly steps?: unknown }) | null>>;
  readonly runs?: { readonly steps?: unknown };
}

function listUses(file: WorkflowOrAction | null): string[] {
  const jobs = Object.values(file?.jobs ?? {});
  const steps = [...jobs, file?.runs].flatMap((holder): Step[] => flatSteps(holder?.steps));
  return [...jobs, ...steps]
    .map((item) => item?.uses)
    .filter((uses) => typeof uses === "string")
    .map((uses) => uses.trim());
}

function parseExternalUse(text: string): ExternalUse {
  const { owner, repo, path: folder = "", ref } = EXTERNAL_USE.exec(text)?.groups ?? {};
  if (!owner || !repo || !ref) throw new Error(`cannot read the reference 'uses: ${text}'`);
  return { owner, repo, path: folder, ref };
}

function listWorkflowsAndActions(root: string): string[] {
  const github = path.join(root, ".github");
  const nested = fs.existsSync(github) ? fs.readdirSync(github, { recursive: true }) : [];
  return [
    "action.yml",
    "action.yaml",
    ...nested.map((file) => path.join(".github", String(file))),
  ].filter(
    (file) =>
      (/^\.github[\\/]workflows[\\/][^\\/]+\.ya?ml$/u.test(file) ||
        /(?:^|[\\/])action\.ya?ml$/u.test(file)) &&
      fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isDirectory() === false,
  );
}

function readUses(root: string, file: string): string[] {
  const full = path.join(root, file);
  if (!fs.lstatSync(full).isFile()) throw new Error(`${file} must be a regular file`);
  try {
    return listUses(
      parse(fs.readFileSync(full, "utf8"), { prettyErrors: false }) as WorkflowOrAction | null,
    );
  } catch (error) {
    throw new Error(`${file} is not valid YAML: ${String(error)}`, { cause: error });
  }
}

export function listExternalUses(root: string): ExternalUse[] {
  const found = new Set(listWorkflowsAndActions(root).flatMap((file) => readUses(root, file)));
  return [...found]
    .filter((text) => !LOCAL_OR_IMAGE.test(text))
    .sort((left, right) => left.localeCompare(right))
    .map(parseExternalUse);
}
