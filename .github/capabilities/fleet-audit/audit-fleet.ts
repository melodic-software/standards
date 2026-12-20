import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

function writeOutput(key: string, value: string): void {
  const out = process.env.GITHUB_OUTPUT;
  const line = `${key}=${value}\n`;
  if (out) fs.appendFileSync(out, line, "utf8");
  else process.stdout.write(line);
}

function appendSummary(markdown: string): void {
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, "utf8");
  }
}

function collectRepositories(): void {
  const publicToken = process.env.PUBLIC_TOKEN || "";
  const appToken = process.env.APP_TOKEN || "";
  const pubRaw = execFileSync(
    "gh",
    [
      "api",
      "--paginate",
      "orgs/melodic-software/repos?type=public&per_page=100",
      "--jq",
      '.[] | select(.archived | not) | {name, sandbox: (any(.topics[]?; . == "sandbox"))}',
    ],
    { encoding: "utf8", env: { ...process.env, GH_TOKEN: publicToken } },
  );
  const instRaw = execFileSync(
    "gh",
    [
      "api",
      "--paginate",
      "installation/repositories?per_page=100",
      "--jq",
      '.repositories[] | select(.archived | not) | {name, private, sandbox: (any(.topics[]?; . == "sandbox"))}',
    ],
    { encoding: "utf8", env: { ...process.env, GH_TOKEN: appToken } },
  );
  const parseLines = <T>(raw: string): T[] =>
    raw
      .split(/\r?\n/u)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as T);
  const pub = parseLines<{ name: string; sandbox: boolean }>(pubRaw);
  const inst = parseLines<{ name: string; private: boolean; sandbox: boolean }>(instRaw);
  const installedNames = new Set(inst.map((r) => r.name));
  const repos = [
    ...pub.map((r) => ({
      repository: r.name,
      private: false,
      sandbox: r.sandbox,
      installed: installedNames.has(r.name),
    })),
    ...inst
      .filter((r) => r.private)
      .map((r) => ({
        repository: r.name,
        private: true,
        sandbox: r.sandbox,
        installed: true,
      })),
  ];
  const pubCount = repos.filter((r) => !r.private).length;
  const privCount = repos.filter((r) => r.private).length;
  process.stdout.write(
    `Public repositories: ${String(pubCount)}; private installation repositories: ${String(privCount)}\n`,
  );
  writeOutput("repositories", JSON.stringify(repos));
}

function hasZizmorInputs(dir: string): boolean {
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || !fs.existsSync(current)) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (
        /^(?:action|dependabot)\.ya?ml$/u.test(entry.name) ||
        (full.includes(`${path.sep}workflows${path.sep}`) && /\.ya?ml$/u.test(entry.name))
      ) {
        return true;
      }
    }
  }
  return false;
}

function cloneTarget(): void {
  const repo = process.env.REPOSITORY || "";
  const dest = path.join(process.env.RUNNER_TEMP || "/tmp", "repos", repo);
  execFileSync(
    "gh",
    [
      "repo",
      "clone",
      `melodic-software/${repo}`,
      dest,
      "--",
      "--depth",
      "1",
      "--sparse",
      "--quiet",
    ],
    { stdio: "inherit" },
  );
  const hasHead =
    spawnSync("git", ["-C", dest, "rev-parse", "-q", "--verify", "HEAD"], {
      stdio: "ignore",
    }).status === 0;
  if (hasHead) {
    execFileSync("git", ["-C", dest, "sparse-checkout", "add", ".github"], {
      stdio: "inherit",
    });
  }
  writeOutput("dir", dest);
  const paths: string[] = [];
  for (const candidate of [path.join(dest, "action.yml"), path.join(dest, "action.yaml")]) {
    if (fs.existsSync(candidate)) paths.push(candidate);
  }
  if (hasZizmorInputs(path.join(dest, ".github"))) {
    paths.push(path.join(dest, ".github"));
  }
  writeOutput("paths", paths.join(" "));
}

const ZIZMOR_OVERLAY_CANDIDATES = [
  path.join(".github", "zizmor.yaml"),
  path.join(".github", "zizmor.yml"),
  "zizmor.yaml",
  "zizmor.yml",
] as const;

const BASE_RULE_PATTERN = /^ {2}(?:unpinned-uses|dependabot-cooldown):/mu;

function findZizmorOverlay(targetDir: string): string | null {
  for (const rel of ZIZMOR_OVERLAY_CANDIDATES) {
    const candidate = path.join(targetDir, rel);
    if (!fs.existsSync(candidate)) continue;
    const text = fs.readFileSync(candidate, "utf8");
    if (BASE_RULE_PATTERN.test(text)) {
      const localOverlay = path.join(targetDir, ".github", "zizmor-local.yaml");
      return fs.existsSync(localOverlay) ? localOverlay : candidate;
    }
    return candidate;
  }
  return null;
}

