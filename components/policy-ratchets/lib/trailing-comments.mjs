const LINE_TERMINATORS = ["\n", "\r", "\u2028", "\u2029"];

export function stripTrailingComment(text) {
  const lastTerminator = Math.max(...LINE_TERMINATORS.map((mark) => text.lastIndexOf(mark)));
  const start = Math.max(lastTerminator, 0);
  return text.slice(0, start) + text.slice(start).replace(/(?:^|\s)#.*$/su, "");
}
