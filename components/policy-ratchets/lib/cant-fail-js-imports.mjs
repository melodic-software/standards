import { posix } from "node:path";

import { collectJsHelperNames } from "./cant-fail-extractors.mjs";
import { readCodeRunByCall } from "./cant-fail-js-scope.mjs";

const RELATIVE_IMPORT_RE =
  /^[ \t]*(?:import\s+(?:[\w$]+\s*,\s*)?|(?:const|let|var)\s+)\{([^{}]*)\}\s*(?:from|=\s*require\s*\()\s*(["'])(\.{1,2}\/[^"'\n]+)\2/gmu;
const COMMENT_RE = /\/\/.*|\/\*[\s\S]*?\*\//gu;
const IMPORTED_NAME_RE = /^([\w$]+)(?:(?:\s+as\s+|\s*:\s*)([\w$]+))?$/u;

function readImportedNames(list) {
  return list.split(",").flatMap((entry) => {
    const [, name, localName = name] = IMPORTED_NAME_RE.exec(entry.trim()) ?? [];
    return name ? [{ name, localName }] : [];
  });
}

export function createImportedHelperReader(files, assertionRe) {
  const contentByPath = new Map(files.map(({ path, content }) => [path, content]));
  const assertingNamesByPath = new Map();

  function assertingNamesIn(path) {
    if (!assertingNamesByPath.has(path)) {
      const lines = contentByPath.get(path).split(/\r?\n/u);
      assertingNamesByPath.set(
        path,
        new Set(collectJsHelperNames(lines, assertionRe, readCodeRunByCall)),
      );
    }
    return assertingNamesByPath.get(path);
  }

  return (testPath, testContent) =>
    [...testContent.replace(COMMENT_RE, "").matchAll(RELATIVE_IMPORT_RE)].flatMap(
      ([, list, , specifier]) => {
        const importedPath = posix.join(posix.dirname(testPath), specifier);
        const typeScriptPath = importedPath.replace(/\.([cm]?)js$/u, ".$1ts");
        const helperPath = [importedPath, typeScriptPath].find((path) => contentByPath.has(path));
        if (!helperPath) return [];
        const assertingNames = assertingNamesIn(helperPath);
        return readImportedNames(list)
          .filter(({ name }) => assertingNames.has(name))
          .map(({ localName }) => localName);
      },
    );
}