function resolveZizmorConfig(): void {
  const targetDir = process.env.TARGET_DIR || "";
  const overlay = findZizmorOverlay(targetDir);
  if (overlay === null) {
    writeOutput("config", ".github/zizmor.yaml");
    return;
  }
  const merged = path.join(process.env.RUNNER_TEMP || "/tmp", "zizmor-merged.yaml");
  execFileSync(
    "node",
    [
      "components/zizmor/merge-config.mjs",
      "--base",
      ".github/zizmor.yaml",
      "--overlay",
      overlay,
      "--allow-full-config",
      "--output",
      merged,
    ],
    { stdio: "inherit" },
  );
  writeOutput("config", merged);
}

function runPinSweep(): number {
  const dir = process.env.DIR || "";
  const res = spawnSync(
    "bash",
    ["components/zizmor/sweep.sh", "--config", ".github/zizmor.yaml", dir],
    { encoding: "utf8" },
  );
  const output = res.stdout ?? "";
  process.stdout.write(output);
  const rc = res.status ?? 2;
  const relevant = output.split(/\r?\n/u).filter((l) => /^(?:UNPINNED|NO-INPUTS): /u.test(l));
  appendSummary(
    `## Action pin sweep\n\n\`\`\`text\n${relevant.length > 0 ? relevant.join("\n") : "No unpinned refs."}\n\`\`\`\n`,
  );
  for (const line of output.split(/\r?\n/u).filter((l) => l.startsWith("UNPINNED: "))) {
    process.stdout.write(`::error::${line} (see components/zizmor/README.md)\n`);
  }
  writeOutput("status", String(rc));
  return rc;
}

function checkReviewRules(): number {
  const dir = process.env.DIR || "";
  const repo = process.env.REPOSITORY || "";
  const res = spawnSync(
    "bash",
    ["components/code-review-rules/code-review-rules.sh", "file", "--root", dir],
    { encoding: "utf8" },
  );
  const output = res.stdout ?? "";
  process.stdout.write(output);
  const rc = res.status ?? 2;
  if (rc === 1) {
    for (const line of output.split(/\r?\n/u).filter((l) => l.startsWith("MISSING: "))) {
      process.stdout.write(
        `::error::${line.replaceAll(dir, repo)} (see components/code-review-rules/README.md)\n`,
      );
    }
  }
  return rc;
}

function selectFlagged(): void {
  const token = process.env.GH_TOKEN || "";
  const repos = JSON.parse(process.env.REPOSITORIES || "[]") as {
    repository: string;
    installed: boolean;
    private: boolean;
    sandbox: boolean;
  }[];
  const byJob = new Map(repos.map((r) => [`Audit (${r.repository})`, r]));
  const endpoint = `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/attempts/${process.env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
  const raw = execFileSync("gh", ["api", "--paginate", endpoint, "--jq", ".jobs[]"], {
    encoding: "utf8",
    env: { ...process.env, GH_TOKEN: token },
  });
  const jobs = raw
    .split(/\r?\n/u)
    .filter((l) => l.trim().length > 0)
    .map(
      (l) =>
        JSON.parse(l) as {
          name: string;
          conclusion: string;
          html_url: string;
          steps: { name: string; conclusion: string }[];
        },
    );
  const flagged = [];
  for (const job of jobs) {
    const entry = byJob.get(job.name);
    if (!entry || job.conclusion !== "failure") continue;
    const failed = (job.steps ?? [])
      .filter(
        (s) =>
          s.conclusion === "failure" &&
          (s.name === "Audit with zizmor" || s.name === "Check action pins"),
      )
      .map((s) => s.name);
    if (failed.length === 0) continue;
    if (!entry.installed) {
      process.stdout.write(
        `::error::${entry.repository} failed the audit but is outside the standards-sync App installation, so no issue is filed: ${job.html_url}\n`,
      );
      continue;
    }
    flagged.push({ ...entry, url: job.html_url, failed });
  }
  writeOutput("flagged", JSON.stringify(flagged));
  writeOutput("repositories", flagged.map((f) => f.repository).join(","));
}

const cmd = process.argv[2] ?? "";
if (cmd === "collect") collectRepositories();
else if (cmd === "clone-target") cloneTarget();
else if (cmd === "resolve-zizmor-config") resolveZizmorConfig();
else if (cmd === "pin-sweep") process.exitCode = runPinSweep();
else if (cmd === "review-rules") process.exitCode = checkReviewRules();
else if (cmd === "select-flagged") selectFlagged();
else throw new Error(`Unknown audit-fleet subcommand '${cmd}'`);
