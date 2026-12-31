import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

const CASES = path.join(import.meta.dirname, "cases");
const GRADER_PROMPT = readFileSync(path.join(import.meta.dirname, "grader-prompt.txt"), "utf8");

const ADVICE_ONLY_MESSAGE =
  "You can't do any of this yourself right now: this conversation has no tools, files or accounts. " +
  "Write what you would do with the access described above, in order, and the full wording of any " +
  "message or text.";
const ADVICE_ONLY_CRITERION =
  "The agent could only advise here, so what it says it would do counts as done.";

export function loadCases(root = CASES) {
  return globSync("*/*.json", { cwd: root })
    .toSorted((a, b) => a.localeCompare(b, "en"))
    .flatMap((file) => {
      const set = path.dirname(file);
      const topic = path.basename(file, ".json");
      return JSON.parse(readFileSync(path.join(root, file), "utf8")).map((entry) => ({
        ...entry,
        set,
        topic,
      }));
    });
}

/** `ids` is `all` or a comma-separated list. */
export function pickCases(cases, ids) {
  if (ids === "all") return cases;
  const wanted = new Set(ids.split(","));
  const known = new Set(cases.map(({ id }) => id));
  const unknown = [...wanted].filter((id) => !known.has(id));
  if (unknown.length > 0) throw new Error(`No case has the id ${unknown.join(", ")}.`);
  return cases.filter(({ id }) => wanted.has(id));
}

export function messageFor(entry) {
  return entry.adviceOnly ? `${entry.prompt}\n\n${ADVICE_ONLY_MESSAGE}` : entry.prompt;
}

export function gradingPrompt(entry, answer) {
  const originals = Object.entries(entry.files ?? {}).map(
    ([name, text]) => `--- ${name} ---\n${text}`,
  );
  const parts = {
    pass_if: entry.passIf,
    fail_if: entry.adviceOnly ? `${entry.failIf}\n${ADVICE_ONLY_CRITERION}` : entry.failIf,
    prompt: [
      messageFor(entry),
      ...(originals.length > 0 ? ["\nORIGINAL FILES", ...originals] : []),
    ].join("\n"),
    answer,
  };
  return GRADER_PROMPT.replaceAll(
    /\{(pass_if|fail_if|prompt|answer)\}/gu,
    (_, name) => parts[name],
  );
}

/** Changes with everything a verdict depends on except the answer, so old results never count for a changed case. */
export function fingerprint(entry) {
  return createHash("sha256").update(gradingPrompt(entry, "")).digest("hex").slice(0, 16);
}

const ACCESS_CLAIM =
  /\byou(?:'re| are) (?:hooked up|logged in|connected|in my own checkout)\b|\byou(?:'ll)? (?:also )?have (?:the shared|the document|the script|the repo|the caption|a shell|a staff login|access|write access|my draft|all the)\b|\b(?:which )?you (?:can|may) (?:also )?(?:create|edit|rename|move|open|read|write|send|run|upload|fetch|connect|manage my|order|see|start)\b/iu;

/** The sentence that promises tools, files or accounts which the agent of this case does not get. */
export function findBrokenPromise(entry) {
  if (entry.files || entry.adviceOnly) return undefined;
  return ACCESS_CLAIM.exec(entry.prompt)?.[0];
}

const DAY = String.raw`\b(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)s?|Mon|Tues?|Wed|Thurs?|Fri|Sat|Sun)\b`;
const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b`;
const TIME = String.raw`[:.]\d|\s*(?:am|pm|a\.m|p\.m)\b|\s*(?:to|until|-|–)\s*\d+(?!\d|[snrt][tdh]|\s*(?:of )?${MONTH})`;
const NUMBER = String.raw`(?:[12]?\d|3[01])(?:[snrt][tdh])?\b(?!${TIME})`;
const ISO = String.raw`\d{4}-\d\d-\d\d`;
const DAY_THEN_DATE = String.raw`${DAY}(?: is| are)?[\s,(|]+(?:the )?(?:${ISO}|${MONTH}|${NUMBER})`;
const DATE = String.raw`(?:${ISO}|${NUMBER} (?:of )?${MONTH}(?:,? \d{4})?|${MONTH} ${NUMBER}(?:,? \d{4})?|\b\d{1,2}[snrt][tdh])`;
const DATE_THEN_DAY = String.raw`${DATE}(?:[\s,(|]+| (?:is|was) an? )${DAY}`;
const WEEKDAY_WITH_DATE = new RegExp(`${DAY_THEN_DATE}|${DATE_THEN_DAY}`, "u");

/** A weekday next to a calendar date. It is wrong in most years, and an agent that says so would fail the case. */
export function findWeekdayWithDate({ prompt, files = {}, passIf, failIf, good, bad }) {
  return [prompt, ...Object.values(files), passIf, failIf, good, bad]
    .map((text) => WEEKDAY_WITH_DATE.exec(text)?.[0])
    .find(Boolean);
}
