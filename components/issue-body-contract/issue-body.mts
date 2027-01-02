import { readFileSync } from "node:fs";
import path from "node:path";

import { fillPlaceholders, placeholdersIn } from "../pr-convention-policy/placeholders.mts";
import { type ContentState, loadStates, missingTexts } from "../pr-convention-policy/states.mts";

export type RequirementStage = "filing" | "ready" | "never";
export type IssueTypeKey = "bug" | "feature" | "task";

interface IssueLineDefinition {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly missing?: string;
}

export interface IssueSectionDefinition {
  readonly heading: string;
  readonly requiredFrom: RequirementStage;
  readonly description?: string;
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly missing?: string;
  readonly lines?: readonly IssueLineDefinition[];
  readonly folded?: boolean;
}

interface IssueCommentDefinition {
  readonly heading: string;
  readonly description: string;
  readonly lines: readonly IssueLineDefinition[];
}

export type SectionValue = string | Readonly<Record<string, string>>;

export interface IssueTypeDefinition {
  readonly name: string;
  readonly about: string;
  readonly template: string;
  readonly nativeType: string;
  readonly sections: readonly string[];
}

export interface IssueBodyContract {
  readonly schemaVersion: number;
  readonly headingLevels: readonly number[];
  readonly templateComment: string;
  readonly comments: { readonly actionRequired: IssueCommentDefinition };
  readonly sections: Readonly<Record<string, IssueSectionDefinition>>;
  readonly types: Readonly<Record<string, IssueTypeDefinition>>;
}

export const CONTRACT_PATH: string = path.join(import.meta.dirname, "contract.json");

const REQUIREMENT_STAGES = new Set<string>(["filing", "ready", "never"]);
const DEFAULT_REQUIRED_STAGES: readonly RequirementStage[] = ["filing", "ready"];
const NO_RESPONSE_SENTINEL = "_No response_";
const ACTION_REQUIRED_LINE_IDS = ["decision", "manual-step"] as const;
const LINE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const TEMPLATE_NAME_RE = /^[a-z0-9-]+\.md$/u;
const OPEN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const CLOSE_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/u;
const DETAILS_OPEN_RE = /^ {0,3}<details>[ \t]*$/u;
const SUMMARY_LINE_RE = /^ {0,3}<summary>(.*)<\/summary>[ \t]*$/u;
const DETAILS_CLOSE_RE = /^ {0,3}<\/details>[ \t]*$/u;

let cachedDefaultContract: IssueBodyContract | undefined;

interface FenceState {
  readonly char: string;
  readonly length: number;
}

interface RawSection {
  readonly heading: string;
  readonly level: number | undefined;
  readonly lines: string[];
}

