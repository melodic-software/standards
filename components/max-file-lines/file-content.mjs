const BINARY_SAMPLE_BYTES = 8192;
const UTF16_BYTE_ORDER_MARKS = { fffe: "utf-16le", feff: "utf-16be" };

export const BINARY = Symbol("binary content");
export const UNLIMITED = Number.POSITIVE_INFINITY;

export function decodeText(raw) {
  const utf16 = UTF16_BYTE_ORDER_MARKS[raw.toString("hex", 0, 2)];
  if (utf16) {
    return new TextDecoder(utf16).decode(raw);
  }
  return raw.subarray(0, BINARY_SAMPLE_BYTES).includes(0) ? BINARY : raw.toString("utf8");
}

export function countLines(text) {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return normalized.length === 0 ? 0 : normalized.split("\n").length;
}
