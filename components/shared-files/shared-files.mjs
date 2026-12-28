import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

// Why: this copied file only starts the tool, see https://github.com/melodic-software/standards/blob/main/components/shared-files/README.md
process.once("uncaughtException", ({ message }) => {
  console.error(message);
  process.exit(1);
});
const root = import.meta.dirname;
const { tool } = JSON.parse(readFileSync(path.join(root, "shared-files.json"), "utf8"));
const store = path.join(root, ".shared-files", ".tool", "source");
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
const git = (...args) =>
  execFileSync("git", [`--git-dir=${store}`, ...args], { encoding: "utf8", env, stdio: "pipe" });
const readTool = () => git("show", `${tool.commit}:${tool.path}`);

let source;
try {
  source = readTool();
} catch {
  mkdirSync(store, { recursive: true });
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth=1", tool.repository, tool.commit);
  source = readTool();
}
const { run } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
process.exitCode = run(root, process.argv.slice(2));
