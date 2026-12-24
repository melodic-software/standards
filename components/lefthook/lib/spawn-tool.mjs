import { spawnSync } from "node:child_process";
import process from "node:process";

const NOT_FOUND_STATUS = 127;
const RUN_LINES_AS_COMMAND =
  'set --; while IFS= read -r word; do set -- "$@" "$word"; done; "$@" </dev/null';

function runNpmLauncherWithUnexpandedWords(command, args, { stdio = "pipe", ...options }) {
  const words = [command.replaceAll("\\", "/"), ...args];
  return spawnSync("sh", ["-c", RUN_LINES_AS_COMMAND], {
    ...options,
    input: words.map((word) => `${word}\n`).join(""),
    stdio: ["pipe", stdio, stdio],
  });
}

export function spawnTool(command, args, options = {}, platform = process.platform) {
  const run = spawnSync(command, args, options);
  if (platform !== "win32" || run.error?.code !== "ENOENT") return run;
  const shellRun = runNpmLauncherWithUnexpandedWords(command, args, options);
  return shellRun.status === NOT_FOUND_STATUS ? run : shellRun;
}
