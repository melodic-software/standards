// Rules match the first words of a command only: https://antigravity.google/docs/permissions
// An option can be one of them. Any other argument needs a pattern, so its rule would never match.
const canBeRefused = ({ argument }) => !argument || argument.startsWith("--");
const refuse = ({ command, argument }) =>
  `command(${[...command, ...(argument ? [argument] : [])].join(" ")})`;

export function render({ refusedCommands }) {
  const settings = { permissions: { deny: refusedCommands.filter(canBeRefused).map(refuse) } };
  return { "antigravity.json": `${JSON.stringify(settings, null, 2)}\n` };
}
