const HEADING = /^###\s+(.+?)\s*$/;
const AVOID = /^Avoid:\s*(.+?)\.?\s*$/;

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
    throw new Error("factory-glossary.md is missing a `## Terms` section");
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

export function checkFirstMentions(markdown, entries, glossaryFile = "factory-glossary.md") {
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
