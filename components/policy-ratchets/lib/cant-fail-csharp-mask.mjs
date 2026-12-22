const LITERAL_START_RE = /\/\/|\/\*|(?:@\$?|\$@)"|"{3,}|["']/gu;
const VERBATIM_REST_RE = /(?:[^"]+|"")*("?)/uy;
const STRING_REST_RE = /(?:[^"\\]+|\\.)*"?/uy;
const CHARACTER_REST_RE = /(?:[^'\\]+|\\.)*'?/uy;

function maskTokenAt(line, col, token) {
  if (token === '"' || token === "'") {
    const restRe = token === '"' ? STRING_REST_RE : CHARACTER_REST_RE;
    restRe.lastIndex = col + 1;
    restRe.exec(line);
    return { end: restRe.lastIndex, nextOpen: "" };
  }
  if (token === "//") {
    return { end: line.length, nextOpen: "" };
  }
  const nextOpen = token === "/*" ? "*/" : token.startsWith('"') ? token : '"';
  return { end: col + token.length, nextOpen };
}

function advanceOpenCsharpSpan(line, col, open) {
  if (open === '"') {
    VERBATIM_REST_RE.lastIndex = col;
    if (VERBATIM_REST_RE.exec(line)?.[1]) {
      return { end: VERBATIM_REST_RE.lastIndex, nextOpen: "" };
    }
    return { end: line.length, nextOpen: open };
  }
  const close = line.indexOf(open, col);
  if (close !== -1) {
    return { end: close + open.length, nextOpen: "" };
  }
  return { end: line.length, nextOpen: open };
}

export function maskCsharpLines(lines) {
  let open = "";
  return lines.map((line) => {
    if (open === "" && /^\s*#/u.test(line)) return "";
    let out = "";
    let col = 0;
    while (col < line.length) {
      let step;
      if (open === "") {
        LITERAL_START_RE.lastIndex = col;
        const start = LITERAL_START_RE.exec(line);
        if (start === null) return out + line.slice(col);
        out += line.slice(col, start.index);
        col = start.index;
        step = maskTokenAt(line, col, start[0]);
      } else {
        step = advanceOpenCsharpSpan(line, col, open);
      }
      open = step.nextOpen;
      out += " ".repeat(step.end - col);
      col = step.end;
    }
    return out;
  });
}
