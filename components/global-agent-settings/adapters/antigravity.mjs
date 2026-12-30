// Rules match the first words of a command only: https://antigravity.google/docs/permissions
const refuse = ({ command, flag }) => `command(${[...command, ...(flag ? [flag] : [])].join(" ")})`;

export function render({ refusedCommands }) {
  const settings = { permissions: { deny: refusedCommands.map(refuse) } };
  return { "antigravity.json": `${JSON.stringify(settings, null, 2)}\n` };
}
