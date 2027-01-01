const OUTPUT_STYLES = { concise: "Concise", standard: "default" };
const SHELLS = ["Bash", "PowerShell"];

// Rule syntax: https://code.claude.com/docs/en/permissions#permission-rule-syntax
const commandPatterns = ({ command, argument }) => {
  if (argument) return [`${[...command, argument].join(" *")}*`];
  const [program, ...words] = command;
  return [`${command.join(" ")}*`, `${program} -* ${words.join(" ")}*`];
};

export function render({ answerLength, memoryAcrossSessions, native, ...access }) {
  const { permissions, ...own } = native["claude-code"];
  const files = access.unreadableFiles.map((file) => `Read(//**/${file})`);
  const commands = access.refusedCommands
    .flatMap(commandPatterns)
    .flatMap((pattern) => SHELLS.map((shell) => `${shell}(${pattern})`));
  const settings = {
    ...own,
    outputStyle: OUTPUT_STYLES[answerLength],
    autoMemoryEnabled: memoryAcrossSessions,
    permissions: { ...permissions, deny: [...permissions.deny, ...files, ...commands] },
  };
  return { "claude-code.json": `${JSON.stringify(settings, null, 2)}\n` };
}
