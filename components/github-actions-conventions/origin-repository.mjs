import { spawnSync } from "node:child_process";
import process from "node:process";

const REMOTE_OWNER_AND_NAME = /[/:]([^/:]+\/[^/:]+?)(?:\.git)?\/?$/u;

export function originRepository(root) {
  const { status, stdout } = spawnSync("git", ["-C", root, "remote", "get-url", "origin"], {
    encoding: "utf8",
    env: { ...process.env, GIT_DIR: undefined },
  });
  return status === 0 ? (REMOTE_OWNER_AND_NAME.exec(stdout.trim())?.[1] ?? "") : "";
}
