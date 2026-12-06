import { DriftError } from "./lockstep-constants.mjs";

function runLength(text, character) {
  let n = 0;
  while (text[n] === character) n += 1;
  return n;
}

function hasClosingRun(line, start, ticks) {
  let column = start;
  while (column < line.length) {
    if (line[column] !== "`") {
      column += 1;
      continue;
    }
    let stop = column + 1;
    while (line[stop] === "`") stop += 1;
    if (stop - column === ticks) return true;
    column = stop;
  }
  return false;
}

export function maskCode(text) {
  let fenceChar = "";
  let fenceLength = 0;
  let commentOpen = false;
  return text
    .split("\n")
    .map((raw) => {
      const line = raw.replace(/\r$/, "");
      const blocksApply = !commentOpen;
      const indent = /^ */.exec(line)[0].length;
      const rest = line.slice(indent);
      const markerChar = rest[0];
      const markerRun = markerChar === "`" || markerChar === "~" ? runLength(rest, markerChar) : 0;
      const isMarker = indent <= 3 && markerRun >= 3;
      const info = isMarker ? rest.slice(markerRun) : "";

      if (blocksApply) {
        if (fenceChar !== "") {
          if (
            isMarker &&
            markerChar === fenceChar &&
            markerRun >= fenceLength &&
            /^[ \t]*$/.test(info)
          ) {
            fenceChar = "";
            fenceLength = 0;
          }
          return "";
        }
        if (isMarker && !(markerChar === "`" && info.includes("`"))) {
          fenceChar = markerChar;
          fenceLength = markerRun;
          return "";
        }
        if (line.startsWith("    ") || line.startsWith("\t")) return "";
      }

      let rendered = "";
      let scan = "";
      let position = 0;
      let inlineTicks = 0;
      while (position < line.length) {
        if (line[position] !== "`") {
          if (inlineTicks === 0) {
            rendered += line[position];
            scan += line[position];
          } else {
            scan += " ";
          }
          position += 1;
          continue;
        }
        let stop = position + 1;
        while (line[stop] === "`") stop += 1;
        const ticks = stop - position;
        const wasInline = inlineTicks !== 0;
        if (!wasInline && hasClosingRun(line, stop, ticks)) {
          inlineTicks = ticks;
        } else if (inlineTicks === ticks) {
          inlineTicks = 0;
        }
        const literal = !wasInline && inlineTicks === 0;
        if (literal) rendered += line.slice(position, stop);
        scan += literal ? line.slice(position, stop) : " ".repeat(ticks);
        position = stop;
      }

      const lastOpen = scan.lastIndexOf("<!--");
      const lastClose = line.lastIndexOf("-->");
      if (lastOpen > lastClose) commentOpen = true;
      else if (lastClose > lastOpen) commentOpen = false;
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
