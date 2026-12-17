import { execFileSync } from "node:child_process";
import process from "node:process";

const TS_VERSIONS = ["5.9.3", "6.0.3", "7.0.2"] as const;
const BIOME_VERSION = process.env.BIOME_VERSION || "2.6.11";
const TYPESCRIPT_VERSION = process.env.TYPESCRIPT_VERSION || "6.0.3";

function run(cmd: string, args: readonly string[]): void {
  execFileSync(cmd, [...args], { stdio: "inherit" });
}

for (const version of TS_VERSIONS) {
  run("npm", ["install", "--global", `typescript@${version}`]);
  const actual = execFileSync("tsc", ["--version"], { encoding: "utf8" }).trim();
  if (actual !== `Version ${version}`) {
    throw new Error(`Expected tsc Version ${version}, got '${actual}'`);
  }
  run("bash", ["harness/shell/run-tests.sh", "components/tsconfig/tsconfig.test.sh"]);
}

run("npm", [
  "install",
  "--global",
  `@biomejs/biome@${BIOME_VERSION}`,
  `typescript@${TYPESCRIPT_VERSION}`,
]);
run("biome", ["--version"]);
run("tsc", ["--version"]);
run("bash", ["harness/shell/run-tests.sh", "components/biome/biome.test.sh"]);
run("bash", ["harness/shell/run-tests.sh", "components/tsconfig/tsconfig.test.sh"]);
