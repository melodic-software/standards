import { readFileSync } from "node:fs";
import path from "node:path";

type Section =
  | "goal"
  | "acceptance-criteria"
  | "constraints"
  | "context"
  | "expected-behavior"
  | "actual-behavior"
  | "steps-to-reproduce";

interface Contract {
  readonly headingLevels: readonly number[];
  readonly sections: Readonly<Record<Section, { heading: string; requiredFrom: string }>>;
  readonly types: { readonly bug: { readonly sections: readonly Section[] } };
}

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

export const contract = JSON.parse(
  readFileSync(path.join(REPO_ROOT, "components/issue-body-contract/contract.json"), "utf8"),
) as Contract;

export function heading(section: Section): string {
  return contract.sections[section].heading;
}

export function renderBugBody(marker: string, content: Partial<Record<Section, string>>): string {
  const order = contract.types.bug.sections;
  const unknown = (Object.keys(content) as Section[]).filter((key) => !order.includes(key));
  if (unknown.length > 0) throw new Error(`a bug has no section ${unknown.join(", ")}`);
  const level = "#".repeat(contract.headingLevels[0] as number);
  const sections = order.flatMap((key) =>
    content[key] === undefined ? [] : [`${level} ${heading(key)}\n\n${content[key]}`],
  );
  return `${[marker, ...sections].join("\n\n")}\n`;
}
