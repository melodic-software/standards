export const NEEDS_HUMAN_LABEL = "needs-human";
export const HOLD_LABELS = Object.freeze([NEEDS_HUMAN_LABEL, "do-not-merge"]);

export const EXPLORE_LABEL = "needs-exploration";
export const RESEARCH_LABEL = "needs-research";
export const IMPLEMENT_LABEL = "run:implement";
export const COMMAND_LABELS = Object.freeze([EXPLORE_LABEL, RESEARCH_LABEL]);

export function changedLabelIsOneOf(labels) {
  return labels.map((label) => `github.event.label.name == '${label}'`).join(" || ");
}
