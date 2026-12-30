function keepPaths(input, paths) {
  const isFileList = (value) => Array.isArray(value) && typeof value[0]?.path === "string";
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

function findFailingPath(evaluate, input, paths) {
  if (paths.length < 2) return paths[0];
  const middle = Math.ceil(paths.length / 2);
  const failingHalf = [paths.slice(0, middle), paths.slice(middle)].find((half) =>
    fails(evaluate, input, half),
  );
  return failingHalf && findFailingPath(evaluate, input, failingHalf);
}

export function evaluateNamingFailingFile(evaluate, input) {
  try {
    return evaluate(input);
  } catch (error) {
    if (fails(evaluate, input, [])) throw error;
    const { files, bidiFiles = [], fixtureFiles = [] } = input;
    const paths = new Set([...files, ...bidiFiles, ...fixtureFiles].map((file) => file.path));
    const failingPath = findFailingPath(evaluate, input, [...paths]);
    if (!failingPath) throw error;
    throw new Error(`cannot check ${failingPath}: ${error.message}`, { cause: error });
  }
}
