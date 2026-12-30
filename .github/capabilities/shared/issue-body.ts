import contract from "../../../components/issue-body-contract/contract.json" with { type: "json" };

export type Section = keyof typeof contract.sections;

export function heading(section: Section): string {
  return contract.sections[section].heading;
}

// Writes the sections of a bug in the order of the contract.
export function renderBugBody(marker: string, content: Partial<Record<Section, string>>): string {
  const order = contract.types.bug.sections as Section[];
  const unknown = (Object.keys(content) as Section[]).filter((key) => !order.includes(key));
  if (unknown.length > 0) throw new Error(`a bug has no section ${unknown.join(", ")}`);
  const level = "#".repeat(contract.headingLevels[0] as number);
  const sections = order.flatMap((key) =>
    content[key] === undefined ? [] : [`${level} ${heading(key)}\n\n${content[key]}`],
  );
  return `${[marker, ...sections].join("\n\n")}\n`;
}
