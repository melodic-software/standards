import { type Model, parseModels } from "./detect-models.ts";

interface WorkflowIssue {
  readonly number: number;
  readonly isOpen: boolean;
  readonly models: readonly Model[];
  readonly hasActionRequired: boolean;
}

export interface Change {
  readonly openIssue: number | undefined;
  readonly added: readonly Model[];
  readonly current: readonly Model[];
  readonly superseded: readonly Model[];
  readonly needsActionRequired: boolean;
}

const BASELINE_IDS =
  // literal-ban: allow model-version false-positive: the versions that were known when this workflow started, not a choice of model
  "claude-fable-5-2 claude-haiku-5-5 claude-mythos-5-2 claude-opus-5-6 claude-sonnet-5-6";

const BASELINE = parseModels(BASELINE_IDS.split(" "));

const isNewer = (model: Model, other: Model | undefined): boolean =>
  other === undefined || (model.major - other.major || model.minor - other.minor) > 0;

function highestByName(models: readonly Model[]): Map<string, Model> {
  const highest = new Map<string, Model>();
  for (const model of models) {
    if (isNewer(model, highest.get(model.name))) highest.set(model.name, model);
  }
  return highest;
}

export function decideChange(
  released: readonly Model[],
  issues: readonly WorkflowIssue[],
): Change | undefined {
  const known = highestByName([...BASELINE, ...issues.flatMap(({ models }) => models)]);
  const added = released.filter((model) => isNewer(model, known.get(model.name)));
  const open = issues.find(({ isOpen }) => isOpen);
  if (added.length === 0 && (open === undefined || open.hasActionRequired)) return undefined;
  const models = [...(open?.models ?? []), ...added];
  const current = [...highestByName(models).values()];
  return {
    openIssue: open?.number,
    added,
    current,
    superseded: models.filter((model) => !current.includes(model)),
    needsActionRequired: !open?.hasActionRequired,
  };
}
