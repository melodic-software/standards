import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const FILE_TOOLS = "Read,Edit,Write,Glob,Grep";
const TIMEOUT_MS = 20 * 60 * 1000;
const PASSED_ON = ["CLAUDE_CODE_OAUTH_TOKEN", "HOME", "LANG", "PATH", "TMPDIR", "USER"];

function start(command, args, { cwd, input }) {
  const env = Object.fromEntries(
    PASSED_ON.filter((name) => process.env[name] !== undefined).map((name) => [
      name,
      process.env[name],
    ]),
  );
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env,
      timeout: TIMEOUT_MS,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output = [];
    const errors = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.stdin.on("error", () => {});
    child.once("error", (error) => resolve({ output: "", errors: error.message }));
    child.once("close", () =>
      resolve({
        output: Buffer.concat(output).toString("utf8"),
        errors: Buffer.concat(errors).toString("utf8"),
      }),
    );
    child.stdin.end(input);
  });
}

export function readReply({ output, errors }) {
  let reply;
  try {
    reply = JSON.parse(output);
  } catch {
    return { kind: "error", message: (errors || output || "no output").slice(0, 300) };
  }
  if (!reply.is_error && typeof reply.result === "string") {
    return { kind: "answer", text: reply.result, model: servedModel(reply.modelUsage) };
  }
  const message = String(reply.result ?? reply.subtype).slice(0, 300);
  const limited = reply.api_error_status === 429 || /\blimit\b/iu.test(message);
  return { kind: limited ? "limit" : "error", message };
}

function servedModel(usage = {}) {
  const [first] = Object.entries(usage).toSorted(([, a], [, b]) => b.outputTokens - a.outputTokens);
  return first?.[0] ?? "unknown";
}

function readFiles(root) {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => [path.relative(root, file), readFileSync(file, "utf8")]),
  );
}

function describeChanges(before, after) {
  const changed = Object.entries(after)
    .filter(([name, text]) => before[name] !== text)
    .map(([name, text]) => {
      const state = name in before ? "changed" : "new";
      return `--- ${state} file ${name}, full content after the work ---\n${text}`;
    });
  const deleted = Object.keys(before)
    .filter((name) => !(name in after))
    .map((name) => `--- deleted file ${name} ---`);
  return [...changed, ...deleted].join("\n") || "(none)";
}

/**
 * Starts Claude Code in a folder of its own whose random name says nothing about the variant.
 * `rules` is the only instruction text that the agent loads.
 */
export function createClaude({ model, command }) {
  return async function ask({ message, rules, files }) {
    const root = mkdtempSync(path.join(tmpdir(), "work-"));
    const cwd = path.join(root, "work");
    try {
      if (rules) writeFileSync(path.join(root, "CLAUDE.md"), rules);
      mkdirSync(cwd);
      for (const [name, text] of Object.entries(files ?? {})) {
        mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
        writeFileSync(path.join(cwd, name), text);
      }
      const args = [
        "-p",
        "--model",
        model,
        "--output-format",
        "json",
        "--setting-sources",
        "project",
      ];
      args.push("--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence");
      args.push("--tools", files ? FILE_TOOLS : "");
      if (files) args.push("--permission-mode", "acceptEdits", "--max-turns", "80");
      const reply = readReply(await start(command, args, { cwd, input: message }));
      if (reply.kind !== "answer" || !files) return reply;
      const changes = describeChanges(files, readFiles(cwd));
      return { ...reply, text: `CHANGED FILES\n${changes}\n\nFINAL MESSAGE\n${reply.text}` };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}
