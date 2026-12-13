#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HEADING = /^###\s+(.+?)\s*$/;
const AVOID = /^Avoid:\s*(.+?)\.?\s*$/;
const REQUIRED_HEADINGS = ["Lookup", "Terms", "Relationships", "Flagged ambiguities"];
export const DEFAULT_GLOSSARY_REL = "standards/process/automation-glossary.md";

export function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-");
}

function stripFencedCode(markdown) {
  return markdown.replace(/^```[\s\S]*?^```[ \t]*$/gm, "");
}

function stripInlineCode(text) {
  return text.replace(/`[^`\n]+`/g, "");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseGlossary(markdown) {
  const sections = markdown.split(/^##\s+/m);
  const termsSection = sections.find((section) => section.startsWith("Terms\n"));
  if (!termsSection) {
    throw new Error("automation-glossary.md is missing a `## Terms` section");
  }
  const entries = [];
  let current = null;
  for (const line of termsSection.split(/\r?\n/).slice(1)) {
    const headingMatch = HEADING.exec(line);
    if (headingMatch) {
      if (current) {
        entries.push(current);
      }
      current = {
        term: headingMatch[1],
        anchor: slugify(headingMatch[1]),
        definitionLines: [],
        avoid: [],
      };
      continue;
    }
    if (!current) {
      continue;
    }
    const avoidMatch = AVOID.exec(line);
    if (avoidMatch) {
      current.avoid.push(
        ...avoidMatch[1]
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      );
    } else if (line.trim() !== "") {
      current.definitionLines.push(line.trim());
    }
  }
  if (current) {
    entries.push(current);
  }
  return entries.map((entry) => ({
    term: entry.term,
    anchor: entry.anchor,
    definition: entry.definitionLines.join(" "),
    avoid: entry.avoid,
  }));
}

export function validateGlossary(markdown, glossaryRel = DEFAULT_GLOSSARY_REL) {
  const findings = [];
  for (const heading of REQUIRED_HEADINGS) {
    if (!new RegExp(`^## ${escapeRegExp(heading)}$`, "m").test(markdown)) {
      findings.push({
        file: glossaryRel,
        kind: "glossary-missing-section",
        message: `${glossaryRel} is missing required section "## ${heading}".`,
      });
    }
  }
  if (!markdown.includes("Glossary candidates")) {
    findings.push({
      file: glossaryRel,
      kind: "glossary-missing-candidates-rule",
      message: `${glossaryRel} must document the "Glossary candidates" PR-body rule for unattended runs.`,
    });
  }

  let entries = [];
  if (
    findings.every(
      (item) => item.kind !== "glossary-missing-section" || !item.message.includes("## Terms"),
    )
  ) {
    entries = parseGlossary(markdown);
    if (entries.length === 0) {
      findings.push({
        file: glossaryRel,
        kind: "glossary-empty",
        message: `${glossaryRel} defines no terms under "## Terms".`,
      });
    }
    const seenAnchors = new Set();
    for (const entry of entries) {
      if (seenAnchors.has(entry.anchor)) {
        findings.push({
          file: glossaryRel,
          kind: "glossary-duplicate-term",
          term: entry.term,
          message: `Duplicate glossary anchor "#${entry.anchor}" for term "${entry.term}".`,
        });
      }
      seenAnchors.add(entry.anchor);
      if (entry.definition.length === 0) {
        findings.push({
          file: glossaryRel,
          kind: "glossary-empty-definition",
          term: entry.term,
          message: `Glossary term "${entry.term}" is missing a definition.`,
        });
      } else {
        const sentences = entry.definition.split(/[.!?]+/).filter((part) => part.trim() !== "");
        if (sentences.length > 2) {
          findings.push({
            file: glossaryRel,
            kind: "glossary-definition-too-long",
            term: entry.term,
            message: `Glossary term "${entry.term}" exceeds the 2-sentence cap (${sentences.length} sentences).`,
          });
        }
      }
      if (entry.avoid.length === 0) {
        findings.push({
          file: glossaryRel,
          kind: "glossary-missing-avoid",
          term: entry.term,
          message: `Glossary term "${entry.term}" must list rejected synonyms on an "Avoid:" line.`,
        });
      }
    }
  }

  return { entries, findings };
}

