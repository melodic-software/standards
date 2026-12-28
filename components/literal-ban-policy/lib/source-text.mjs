export class SourceText {
  constructor(text, anchors) {
    this.text = text;
    this.anchors = anchors;
    this.moveTo(0);
  }

  static fromLines(text, startLine = 1) {
    const anchors = [{ at: 0, line: startLine }];
    let newline = text.indexOf("\n");
    while (newline !== -1) {
      anchors.push({ at: newline + 1, line: startLine + anchors.length });
      newline = text.indexOf("\n", newline + 1);
    }
    return new SourceText(text, anchors);
  }

  moveTo(index) {
    this.index = index;
    this.current = this.anchors[index];
    this.next = this.anchors[index + 1];
  }

  moveToNext() {
    this.index += 1;
    this.current = this.next;
    this.next = this.anchors[this.index + 1];
  }

  anchorIndexAt(offset) {
    if (offset < this.current.at) this.moveTo(this.searchAnchorIndex(offset));
    while (this.next?.at <= offset) this.moveToNext();
    return this.index;
  }

  searchAnchorIndex(offset) {
    let low = 0;
    let high = this.index;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.anchors[middle].at <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  lineAt(offset) {
    this.anchorIndexAt(offset);
    return this.current.line;
  }
}

export class SourceTextBuilder {
  constructor() {
    this.pieces = [];
    this.length = 0;
    this.anchors = [];
  }

  add(text, line) {
    if (this.anchors.at(-1)?.at === this.length) this.anchors.pop();
    this.anchors.push({ at: this.length, line });
    this.pieces.push(text);
    this.length += text.length;
    return this;
  }

  addFrom(source, text, at) {
    let index = source.anchorIndexAt(at);
    this.add(text, source.anchors[index].line);
    const start = this.length - text.length;
    for (index += 1; source.anchors[index]?.at < at + text.length; index += 1) {
      const anchor = source.anchors[index];
      this.anchors.push({ at: start + anchor.at - at, line: anchor.line });
    }
    return this;
  }

  build() {
    if (this.anchors.length === 0) this.add("", 1);
    return new SourceText(this.pieces.join(""), this.anchors);
  }
}

export function sliceSource(source, from, to) {
  return new SourceTextBuilder().addFrom(source, source.text.slice(from, to), from).build();
}

export function unescapeSource(source, { from, to, escapable }) {
  const built = new SourceTextBuilder();
  const text = source.text.slice(from, to);
  let start = 0;
  let backslash = text.indexOf("\\");
  while (backslash !== -1) {
    if (backslash + 1 < text.length && escapable.includes(text[backslash + 1])) {
      built.addFrom(source, text.slice(start, backslash), from + start);
      start = backslash + 1;
    }
    backslash = text.indexOf("\\", backslash + 2);
  }
  return built.addFrom(source, text.slice(start), from + start).build();
}
