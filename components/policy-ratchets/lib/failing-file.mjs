const isFileList = (value) => Array.isArray(value) && typeof value[0]?.path === "string";

function keepPaths(input, paths) {
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => {
      if (isFileList(value)) return [key, value.filter((file) => paths.has(file.path))];
      return [key, key === "changes" && value ? keepPaths(value, paths) : value];
    }),
  );
}

function fails(evaluate, input, paths) {
  try {
    evaluate(keepPaths(input, new Set(paths)));
    return false;
  } catch {
    return true;
  }
}

function listPaths(input) {
  const lists = [...Object.values(input), ...Object.values(input.changes ?? {})];
  return [...new Set(lists.filter(isFileList).flatMap((files) => files.map(({ path }) => path)))];
}

function findFailingPath(evaluate, input, paths) {
  if (!fails(evaluate, input, paths)) return undefined;
  if (paths.length < 2) return paths[0];
  const middle = Math.ceil(paths.length / 2);
  return (
    findFailingPath(evaluate, input, paths.slice(0, middle)) ??
    findFailingPath(evaluate, input, paths.slice(middle))
  );
}

export function evaluateNamingFailingFile(evaluate, input) {
  try {
    return evaluate(input);
  } catch (error) {
    if (fails(evaluate, input, [])) throw error;
    const failingPath = findFailingPath(evaluate, input, listPaths(input));
    if (!failingPath) throw error;
    throw new Error(`cannot check ${failingPath}: ${error.message}`, { cause: error });
  }
}
