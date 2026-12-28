import { compileFunction } from "node:vm";

const LITERAL_INDEX_OR_KEY = /('[^']*')|\[|\.([A-Za-z_][\w-]*)/gu;

export function compileExpression(expression, contextNames) {
  const body = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/u, "$1");
  const script = body.replace(
    LITERAL_INDEX_OR_KEY,
    (_token, literal, key) => literal ?? (key ? `?.[${JSON.stringify(key)}]` : "?.["),
  );
  const run = compileFunction(`return (${script}) ?? "";`, contextNames);
  return (contexts) => run(...contextNames.map((name) => contexts[name]));
}

export function evaluateExpression(expression, contexts) {
  return compileExpression(expression, Object.keys(contexts))(contexts);
}

export function formatExpression(template, ...values) {
  return template.replace(/\{\{|\}\}|\{(\d+)\}/gu, (token, index) =>
    index === undefined ? token[0] : values[index],
  );
}
