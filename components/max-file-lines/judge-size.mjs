import { readBlobSizes } from "./git-changes.mjs";

export const TOO_LARGE = "max-file-bytes-exceeded";
const BYTES_PER_MEBIBYTE = 1024 * 1024;

const toMebibytes = (bytes) => `${(bytes / BYTES_PER_MEBIBYTE).toFixed(1)} MiB`;

export function judgeSizes({ root, changes, maxBytes, isExcluded }) {
  const added = changes.filter(
    ({ file, blob, baseBlob = null }) => blob !== baseBlob && !isExcluded(file),
  );
  const sizes = readBlobSizes(
    root,
    added.map(({ blob }) => blob),
  );
  return added
    .map(({ file, blob }) => ({ file, bytes: sizes.get(blob) }))
    .filter(({ bytes }) => bytes > maxBytes)
    .map(({ file, bytes }) => ({
      rule: TOO_LARGE,
      file,
      line: 1,
      actual: bytes,
      limit: maxBytes,
      source: "maxBytes",
      message: `${toMebibytes(bytes)}, cap ${toMebibytes(maxBytes)}; Git keeps every version of it for good, and every clone downloads it. Fix: commit a smaller file, keep it in Git LFS where the repository already uses it (git lfs track), or keep it outside the repository. Not a fix: splitting it into parts. None of these fits? Stop and ask the repository owner; only maxBytesExclusions in components/max-file-lines/policy.json in melodic-software/standards may exclude a file.`,
    }));
}