export function checkFirstMentions(markdown, entries, glossaryFile = "automation-glossary.md") {
  const cleaned = stripInlineCode(stripFencedCode(markdown));
  const findings = [];
  for (const entry of entries) {
    const escapedTerm = escapeRegExp(entry.term);
    const mentionPattern = new RegExp(`\\b${escapedTerm}\\b`, "i");
    const mentionMatch = mentionPattern.exec(cleaned);
    if (mentionMatch) {
      const linkPattern = new RegExp(
        `\\[[^\\]]*${escapedTerm}[^\\]]*\\]\\([^)]*${escapeRegExp(glossaryFile)}#${escapeRegExp(entry.anchor)}\\)`,
        "i",
      );
      const linkMatch = linkPattern.exec(cleaned);
      if (!linkMatch || linkMatch.index > mentionMatch.index) {
        findings.push({
          kind: "unlinked-first-mention",
          term: entry.term,
          message: `First mention of "${entry.term}" must link to ${glossaryFile}#${entry.anchor}`,
        });
      }
    }
    for (const synonym of entry.avoid) {
      const synonymPattern = new RegExp(`\\b${escapeRegExp(synonym)}\\b`, "i");
      if (synonymPattern.test(cleaned)) {
        findings.push({
          kind: "rejected-synonym",
          term: entry.term,
          synonym,
          message: `Avoid "${synonym}"; use canonical term "${entry.term}" (${glossaryFile}#${entry.anchor})`,
        });
      }
    }
  }
  return findings;
}

export async function lintGlossaryDocs({ root, glossaryPath, files = [] }) {
  const resolvedRoot = path.resolve(root);
  const resolvedGlossary = path.resolve(resolvedRoot, glossaryPath);
  const glossaryRel = path.relative(resolvedRoot, resolvedGlossary).split(path.sep).join("/");
  const glossaryMarkdown = await readFile(resolvedGlossary, "utf8");
  const { entries, findings } = validateGlossary(glossaryMarkdown, glossaryRel);
  const glossaryFile = path.basename(resolvedGlossary);

  let filesChecked = 0;
  for (const target of files) {
    const resolvedTarget = path.resolve(resolvedRoot, target);
    if (resolvedTarget === resolvedGlossary) {
      continue;
    }
    const rel = path.relative(resolvedRoot, resolvedTarget).split(path.sep).join("/");
    const content = await readFile(resolvedTarget, "utf8");
    filesChecked += 1;
    for (const item of checkFirstMentions(content, entries, glossaryFile)) {
      findings.push({ file: rel, ...item });
    }
  }

  return { entries, filesChecked, findings };
}

export function parseArguments(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { default: ".", type: "string" },
      glossary: { default: DEFAULT_GLOSSARY_REL, type: "string" },
      mode: { default: "enforcing", type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  if (!["enforcing", "advisory"].includes(values.mode)) {
    throw new Error(`--mode must be enforcing or advisory, got ${values.mode}`);
  }
  if (values.root.trim().length === 0) {
    throw new Error("--root must be a non-empty path");
  }
  if (values.glossary.trim().length === 0) {
    throw new Error("--glossary must be a non-empty path");
  }
  return {
    root: path.resolve(values.root),
    glossaryPath: values.glossary,
    files: positionals,
    mode: values.mode,
    json: values.json,
  };
}

async function main() {
  try {
    const { root, glossaryPath, files, mode, json } = parseArguments(process.argv.slice(2));
    const { entries, filesChecked, findings } = await lintGlossaryDocs({
      root,
      glossaryPath,
      files,
    });
    if (json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: findings.length === 0 || mode === "advisory",
            mode,
            termsCount: entries.length,
            filesChecked,
            findings,
          },
          null,
          2,
        )}\n`,
      );
    } else if (findings.length === 0) {
      process.stdout.write(
        `automation-glossary (${mode}): ${entries.length} term(s) valid, ${filesChecked} doc(s) checked, 0 findings.\n`,
      );
    } else {
      for (const item of findings) {
        process.stderr.write(`${item.file}: ${item.kind}: ${item.message}\n`);
      }
    }
    if (findings.length > 0 && mode === "enforcing") {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`automation-glossary: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
