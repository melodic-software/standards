import { commandPatterns } from "./command-patterns.mjs";

const isTable = (value) => typeof value === "object" && !Array.isArray(value);

const tomlValue = (value) =>
  Array.isArray(value)
    ? `[\n${value.map((item) => `  ${JSON.stringify(item)},\n`).join("")}]`
    : JSON.stringify(value);

function tomlTables(table, prefix = "") {
  return Object.entries(table).flatMap(([name, content]) => {
    const path = prefix ? `${prefix}.${name}` : name;
    const entries = Object.entries(content);
    const values = entries.filter(([, value]) => !isTable(value));
    const nested = Object.fromEntries(entries.filter(([, value]) => isTable(value)));
    const own = values.length
      ? [`[${path}]\n${values.map(([key, value]) => `${key} = ${tomlValue(value)}\n`).join("")}`]
      : [];
    return [...own, ...tomlTables(nested, path)];
  });
}

const blockInstruction = ({ command, argument }) =>
  argument
    ? `Block \`${command.join(" ")}\` with \`${argument}\`, whatever other arguments it has.`
    : `Block \`${command.join(" ")}\`, whatever other arguments it has.`;

export function render({ memoryAcrossSessions, native, unreadableFiles, refusedCommands }) {
  const settings = {
    ...native["grok-build"],
    memory: { enabled: memoryAcrossSessions },
    memory_v2: { enabled: memoryAcrossSessions },
    permission: {
      deny: [
        ...unreadableFiles.map((file) => `Read(**/${file})`),
        ...refusedCommands.flatMap(commandPatterns).map((pattern) => `Bash(${pattern})`),
      ],
    },
  };
  const desktop = { autoRun: { block_instructions: refusedCommands.map(blockInstruction) } };
  return {
    "grok-build.toml": tomlTables(settings).join("\n"),
    "grok-build-desktop.json": `${JSON.stringify(desktop, null, 2)}\n`,
  };
}
