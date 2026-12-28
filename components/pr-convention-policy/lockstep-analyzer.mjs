import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DriftError } from "./lockstep-constants.mjs";

class AnalyzerToolError extends Error {
  constructor(message) {
    super(message);
    this.name = "AnalyzerToolError";
  }
}

const AWK = "gawk";
const SANDBOX_ENV = { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8" };
const MILLISECONDS_PER_SECOND = 1000;
const TIMEOUT_SECONDS = 30;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const RESET_SEPARATORS_THAT_SYMTAB_CANNOT = `
  RS = "\\n"
  ORS = "\\n"
  FS = " "
  OFS = " "
  SUBSEP = "\\034"
  OFMT = "%.6g"
  CONVFMT = "%.6g"
  IGNORECASE = 0`;

const RESET_TO_NEW_PROCESS_STATE = `
function batch_clear(items) { delete items }
BEGIN {
  split("ARGIND ARGV ENVIRON ERRNO FILENAME FNR FUNCTAB NF NR PROCINFO SYMTAB", batch_names, " ")
  for (batch_key in batch_names) batch_kept[batch_names[batch_key]]
  for (batch_key in SYMTAB)
    if (batch_key !~ /^batch_/ && !(batch_key in batch_kept) && typeof(SYMTAB[batch_key]) ~ /^(string|number|strnum|regexp)$/)
      batch_initial[batch_key] = SYMTAB[batch_key]
}
BEGINFILE {
  for (batch_key in SYMTAB) {
    if (batch_key ~ /^batch_/ || batch_key in batch_kept) continue
    batch_type = typeof(SYMTAB[batch_key])
    if (batch_type == "array") batch_clear(SYMTAB[batch_key])
    else if (batch_key in batch_initial) {
      if (SYMTAB[batch_key] != batch_initial[batch_key]) SYMTAB[batch_key] = batch_initial[batch_key]
    } else if (batch_type !~ /^(unassigned|untyped)$/) SYMTAB[batch_key] = batch_unset
  }${RESET_SEPARATORS_THAT_SYMTAB_CANNOT}
  $0 = ""
  NR = 0
}
`;

function batchProgram(program, endOfReport) {
  const perFile = program
    .replaceAll(/^BEGIN(?=\s*\{)/gm, "BEGINFILE")
    .replaceAll(/^END(?=\s*\{)/gm, "ENDFILE");
  return `${RESET_TO_NEW_PROCESS_STATE}\n${perFile}\nENDFILE { printf "\\n%s\\n", "${endOfReport}" }\n`;
}

function runAwk(args, cwd, env, location) {
  const result = spawnSync(AWK, args, {
    cwd,
    encoding: "utf8",
    env: { ...SANDBOX_ENV, ...env },
    timeout: TIMEOUT_SECONDS * MILLISECONDS_PER_SECOND,
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error?.code === "ETIMEDOUT") {
    throw new DriftError(
      `${location}: the analyzer did not finish within ${TIMEOUT_SECONDS}s on the sample bodies`,
    );
  }
  if (result.error?.code === "ENOENT") {
    throw new AnalyzerToolError(
      `${location}: behavioral lockstep needs \`${AWK}\` on PATH to run the analyzer; install it (the CI lane does)`,
    );
  }
  if (result.error) {
    throw new AnalyzerToolError(`${location}: the analyzer: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new DriftError(
      `${location}: the analyzer exited ${result.status ?? result.signal} on a sample body: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

export function analyzeBodies(program, bodies, env, location) {
  const directory = mkdtempSync(path.join(tmpdir(), "lockstep-analyzer-"));
  try {
    const files = bodies.map((_, index) => String(index));
    for (const [index, file] of files.entries()) {
      writeFileSync(path.join(directory, file), bodies[index]);
    }
    const endOfReport = randomUUID();
    const args = ["--sandbox", "--", batchProgram(program, endOfReport), ...files];
    const reports = runAwk(args, directory, env, location).split(`\n${endOfReport}\n`);
    const trailing = reports.pop();
    if (reports.length !== bodies.length || trailing !== "") {
      throw new DriftError(
        `${location}: the analyzer reported on ${reports.length} of ${bodies.length} sample bodies; it must report once for each body and never call \`exit\``,
      );
    }
    return reports.map((report) => report.split("\n"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
