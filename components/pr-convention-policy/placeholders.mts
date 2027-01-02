const PLACEHOLDER_RE = /\{(\w+)\}/gu;

export function fillPlaceholders(text: string, values: Readonly<Record<string, string>>): string {
  return text.replaceAll(
    PLACEHOLDER_RE,
    (placeholder: string, name: string) => values[name] ?? placeholder,
  );
}

export function placeholdersIn(text: string): readonly string[] {
  return text.match(PLACEHOLDER_RE) ?? [];
}
