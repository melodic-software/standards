import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

const SHARED_FOLDER = "components/lefthook";
const PROTECTED_TAGS = ["security", "guardrails", "gh-preflight"];
const HOOK_SWITCHES = ["skip", "only", "files"];
const COVERS_ALL = ["*", "**", "**/*"];

const asList = (value) => [value ?? []].flat();
const readYaml = (...segments) =>
  parse(readFileSync(path.join(...segments), "utf8"), { merge: true }) ?? {};
const jobsOf = (jobs) => asList(jobs).flatMap((job) => [job, ...jobsOf(job?.group?.jobs)]);
const isProtected = ({ tags }) => asList(tags).some((tag) => PROTECTED_TAGS.includes(tag));

export function findProtectedJobSettings(repoRoot, file, standardsRoot) {
  const shared = path.join(standardsRoot, SHARED_FOLDER);
  const slices = readYaml(shared, "default.yaml").extends.map((slice) => readYaml(shared, slice));
  return Object.entries(readYaml(repoRoot, file)).flatMap(([hook, settings]) => {
    const jobs = slices.flatMap((slice) => jobsOf(slice[hook]?.jobs)).filter(isProtected);
    if (jobs.length === 0) return [];
    const names = jobs.map(({ name }) => name);
    const labels = [...names, ...jobs.flatMap(({ tags }) => tags)];
    return [
      ...HOOK_SWITCHES.filter((key) => (settings?.[key] ?? false) !== false),
      ...asList(settings?.exclude)
        .filter((pattern) => COVERS_ALL.includes(pattern))
        .map((pattern) => `exclude: ${pattern}`),
      ...asList(settings?.exclude_tags)
        .filter((label) => labels.includes(label))
        .map((label) => `exclude_tags: ${label}`),
      ...jobsOf(settings?.jobs)
        .filter((job) => names.includes(job?.name))
        .map(({ name }) => `jobs: ${name}`),
    ].map((setting) => `${hook}.${setting}`);
  });
}
