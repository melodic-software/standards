const VERBOSITY = { concise: "low", standard: "medium" };

const canBeRefused = ({ command, argument }) => command.length === 1 && !argument;
const refuse = ({ command, reason }) =>
  [
    "prefix_rule(",
    `    pattern = ${JSON.stringify(command)},`,
    '    decision = "forbidden",',
    ...(reason ? [`    justification = ${JSON.stringify(reason)},`] : []),
    ")",
    "",
  ].join("\n");
const describe = ({ command, argument }) => [...command, ...(argument ? [argument] : [])].join(" ");

export function render({ answerLength, memoryAcrossSessions, refusedCommands }) {
  const notEnforced = refusedCommands.filter((entry) => !canBeRefused(entry)).map(describe);
  return {
    "codex.toml": [
      `model_verbosity = ${JSON.stringify(VERBOSITY[answerLength])}`,
      "",
      "[features]",
      `memories = ${memoryAcrossSessions}`,
      "",
    ].join("\n"),
    "codex.rules": refusedCommands.filter(canBeRefused).map(refuse).join("\n"),
    "codex-not-enforced.json": `${JSON.stringify(notEnforced, null, 2)}\n`,
  };
}
