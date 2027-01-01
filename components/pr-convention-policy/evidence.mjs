const fill = (text, values) =>
  text.replaceAll(/\{(\w+)\}/gu, (_, name) => values[name] ?? `{${name}}`);

export const evidenceGuidance = ({ guidance, places }, kind) => fill(guidance, places[kind]);

const REPOSITORY = "owner/repository";

function compileError(pattern) {
  try {
    new RegExp(pattern.replaceAll("{repository}", REPOSITORY), "u");
    return undefined;
  } catch (error) {
    return error.message;
  }
}

export function validateEvidence({ evidence, body }, contract) {
  const { pullRequest, issue } = evidence.places;
  const errors = [];
  if (!body.requiredSections.includes(pullRequest.section)) {
    errors.push(
      `policy.json evidence.places.pullRequest.section "${pullRequest.section}" is not in body.requiredSections`,
    );
  }
  if (!Object.hasOwn(contract.sections, issue.section)) {
    errors.push(
      `policy.json evidence.places.issue.section "${issue.section}" is not a section of contract.json`,
    );
  }
  for (const kind of Object.keys(evidence.places)) {
    const [unknown] = /\{\w+\}/u.exec(evidenceGuidance(evidence, kind)) ?? [];
    if (unknown) {
      errors.push(`policy.json evidence.guidance names ${unknown}, which places.${kind} lacks`);
    }
  }
  for (const pattern of evidence.wrongPlaces.flatMap(({ patterns }) => patterns ?? [])) {
    const problem = compileError(pattern);
    if (problem) errors.push(`policy.json evidence.wrongPlaces: ${problem}`);
  }
  return errors;
}
