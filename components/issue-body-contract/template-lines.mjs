const describeLine = ({ description, missing }) =>
  [description, missing && `"${missing}"`].filter(Boolean).join(" ");

export const sectionLines = ({ description, missing, lines = [] }) =>
  description || missing ? [{ description, missing }, ...lines] : lines;

function renderLine(line) {
  const text = describeLine(line);
  return [line.label && `**${line.label}:**`, text && `<!-- ${text} -->`].filter(Boolean).join(" ");
}

export function renderLines(lines) {
  return lines
    .map((line, index) => {
      const previous = lines[index - 1];
      const gap = previous?.label && line.label ? "\n" : "\n\n";
      return `${previous ? gap : ""}${renderLine(line)}`;
    })
    .join("");
}

export const renderTemplateComment = (text) => `<!--\n${text}\n-->`;
