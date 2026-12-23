import { execFileSync } from "node:child_process";
import process from "node:process";

const BIOME_VERSION = process.env.BIOME_VERSION || "2.6.11";

function run(cmd: string, args: readonly string[]): void {
  execFileSync(cmd, [...args], { stdio: "inherit" });
}

run("npm", ["install", "--global", `@biomejs/biome@${BIOME_VERSION}`]);
run("biome", ["--version"]);
run("bash", ["harness/shell/run-tests.sh", "components/biome/biome.test.sh"]);
