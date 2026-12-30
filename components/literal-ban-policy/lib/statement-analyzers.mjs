import trustedActors from "../../trusted-actors/trusted-actors.json" with { type: "json" };

const KNOWN_ACCOUNT_ID_RE = new RegExp(
  String.raw`\b(?:${trustedActors.actors.map(({ id }) => id).join("|")})\b`,
  "u",
);
const LATEST_LABEL_RE = /\b(?:ubuntu|windows|macos)-latest\b/u;
const INLINE_LABEL_RE = new RegExp(
  String.raw`(?::\s*["']?|^\s*-\s*["']?|\[[^[\]]*)${LATEST_LABEL_RE.source}`,
  "u",
);

function matchesActionsLock(text) {
  const command = /\bgh\s+actions-lock\b(?!\\?`)/gu;
  const optionOrEnd = /--no-narrow|$/gmu;
  while (command.test(text)) {
    optionOrEnd.lastIndex = command.lastIndex;
    if (optionOrEnd.exec(text)[0] === "") return true;
    command.lastIndex = optionOrEnd.lastIndex;
  }
  return false;
}

function matchesFloatingRunner(text) {
  if (!LATEST_LABEL_RE.test(text)) return false;
  const runsOn = /\bruns-on:/gu;
  const labelOrEnd = new RegExp(`${LATEST_LABEL_RE.source}|$`, "gmu");
  while (runsOn.test(text)) {
    labelOrEnd.lastIndex = runsOn.lastIndex;
    if (labelOrEnd.exec(text)[0] !== "") return true;
    runsOn.lastIndex = labelOrEnd.lastIndex;
  }
  return INLINE_LABEL_RE.test(text);
}

export const STATEMENT_ANALYZERS = Object.freeze({
  "actions-lock-narrow": { mention: /actions-lock/u, matches: matchesActionsLock },
  "floating-runner-latest": { mention: LATEST_LABEL_RE, matches: matchesFloatingRunner },
  "known-account-id": {
    mention: KNOWN_ACCOUNT_ID_RE,
    matches: (text) => KNOWN_ACCOUNT_ID_RE.test(text),
  },
});
