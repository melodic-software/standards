import { scanConfigSuppressions } from "./lib/suppression-configs.mjs";
import { scanInlineSuppressions } from "./lib/suppression-scanner.mjs";

export const LINK = "https://example.com/issues/1";
export const CONFIG_REASON = `outside-limit: another tool owns it: ${LINK}`;

const summarize = ({ line, tool, rule, scope, isExplained }) =>
  `${String(line)} ${tool} ${rule || "-"}${scope ? ` in ${scope}` : ""}${isExplained ? " explained" : ""}`;

export const summarizeInline = (file, ...lines) =>
  scanInlineSuppressions(file, `${lines.join("\n")}\n`).map(summarize);

export const summarizeConfig = (file, ...lines) =>
  scanConfigSuppressions(file, `${lines.join("\n")}\n`).map(summarize);
