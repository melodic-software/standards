import { isHermeticContent, referencedPaths } from "./test-commits.mjs";

export function collectReachableHelpers(roots, candidates, readFiles) {
  const helpers = [];
  const seen = new Set();
  let unread = findReferences(roots, candidates, seen);
  while (unread.length > 0) {
    const found = readFiles(unread);
    helpers.push(...found);
    unread = findReferences(found, candidates, seen);
  }
  return helpers;
}

function findReferences(files, candidates, seen) {
  const references = files
    .filter(({ content }) => !isHermeticContent(content))
    .flatMap(({ path, content }) => referencedPaths(path, content, candidates));
  const unread = [...new Set(references)].filter((path) => !seen.has(path));
  for (const path of unread) seen.add(path);
  return unread;
}
