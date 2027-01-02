export const commandPatterns = ({ command, argument }) => {
  if (argument) return [`${[...command, argument].join(" *")}*`];
  const [program, ...words] = command;
  return [`${command.join(" ")}*`, `${program} -* ${words.join(" ")}*`];
};
