import { readFileSync } from "node:fs";
import path from "node:path";

export interface ContentState {
  readonly id: string;
  readonly text: string;
  readonly meaning: string;
  readonly isAnswer: boolean;
}

export const POLICY_PATH: string = path.join(import.meta.dirname, "policy.json");

let committedStates: readonly ContentState[] | undefined;

export function loadStates(): readonly ContentState[] {
  committedStates ??= (
    JSON.parse(readFileSync(POLICY_PATH, "utf8")) as { readonly states: readonly ContentState[] }
  ).states;
  return committedStates;
}

export function stateText(id: string, states: readonly ContentState[] = loadStates()): string {
  const state = states.find((candidate) => candidate.id === id);
  if (state === undefined) {
    throw new Error(`Unknown state id "${id}"`);
  }
  return state.text;
}

export function missingTexts(states: readonly ContentState[]): readonly string[] {
  return states.filter(({ isAnswer }) => !isAnswer).map(({ text }) => text);
}
