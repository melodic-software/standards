import { stringsIn } from "./constants.mjs";

function isExpressionWordCharacter(codeUnit) {
  return (
    (codeUnit >= 48 && codeUnit <= 57) ||
    (codeUnit >= 65 && codeUnit <= 90) ||
    codeUnit === 95 ||
    (codeUnit >= 97 && codeUnit <= 122)
  );
}

function isExpressionPropertyNameStart(codeUnit) {
  return (
    (codeUnit >= 65 && codeUnit <= 90) || codeUnit === 95 || (codeUnit >= 97 && codeUnit <= 122)
  );
}

function skipExpressionWhitespace(value, cursor, end) {
  while (cursor < end && value[cursor].trim() === "") {
    cursor += 1;
  }
  return cursor;
}

function findExpressionEnd(value, cursor) {
  let quote;
  while (cursor < value.length) {
    const character = value[cursor];
    if (quote !== undefined) {
      if (character === quote) {
        if (value[cursor + 1] === quote) {
          cursor += 2;
          continue;
        }
        quote = undefined;
      }
      cursor += 1;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      cursor += 1;
      continue;
    }
    if (character === "}" && value[cursor + 1] === "}") {
      return cursor;
    }
    cursor += 1;
  }
  return value.length;
}

function skipExpressionQuotedLiteral(value, cursor, end) {
  const quote = value[cursor];
  cursor += 1;
  while (cursor < end) {
    if (value[cursor] === quote) {
      if (value[cursor + 1] === quote) {
        cursor += 2;
        continue;
      }
      return cursor + 1;
    }
    cursor += 1;
  }
  return end;
}

function staticExpressionIndex(value, cursor, end) {
  cursor = skipExpressionWhitespace(value, cursor, end);
  if (value[cursor] !== "'") {
    return undefined;
  }
  cursor += 1;
  let literal = "";
  while (cursor < end) {
    if (value[cursor] === "'") {
      if (value[cursor + 1] === "'") {
        literal += "'";
        cursor += 2;
        continue;
      }
      cursor = skipExpressionWhitespace(value, cursor + 1, end);
      return value[cursor] === "]" ? literal : undefined;
    }
    literal += value[cursor];
    cursor += 1;
  }
  return undefined;
}

function expressionContainsCredentialReference(value, cursor, end) {
  let previousSignificant;
  while (cursor < end) {
    const character = value[cursor];
    if (character.trim() === "") {
      cursor += 1;
      continue;
    }
    if (character === "'" || character === '"') {
      cursor = skipExpressionQuotedLiteral(value, cursor, end);
      previousSignificant = character;
      continue;
    }

    const previousIsWord =
      previousSignificant !== undefined &&
      isExpressionWordCharacter(previousSignificant.charCodeAt(0));
    const previousIsPropertyDereference = previousSignificant === ".";
    const secretsEnd = cursor + "secrets".length;
    if (
      !previousIsWord &&
      !previousIsPropertyDereference &&
      secretsEnd <= end &&
      value.startsWith("secrets", cursor) &&
      (secretsEnd === end || !isExpressionWordCharacter(value.charCodeAt(secretsEnd)))
    ) {
      return true;
    }

    const githubEnd = cursor + "github".length;
    if (
      !previousIsWord &&
      !previousIsPropertyDereference &&
      githubEnd <= end &&
      value.startsWith("github", cursor) &&
      (githubEnd === end || !isExpressionWordCharacter(value.charCodeAt(githubEnd)))
    ) {
      let property = skipExpressionWhitespace(value, githubEnd, end);
      if (property < end && value[property] === ".") {
        property = skipExpressionWhitespace(value, property + 1, end);
        const propertyStart = property;
        if (!isExpressionPropertyNameStart(value.charCodeAt(property))) {
          return true;
        }
        while (
          property < end &&
          (isExpressionWordCharacter(value.charCodeAt(property)) || value[property] === "-")
        ) {
          property += 1;
        }
        if (property === propertyStart || value.slice(propertyStart, property) === "token") {
          return true;
        }
      } else if (property < end && value[property] === "[") {
        const index = staticExpressionIndex(value, property + 1, end);
        if (index === undefined || index === "token") {
          return true;
        }
      } else {
        return true;
      }
    }

    previousSignificant = character;
    cursor += 1;
  }
  return false;
}

function stringContainsCredentialExpression(value) {
  const normalized = value.toLowerCase();
  let cursor = 0;
  while (cursor < normalized.length) {
    const start = normalized.indexOf("${{", cursor);
    if (start === -1) {
      return false;
    }
    const expressionStart = start + "${{".length;
    const expressionEnd = findExpressionEnd(normalized, expressionStart);
    if (expressionContainsCredentialReference(normalized, expressionStart, expressionEnd)) {
      return true;
    }
    if (expressionEnd === normalized.length) {
      return false;
    }
    cursor = expressionEnd + "}}".length;
  }
  return false;
}

export function containsCredentialExpression(value) {
  return stringsIn(value).some(stringContainsCredentialExpression);
}

export function conditionContainsCredentialReference(value) {
  if (typeof value !== "string") {
    return false;
  }
  const normalized = value.toLowerCase();
  return expressionContainsCredentialReference(normalized, 0, normalized.length);
}
