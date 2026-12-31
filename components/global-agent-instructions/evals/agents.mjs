import { createClaude } from "./claude.mjs";

const AGENTS = {
  "claude-code": { create: createClaude, command: "claude", model: "opus" },
};

/** `command` and `model` replace the defaults of the agent. An entry in AGENTS makes another tool testable. */
export function createAgent({ agent, command, model }) {
  if (!Object.hasOwn(AGENTS, agent)) {
    throw new Error(`Unknown agent ${agent}. Known: ${Object.keys(AGENTS).join(", ")}`);
  }
  const defaults = AGENTS[agent];
  return defaults.create({ command: command ?? defaults.command, model: model ?? defaults.model });
}

export const createGrader = (model) => createAgent({ agent: "claude-code", model });
