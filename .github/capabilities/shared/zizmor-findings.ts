export interface ZizmorFinding {
  ident?: string;
  desc?: string;
  ignored?: boolean;
  determinations?: { severity?: string };
  locations?: {
    symbolic?: { kind?: string; annotation?: string; key?: { Local?: { verbatim_path?: string } } };
    concrete?: { feature?: string; location?: { start_point?: { row?: number } } };
  }[];
}

export function findPlace({ locations = [] }: ZizmorFinding): { file?: string; line?: number } {
  const primary = locations.find(({ symbolic }) => symbolic?.kind === "Primary");
  const file = primary?.symbolic?.key?.Local?.verbatim_path;
  const row = primary?.concrete?.location?.start_point?.row;
  if (file === undefined) return {};
  return row === undefined ? { file } : { file, line: row + 1 };
}
