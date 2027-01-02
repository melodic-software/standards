const VERBOSITY = { concise: "low", standard: "medium" };

export function render({ answerLength, memoryAcrossSessions }) {
  return {
    "codex.toml": [
      `model_verbosity = ${JSON.stringify(VERBOSITY[answerLength])}`,
      "",
      "[features]",
      `memories = ${memoryAcrossSessions}`,
      "",
    ].join("\n"),
  };
}
