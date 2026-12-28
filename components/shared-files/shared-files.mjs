import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import process from "node:process";

// Why: this copied file only starts the tool, see https://github.com/melodic-software/standards/blob/main/components/shared-files/README.md
process.once("uncaughtException", ({ message }) => {
  console.error(message);
  process.exit(1);
});
const root = import.meta.dirname;
const { tool } = JSON.parse(readFileSync(path.join(root, "shared-files.json"), "utf8"));
const sources = path.join(root, ".shared-files", ".tool", "source");
const unfinished = path.join(root, ".shared-files", ".tool", "unfinished");
const store = path.join(sources, tool.commit);
const FETCH_TIMEOUT_MS = 5 * 60 * 1000;
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const git = (folder, ...args) =>
  execFileSync("git", [`--git-dir=${folder}`, ...args], {
    encoding: "utf8",
    env,
    stdio: "pipe",
    timeout: FETCH_TIMEOUT_MS,
  });

if (!existsSync(store)) {
  for (const folder of [sources, unfinished]) mkdirSync(folder, { recursive: true });
  const fetched = mkdtempSync(path.join(unfinished, "tool-"));
  git(fetched, "init", "--quiet", "--template=");
  git(fetched, "fetch", "--quiet", "--depth=1", tool.repository, tool.commit);
  try {
    renameSync(fetched, store);
  } catch (error) {
    if (!existsSync(store)) throw error;
  }
}
const source = git(store, "show", `${tool.commit}:${tool.path}`);
const { run } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
process.exitCode = run(root, process.argv.slice(2));
