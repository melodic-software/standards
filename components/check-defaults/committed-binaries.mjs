import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";

const UNKNOWN_BINARY = "application/octet-stream";
const REGISTRY = "standards/components/check-defaults/language-coverage.json";
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

function runFile(root, files) {
  try {
    return execFileSync(
      "file",
      ["-00", "--raw", "--mime", "--no-dereference", "--files-from", "-"],
      {
        cwd: root,
        encoding: "utf8",
        input: files.map((file) => `./${file}\n`).join(""),
        maxBuffer: MAX_OUTPUT_BYTES,
      },
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error(
      "The language coverage check needs the program 'file'. Fix: install the package 'file'. On Windows it is part of Git for Windows: add its folder usr\\bin to PATH.",
      { cause: error },
    );
  }
}

function readMediaTypes(root, files) {
  if (files.length === 0) return new Map();
  const fields = runFile(root, files).split("\0");
  if (fields.length !== files.length * 2 + 1) {
    throw new Error("The program 'file' did not answer once for each file name");
  }
  return new Map(
    files.map((file, index) => {
      const [type, charset] = fields[index * 2 + 1].trim().split("; charset=");
      return [file, { type, isBinary: charset === "binary" }];
    }),
  );
}

const refuse = (rule, file, problem) => ({
  finding: { rule, file, extension: "", message: `${file}: ${problem}` },
});

function judgeListed(root, { file, sha256, reason }) {
  const target = path.join(root, file);
  if (!lstatSync(target, { throwIfNoEntry: false })?.isFile()) return undefined;
  const actual = createHash("sha256").update(readFileSync(target)).digest("hex");
  return actual === sha256
    ? { reason }
    : refuse(
        "changed-binary",
        file,
        `its SHA-256 is ${actual}, but ${REGISTRY} lists ${sha256}. Fix: restore the listed file. For a new release, change url and sha256 there together, in melodic-software/standards. Not a fix: changing only the checksum.`,
      );
}

export function createBinaryJudge({ files, root, binaries, isKnownType, isData }) {
  const mediaTypes = readMediaTypes(root, files);
  const programs = new Set(binaries.programs);
  const packedFiles = new Set(binaries.packedFiles);
  const listed = new Map(binaries.exceptions.map((entry) => [entry.file, entry]));
  return (file) => {
    if (listed.has(file)) return judgeListed(root, listed.get(file));
    const { type, isBinary } = mediaTypes.get(file);
    const isPackedOrUnknown =
      packedFiles.has(type) || (type === UNKNOWN_BINARY && !isKnownType(file));
    const isRefused = programs.has(type) || (isPackedOrUnknown && !isData(file));
    return isBinary && isRefused
      ? refuse(
          "committed-binary",
          file,
          `it is a compiled program, a packed file or unknown binary data (${type}), which nobody can review. Fix: remove it, and build, download or unpack it where it is used; a test creates its own. Only a file that must stay as its publisher released it belongs in binaries.exceptions of ${REGISTRY}, with its download address, checksum and reason. Not a fix: another name or folder.`,
        )
      : undefined;
  };
}