interface ParsedSection {
  heading: string;
  level: number | undefined;
  content: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFilledString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isHeadingLevel(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6;
}

function normalizeHeading(heading: string): string {
  return heading.trim().toLowerCase();
}

function lookupOwn<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function validateCommentText(value: unknown, at: string, errors: string[]): void {
  if (!isFilledString(value)) {
    errors.push(`${at} is required`);
  } else if (value.includes("-->")) {
    errors.push(`${at} must not close an HTML comment`);
  }
}

function validateGuidance(
  { description, missing }: Record<string, unknown>,
  at: string,
  allowedMissing: readonly unknown[],
  errors: string[],
): void {
  if (description !== undefined) {
    validateCommentText(description, `${at}.description`, errors);
  }
  if (missing !== undefined && !allowedMissing.includes(missing)) {
    errors.push(`${at}.missing must be one of ${allowedMissing.join(", ")}`);
  }
}

function validateLines(
  lines: unknown,
  at: string,
  allowedMissing: readonly unknown[],
  errors: string[],
): void {
  if (!Array.isArray(lines) || lines.length === 0) {
    errors.push(`${at} must be a non-empty array`);
    return;
  }
  const ids = new Set<unknown>();
  const labels = new Set<unknown>();
  for (const [index, line] of lines.entries()) {
    const lineAt = `${at}[${String(index)}]`;
    if (!isRecord(line)) {
      errors.push(`${lineAt} must be an object`);
      continue;
    }
    if (typeof line.id !== "string" || !LINE_ID_RE.test(line.id)) {
      errors.push(`${lineAt}.id must be lower-case words joined by hyphens`);
    } else if (ids.has(line.id)) {
      errors.push(`${at} repeats the id ${line.id}`);
    }
    ids.add(line.id);
    validateCommentText(line.label, `${lineAt}.label`, errors);
    validateGuidance(line, lineAt, allowedMissing, errors);
    if (labels.has(line.label)) {
      errors.push(`${at} repeats a label`);
    }
    labels.add(line.label);
  }
}

function validateDescriptions(
  { description, descriptions }: Record<string, unknown>,
  at: string,
  errors: string[],
): void {
  if (description !== undefined) {
    errors.push(`${at} must not have both description and descriptions`);
  }
  if (!isRecord(descriptions)) {
    errors.push(`${at}.descriptions must be an object`);
    return;
  }
  for (const [type, text] of Object.entries(descriptions)) {
    validateCommentText(text, `${at}.descriptions.${type}`, errors);
  }
}

function validateSectionDefinition(
  section: unknown,
  at: string,
  allowedMissing: readonly unknown[],
  errors: string[],
): void {
  if (!isRecord(section)) {
    errors.push(`${at} must be an object`);
    return;
  }
  if (!isFilledString(section.heading)) {
    errors.push(`${at}.heading is required`);
  }
  validateGuidance(section, at, allowedMissing, errors);
  if (section.descriptions !== undefined) {
    validateDescriptions(section, at, errors);
  }
  if (section.lines !== undefined) {
    validateLines(section.lines, `${at}.lines`, allowedMissing, errors);
  } else if (section.description === undefined && section.descriptions === undefined) {
    errors.push(`${at} needs a description, descriptions or lines`);
  }
  if (typeof section.requiredFrom !== "string" || !REQUIREMENT_STAGES.has(section.requiredFrom)) {
    errors.push(`${at}.requiredFrom must be one of filing, ready, never`);
  }
  if (section.folded !== undefined && typeof section.folded !== "boolean") {
    errors.push(`${at}.folded must be a boolean`);
  }
}

function readSectionHeading(
  sections: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const entry = lookupOwn(sections, key);
  if (!isRecord(entry) || !isFilledString(entry.heading)) {
    return undefined;
  }
  return normalizeHeading(entry.heading);
}

function validateTypeSections(
  sectionKeys: readonly unknown[],
  sections: Readonly<Record<string, unknown>>,
  at: string,
  errors: string[],
): void {
  const validKeys = sectionKeys.filter(isFilledString);
  if (validKeys.length !== sectionKeys.length) {
    errors.push(`${at}.sections must contain non-empty strings`);
  }
  if (new Set(validKeys).size !== validKeys.length) {
    errors.push(`${at}.sections repeats a section`);
  }
  const headings = validKeys
    .map((key) => readSectionHeading(sections, key))
    .filter((heading): heading is string => heading !== undefined);
  if (new Set(headings).size !== headings.length) {
    errors.push(`${at}.sections repeats a heading`);
  }
  for (const key of validKeys) {
    if (!Object.hasOwn(sections, key)) {
      errors.push(`${at}.sections names unknown section ${key}`);
    }
  }
}

function validateTypeDefinition(
  typeDef: unknown,
  sections: Readonly<Record<string, unknown>>,
  at: string,
  errors: string[],
): void {
  if (!isRecord(typeDef)) {
    errors.push(`${at} must be an object`);
    return;
  }
  for (const field of ["name", "about", "nativeType"] as const) {
    if (!isFilledString(typeDef[field])) {
      errors.push(`${at}.${field} is required`);
    }
  }
  if (typeof typeDef.template !== "string" || !TEMPLATE_NAME_RE.test(typeDef.template)) {
    errors.push(`${at}.template must be a kebab-case .md name`);
  }
  if (!Array.isArray(typeDef.sections) || typeDef.sections.length === 0) {
    errors.push(`${at} needs at least one section`);
    return;
  }
  validateTypeSections(typeDef.sections, sections, at, errors);
}

function validateActionRequired(
  comments: unknown,
  allowedMissing: readonly unknown[],
  errors: string[],
): void {
  const at = "comments.actionRequired";
  const comment = isRecord(comments) ? comments.actionRequired : undefined;
  if (!isRecord(comment)) {
    errors.push(`${at} must be an object`);
    return;
  }
  const { heading, description, lines } = comment;
  validateCommentText(heading, `${at}.heading`, errors);
  validateCommentText(description, `${at}.description`, errors);
  validateLines(lines, `${at}.lines`, allowedMissing, errors);
  const ids = Array.isArray(lines) ? lines.filter(isRecord).map(({ id }) => id) : [];
  for (const id of ACTION_REQUIRED_LINE_IDS) {
    if (!ids.includes(id)) {
      errors.push(`${at}.lines has no line ${id}`);
    }
  }
}

function describedTexts(section: Record<string, unknown>): [string, string][] {
  const { description, descriptions } = section;
  const texts: [string, unknown][] = [["description", description]];
  for (const [type, text] of Object.entries(isRecord(descriptions) ? descriptions : {})) {
    texts.push([`descriptions.${type}`, text]);
  }
  return texts.filter((entry): entry is [string, string] => typeof entry[1] === "string");
}

function validateCommentNames(
  sections: Readonly<Record<string, unknown>>,
  comments: unknown,
  errors: string[],
): void {
  const known = new Set(isRecord(comments) ? Object.keys(comments).map((key) => `{${key}}`) : []);
  for (const [key, section] of Object.entries(sections)) {
    if (!isRecord(section)) continue;
    for (const [field, text] of describedTexts(section)) {
      for (const name of placeholdersIn(text).filter((found) => !known.has(found))) {
        errors.push(`sections.${key}.${field} names ${name}, which is not a comment`);
      }
    }
  }
}

function validateDescribedTypes(
  sections: Readonly<Record<string, unknown>>,
  types: unknown,
  errors: string[],
): void {
  if (!isRecord(types)) return;
  for (const [key, section] of Object.entries(sections)) {
    if (!isRecord(section) || !isRecord(section.descriptions)) continue;
    const described = Object.keys(section.descriptions);
    const users = Object.entries(types)
      .filter(
        ([, type]) => isRecord(type) && Array.isArray(type.sections) && type.sections.includes(key),
      )
      .map(([type]) => type);
    for (const type of users.filter((user) => !described.includes(user))) {
      errors.push(`sections.${key}.descriptions has no text for the type ${type}`);
    }
    for (const type of described.filter((name) => !users.includes(name))) {
      errors.push(`sections.${key}.descriptions names ${type}, which does not use the section`);
    }
  }
}

function validateContractSections(
  rawSections: unknown,
  allowedMissing: readonly unknown[],
  errors: string[],
): Readonly<Record<string, unknown>> {
  if (!isRecord(rawSections)) {
    errors.push("sections must be an object");
    return {};
  }
  for (const [key, section] of Object.entries(rawSections)) {
    validateSectionDefinition(section, `sections.${key}`, allowedMissing, errors);
  }
  return rawSections;
}

function validateContractTypes(
  rawTypes: unknown,
  rawSections: Readonly<Record<string, unknown>>,
  errors: string[],
): void {
  if (!isRecord(rawTypes) || Object.keys(rawTypes).length === 0) {
    errors.push("types must declare at least one type");
    return;
  }
  const templates: string[] = [];
  for (const [key, typeDef] of Object.entries(rawTypes)) {
    validateTypeDefinition(typeDef, rawSections, `types.${key}`, errors);
    if (isRecord(typeDef) && typeof typeDef.template === "string") {
      templates.push(typeDef.template);
    }
  }
  if (new Set(templates).size !== templates.length) {
    errors.push("two types share one template");
  }
}

export function validateContract(
  contract: unknown,
  states: readonly ContentState[] = loadStates(),
): string[] {
  if (!isRecord(contract)) {
    return ["root must be an object"];
  }
  const errors: string[] = [];
  if (contract.schemaVersion !== 2) {
    errors.push(`schemaVersion must be 2, got ${String(contract.schemaVersion)}`);
  }
  const validHeadingLevels =
    Array.isArray(contract.headingLevels) &&
    contract.headingLevels.length > 0 &&
    contract.headingLevels.every(isHeadingLevel);
  if (!validHeadingLevels) {
    errors.push("headingLevels must be a non-empty array of integers from 1 to 6");
  }
  validateCommentText(contract.templateComment, "templateComment", errors);
  const allowedMissing = missingTexts(states);
  validateActionRequired(contract.comments, allowedMissing, errors);
  const rawSections = validateContractSections(contract.sections, allowedMissing, errors);
  validateCommentNames(rawSections, contract.comments, errors);
  validateContractTypes(contract.types, rawSections, errors);
  validateDescribedTypes(rawSections, contract.types, errors);
  return errors;
}

function assertValidContract(value: unknown, source: string): IssueBodyContract {
  const errors = validateContract(value);
  if (errors.length > 0) {
    throw new Error(`Invalid issue body contract (${source}): ${errors.join("; ")}`);
  }
  return value as IssueBodyContract;
}

export function loadIssueBodyContract(filePath?: string): IssueBodyContract {
  const target = filePath ?? CONTRACT_PATH;
  const isDefault = filePath === undefined || path.resolve(target) === path.resolve(CONTRACT_PATH);
  if (isDefault && cachedDefaultContract !== undefined) {
    return cachedDefaultContract;
  }
  let rawText: string;
  try {
    rawText = readFileSync(target, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to read issue body contract at ${target}: ${detail}`, { cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse issue body contract JSON at ${target}: ${detail}`, {
      cause: error,
    });
  }
  const contract = assertValidContract(parsed, target);
  if (isDefault) {
    cachedDefaultContract = contract;
  }
  return contract;
}

export function sectionHeading(
  key: string,
  contract: Pick<IssueBodyContract, "sections"> = loadIssueBodyContract(),
): string {
  const section = lookupOwn(contract.sections, key);
  if (section === undefined) {
    throw new Error(`Unknown section "${key}" in issue body contract`);
  }
  return section.heading;
}

export function sectionDescription(
  section: Pick<IssueSectionDefinition, "description" | "descriptions">,
  { comments }: Pick<IssueBodyContract, "comments">,
  type?: string,
): string | undefined {
  const text =
    type === undefined
      ? section.description
      : (lookupOwn(section.descriptions ?? {}, type) ?? section.description);
  const headings = Object.fromEntries(
    Object.entries(comments).map(([key, { heading }]) => [key, heading]),
  );
  return text === undefined ? undefined : fillPlaceholders(text, headings);
}

function assertValidSectionInputs(
  type: IssueTypeKey,
  allowedKeys: ReadonlySet<string>,
  sections: Readonly<Record<string, SectionValue>>,
): void {
  for (const [key, value] of Object.entries(sections)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown section "${key}" for issue type "${type}"`);
    }
    const texts = typeof value === "string" ? [value] : Object.values(value);
    if (texts.length === 0 || !texts.every(isFilledString)) {
      throw new Error(`Section "${key}" for issue type "${type}" must not be empty`);
    }
  }
}

function isRequiredAtRender(stage: RequirementStage): boolean {
  return stage === "filing" || stage === "ready";
}

export function formatContractSection(
  section: Pick<IssueSectionDefinition, "heading" | "folded">,
  headingLevel: number,
  body: string,
): string {
  return section.folded === true
    ? `<details>\n<summary>${section.heading}</summary>\n\n${body}\n\n</details>`
    : `${"#".repeat(headingLevel)} ${section.heading}\n\n${body}`;
}

function formatSectionValue(section: IssueSectionDefinition, value: SectionValue): string {
  if (typeof value === "string") {
    return value.trim();
  }
  const lines = section.lines ?? [];
  const unknown = Object.keys(value).find((key) => !lines.some(({ id }) => id === key));
  if (unknown !== undefined) {
    throw new Error(`Unknown line "${unknown}" in section "${section.heading}"`);
  }
  return lines
    .flatMap(({ id, label }) => {
      const text = lookupOwn(value, id)?.trim();
      if (text === undefined) return [];
      return [text.includes("\n") ? `**${label}:**\n\n${text}\n` : `**${label}:** ${text}`];
    })
    .join("\n")
    .trim();
}

function renderOrderedSections(args: {
  readonly contract: IssueBodyContract;
  readonly type: IssueTypeKey;
  readonly sectionKeys: readonly string[];
  readonly headingLevel: number;
  readonly sections: Readonly<Record<string, SectionValue>>;
}): string[] {
  const { contract, type, sectionKeys, headingLevel, sections } = args;
  const rendered: string[] = [];
  for (const key of sectionKeys) {
    const sectionDef = lookupOwn(contract.sections, key);
    if (sectionDef === undefined) {
      throw new Error(`Contract type "${type}" references unknown section "${key}"`);
    }
    const rawValue = lookupOwn(sections, key);
    if (rawValue === undefined) {
      if (isRequiredAtRender(sectionDef.requiredFrom)) {
        throw new Error(`Missing required section "${key}" for issue type "${type}"`);
      }
      continue;
    }
    rendered.push(
      formatContractSection(sectionDef, headingLevel, formatSectionValue(sectionDef, rawValue)),
    );
  }
  return rendered;
}

export function renderContractIssueBody(options: {
  readonly type: IssueTypeKey;
  readonly marker?: string;
  readonly sections: Readonly<Record<string, SectionValue>>;
  readonly contract?: IssueBodyContract;
}): string {
  const contract = options.contract ?? loadIssueBodyContract();
  const typeDef = lookupOwn(contract.types, options.type);
  if (typeDef === undefined) {
    throw new Error(`Unknown issue type "${options.type}" in issue body contract`);
  }
  const headingLevel = contract.headingLevels[0];
  if (!isHeadingLevel(headingLevel)) {
    throw new Error(
      `Invalid primary heading level "${String(headingLevel)}" in issue body contract`,
    );
  }
  assertValidSectionInputs(options.type, new Set(typeDef.sections), options.sections);
  const rendered = renderOrderedSections({
    contract,
    type: options.type,
    sectionKeys: typeDef.sections,
    headingLevel,
    sections: options.sections,
  });
  const body = rendered.join("\n\n");
  if (options.marker !== undefined && options.marker.length > 0) {
    return body.length > 0 ? `${options.marker}\n\n${body}\n` : `${options.marker}\n`;
  }
  return body.length > 0 ? `${body}\n` : "\n";
}

function lastNonBlankIndex(lines: readonly string[], fromIndex: number): number {
  for (let index = fromIndex; index >= 0; index -= 1) {
    if ((lines[index] ?? "").trim().length > 0) {
      return index;
    }
  }
  return -1;
}

function takeFoldedHeading(
  line: string,
  precedingLines: string[],
  foldedHeadings: ReadonlySet<string>,
): string | undefined {
  const heading = SUMMARY_LINE_RE.exec(line)?.[1]?.trim();
  if (heading === undefined || !foldedHeadings.has(normalizeHeading(heading))) {
    return undefined;
  }
  const detailsIndex = lastNonBlankIndex(precedingLines, precedingLines.length - 1);
  if (!DETAILS_OPEN_RE.test(precedingLines[detailsIndex] ?? "")) {
    return undefined;
  }
  precedingLines.splice(detailsIndex);
  return heading;
}

function stripTrailingDetailsCloser(lines: string[]): void {
  const closeIndex = lastNonBlankIndex(lines, lines.length - 1);
  if (closeIndex >= 0 && DETAILS_CLOSE_RE.test(lines[closeIndex] ?? "")) {
    lines.splice(closeIndex);
  }
}

function closesFence(line: string, fence: FenceState): boolean {
  const closeMatch = CLOSE_FENCE_RE.exec(line);
  const closeMarker = closeMatch?.[1];
  return (
    closeMarker !== undefined && closeMarker[0] === fence.char && closeMarker.length >= fence.length
  );
}

function matchOpenFence(line: string): FenceState | null {
  const openMatch = OPEN_FENCE_RE.exec(line);
  const openMarker = openMatch?.[1];
  if (openMarker === undefined) {
    return null;
  }
  const info = openMatch?.[2] ?? "";
  if (openMarker[0] === "`" && info.includes("`")) {
    return null;
  }
  return { char: openMarker[0] ?? "`", length: openMarker.length };
}

function parseAtxHeading(
  line: string,
  allowedLevels: ReadonlySet<number>,
): { readonly heading: string; readonly level: number } | null {
  const headingMatch = ATX_HEADING_RE.exec(line);
  const hashes = headingMatch?.[1];
  if (hashes === undefined || !allowedLevels.has(hashes.length)) {
    return null;
  }
  const rawHeading = headingMatch?.[2] ?? "";
  const heading = rawHeading
    .replace(/[ \t]+#+[ \t]*$/u, "")
    .replace(/^#+[ \t]*$/u, "")
    .trim();
  return { heading, level: hashes.length };
}

function scanBody(
  body: string,
  contract: IssueBodyContract,
): { readonly sections: ParsedSection[]; readonly hasNoResponse: boolean } {
  const allowedLevels = new Set(contract.headingLevels);
  const foldedHeadings = new Set(
    Object.values(contract.sections)
      .filter(({ folded }) => folded === true)
      .map(({ heading }) => normalizeHeading(heading)),
  );
  const lines = body.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const rawSections: RawSection[] = [];
  const preambleLines: string[] = [];
  let fence: FenceState | null = null;
  let hasNoResponse = false;

  for (const line of lines) {
    const targetLines = rawSections.at(-1)?.lines ?? preambleLines;
    if (fence !== null) {
      if (closesFence(line, fence)) {
        fence = null;
      }
      targetLines.push(line);
      continue;
    }

    const opened = matchOpenFence(line);
    if (opened !== null) {
      fence = opened;
      targetLines.push(line);
      continue;
    }

    if (line.includes(NO_RESPONSE_SENTINEL)) {
      hasNoResponse = true;
    }

    const heading = parseAtxHeading(line, allowedLevels);
    if (heading !== null) {
      rawSections.push({ ...heading, lines: [] });
      continue;
    }

    const foldedHeading = takeFoldedHeading(line, targetLines, foldedHeadings);
    if (foldedHeading !== undefined) {
      rawSections.push({ heading: foldedHeading, level: undefined, lines: [] });
      continue;
    }

    targetLines.push(line);
  }

  const sections = rawSections.map((section) => {
    if (section.level === undefined) {
      stripTrailingDetailsCloser(section.lines);
    }
    return {
      heading: section.heading,
      level: section.level,
      content: section.lines.join("\n").trim(),
    };
  });

  return { sections, hasNoResponse };
}

export function parseBodySections(
  body: string,
  contract: IssueBodyContract = loadIssueBodyContract(),
): { heading: string; level: number | undefined; content: string }[] {
  return scanBody(body, contract).sections;
}

function collectTypeSectionRules(
  contract: IssueBodyContract,
  type: IssueTypeKey,
  typeDef: IssueTypeDefinition,
  requiredStages: ReadonlySet<RequirementStage>,
  errors: string[],
): {
  readonly allowedHeadings: ReadonlySet<string>;
  readonly requiredSections: readonly IssueSectionDefinition[];
} {
  const allowedHeadings = new Set<string>();
  const requiredSections: IssueSectionDefinition[] = [];
  for (const key of typeDef.sections) {
    const sectionDef = lookupOwn(contract.sections, key);
    if (sectionDef === undefined) {
      errors.push(`Contract type "${type}" references unknown section "${key}"`);
      continue;
    }
    allowedHeadings.add(normalizeHeading(sectionDef.heading));
    if (requiredStages.has(sectionDef.requiredFrom)) {
      requiredSections.push(sectionDef);
    }
  }
  return { allowedHeadings, requiredSections };
}

function indexParsedSections(
  sections: readonly ParsedSection[],
  allowedHeadings: ReadonlySet<string>,
  type: IssueTypeKey,
  errors: string[],
): ReadonlyMap<string, ParsedSection> {
  const seen = new Map<string, ParsedSection>();
  for (const section of sections) {
    const normalized = normalizeHeading(section.heading);
    if (seen.has(normalized)) {
      errors.push(`Duplicate heading "${section.heading}"`);
    } else {
      seen.set(normalized, section);
    }
    if (!allowedHeadings.has(normalized)) {
      errors.push(`Unknown heading "${section.heading}" for issue type "${type}"`);
    }
  }
  return seen;
}

function checkRequiredSections(
  requiredSections: readonly IssueSectionDefinition[],
  seen: ReadonlyMap<string, ParsedSection>,
  errors: string[],
): void {
  for (const sectionDef of requiredSections) {
    const found = seen.get(normalizeHeading(sectionDef.heading));
    if (found === undefined) {
      errors.push(`Missing required section "${sectionDef.heading}"`);
    } else if (found.content.trim().length === 0) {
      errors.push(`Required section "${sectionDef.heading}" must not be empty`);
    }
  }
}

export function validateIssueBody(
  body: string,
  options: {
    readonly type: IssueTypeKey;
    readonly contract?: IssueBodyContract;
    readonly requiredStages?: readonly RequirementStage[];
  },
): string[] {
  const contract = options.contract ?? loadIssueBodyContract();
  const typeDef = lookupOwn(contract.types, options.type);
  if (typeDef === undefined) {
    return [`Unknown issue type "${options.type}"`];
  }

  const errors: string[] = [];
  const requiredStages = new Set<RequirementStage>(
    options.requiredStages ?? DEFAULT_REQUIRED_STAGES,
  );
  const { allowedHeadings, requiredSections } = collectTypeSectionRules(
    contract,
    options.type,
    typeDef,
    requiredStages,
    errors,
  );
  const { sections, hasNoResponse } = scanBody(body, contract);
  const seen = indexParsedSections(sections, allowedHeadings, options.type, errors);
  checkRequiredSections(requiredSections, seen, errors);

  if (hasNoResponse) {
    errors.push(`Body must not contain "${NO_RESPONSE_SENTINEL}"`);
  }

  return errors;
}
