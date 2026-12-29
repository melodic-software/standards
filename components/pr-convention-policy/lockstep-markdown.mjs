import { DriftError } from "./lockstep-constants.mjs";

function runLength(text, character, start = 0) {
  let end = start;
  while (text[end] === character) end += 1;
  return end - start;
}

function hasClosingRun(line, start, ticks) {
  return (line.slice(start).match(/`+/g) ?? []).some((run) => run.length === ticks);
}

function readFenceMarker(line) {
  const indent = /^ */.exec(line)[0].length;
  const rest = line.slice(indent);
  const [character] = rest;
  const length = character === "`" || character === "~" ? runLength(rest, character) : 0;
  return indent <= 3 && length >= 3 ? { character, length, info: rest.slice(length) } : undefined;
}

function isBlockCodeLine(line, state) {
  const marker = readFenceMarker(line);
  if (state.fence) {
    const closesFence =
      marker?.character === state.fence.character &&
      marker.length >= state.fence.length &&
      /^[ \t]*$/.test(marker.info);
    if (closesFence) state.fence = undefined;
    return true;
  }
  if (marker && !(marker.character === "`" && marker.info.includes("`"))) {
    state.fence = marker;
    return true;
  }
  return line.startsWith("    ") || line.startsWith("\t");
}

function maskInlineCode(line) {
  let rendered = "";
  let scan = "";
  let position = 0;
  let inlineTicks = 0;
  while (position < line.length) {
    const ticks = runLength(line, "`", position);
    const stop = position + Math.max(ticks, 1);
    const wasInline = inlineTicks !== 0;
    if (ticks > 0 && !wasInline && hasClosingRun(line, stop, ticks)) {
      inlineTicks = ticks;
    } else if (inlineTicks === ticks) {
      inlineTicks = 0;
    }
    const text = line.slice(position, stop);
    const isLiteral = !wasInline && inlineTicks === 0;
    if (isLiteral) rendered += text;
    scan += isLiteral ? text : " ".repeat(text.length);
    position = stop;
  }
  return { rendered, scan };
}

export function maskCode(text) {
  const state = { fence: undefined };
  let commentOpen = false;
  return text
    .split("\n")
    .map((raw) => {
      const line = raw.replace(/\r$/, "");
      if (!commentOpen && isBlockCodeLine(line, state)) return "";
      const { rendered, scan } = maskInlineCode(line);
      const lastOpen = scan.lastIndexOf("<!--");
      const lastClose = line.lastIndexOf("-->");
      if (lastOpen !== lastClose) commentOpen = lastOpen > lastClose;
      return rendered;
    })
    .join("\n");
}

export function assertMentionsAnyRendered(text, terms, location) {
  const rendered = maskCode(text);
  if (!terms.some((term) => rendered.includes(term))) {
    throw new DriftError(
      `${location}: mentions none of the following outside an inline code span or code block: ${terms.join(", ")}`,
    );
  }
}
