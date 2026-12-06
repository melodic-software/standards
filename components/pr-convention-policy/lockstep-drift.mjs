#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parseCompositeSections } from "./lockstep-behavior.mjs";
import {
  checkCopies,
  checkFleet,
  checkGeneratedTemplate,
  checkPinnedComposite,
  checkPinnedReusable,
} from "./lockstep-checks.mjs";
import {
  COMPOSITE_DIRECTORY,
  CONSUMER_REPOSITORIES,
  COPY_SOURCES,
  contentsUrl,
  DriftError,
  FACTORY_CHECKS_WORKFLOW,
  FetchError,
  MODES,
  REPORT_DIRECTORY,
  REUSABLE_PATH,
} from "./lockstep-constants.mjs";
import {
  cachedFetcher,
  fetchText,
  fetchTextOrNull,
  readCommittedTemplates,
  readGateComposite,
  requirePinScanToken,
  resolveConsumerArtifact,
} from "./lockstep-github.mjs";
import { maskCode } from "./lockstep-markdown.mjs";
import {
  assertCompositeIssueRefDefault,
  assertCompositeVerdictReads,
  detectArtifactPin,
  parseCallerPin,
  parseCompositeNegation,
  parseCompositeNonClosing,
  parseCompositePatterns,
  parseCompositeRequireScope,
  parseCompositeTypes,
  parseGatePatterns,
  parseGateSections,
  parseMarkdownHeadings,
  parseValidatorNegation,
  parseValidatorNonClosing,
  parseValidatorPatterns,
  parseValidatorSections,
} from "./lockstep-parsers.mjs";
import { parseUniqueJson } from "./pr-convention-policy.mjs";

const MODULE_DIRECTORY = import.meta.dirname;
const POLICY_PATH = path.join(MODULE_DIRECTORY, "policy.json");

export {
  assertCompositeIssueRefDefault,
  assertCompositeVerdictReads,
  COMPOSITE_DIRECTORY,
  CONSUMER_REPOSITORIES,
  COPY_SOURCES,
  checkCopies,
  checkFleet,
  checkGeneratedTemplate,
  checkPinnedComposite,
  checkPinnedReusable,
  DriftError,
  detectArtifactPin,
  FACTORY_CHECKS_WORKFLOW,
  FetchError,
  MODES,
  maskCode,
  parseCallerPin,
  parseCompositeNegation,
  parseCompositeNonClosing,
  parseCompositePatterns,
  parseCompositeRequireScope,
  parseCompositeSections,
  parseCompositeTypes,
  parseGatePatterns,
  parseGateSections,
  parseMarkdownHeadings,
  parseValidatorNegation,
  parseValidatorNonClosing,
  parseValidatorPatterns,
  parseValidatorSections,
  REPORT_DIRECTORY,
  readGateComposite,
  requirePinScanToken,
  resolveConsumerArtifact,
};

export function parseMode(argv) {
  if (argv.length !== 1 || !MODES.includes(argv[0])) {
    throw new Error(`usage: lockstep-drift.mjs <${MODES.join("|")}>`);
  }
  return argv[0];
}

async function readPolicy() {
  return parseUniqueJson(await readFile(POLICY_PATH, "utf8"), POLICY_PATH);
}

export async function runCopyCheck() {
  const policy = await readPolicy();
  const orgTemplate = await fetchText(COPY_SOURCES.orgTemplate);
  const committedTemplates = await readCommittedTemplates();
  return [
    ...checkCopies(policy, {
      ...(await readGateComposite(fetchTextOrNull)),
      hookValidator: await fetchText(COPY_SOURCES.hookValidator),
      orgTemplate,
    }),
    ...checkGeneratedTemplate(policy, orgTemplate, committedTemplates),
  ];
}

export async function runPinScan(env = process.env) {
  requirePinScanToken(env);
  const policy = await readPolicy();
  const cachedText = cachedFetcher(fetchText);
  const errors = [];

  const resolutions = new Map();
  for (const repo of CONSUMER_REPOSITORIES) {
    try {
      const found = await resolveConsumerArtifact(repo, cachedText);
      if (found.kind === "none") {
        resolutions.set(repo, found);
        continue;
      }
      if (found.kind === "composite") {
        const source = found.local ? repo : "ci-workflows";
        const ref = found.sha;
        resolutions.set(repo, {
          kind: "composite",
          sha: found.sha,
          runSh: await cachedText(contentsUrl(source, ref, `${COMPOSITE_DIRECTORY}/run.sh`)),
          actionYml: await cachedText(
            contentsUrl(source, ref, `${COMPOSITE_DIRECTORY}/action.yml`),
          ),
        });
        continue;
      }
      resolutions.set(repo, {
        kind: "reusable",
        sha: found.sha,
        reusable: await cachedText(contentsUrl("ci-workflows", found.sha, REUSABLE_PATH)),
      });
    } catch (error) {
      if (!(error instanceof FetchError) && !(error instanceof DriftError)) {
        throw error;
      }
      resolutions.set(repo, { kind: "unresolved" });
      errors.push(`caller ${repo}: ${error.message}`);
    }
  }

  errors.push(...checkFleet(policy, resolutions));
  return errors;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const mode = parseMode(process.argv.slice(2));
    const errors = await (mode === "copies" ? runCopyCheck() : runPinScan());
    if (errors.length > 0) {
      for (const message of errors) {
        // biome-ignore lint/suspicious/noConsole: CLI drift output is this script's interface
        console.error(`drift: ${message}`);
      }
      process.exit(1);
    }
    // biome-ignore lint/suspicious/noConsole: CLI success line is this script's interface
    console.log(
      `pr-convention lockstep: every ${mode === "copies" ? "copy" : "consumer pin"} matches policy.json`,
    );
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: CLI failure output is this script's interface
    console.error(error.message);
    process.exit(1);
  }
}
