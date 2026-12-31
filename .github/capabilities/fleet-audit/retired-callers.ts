import { type GhApi, OWNER } from "../shared/github.ts";

const FILE_QUERY =
  "query($owner: String!, $name: String!, $expression: String!) { repository(owner: $owner, name: $name) { object(expression: $expression) { oid } } }";

function hasFile(gh: GhApi, target: string, file: string): boolean {
  const [owner = "", name = ""] = target.split("/");
  const { data } = gh([
    "graphql",
    ...["-f", `query=${FILE_QUERY}`],
    ...["-f", `owner=${owner}`],
    ...["-f", `name=${name}`],
    ...["-f", `expression=HEAD:${file}`],
  ]) as { data: { repository: { object: unknown } } };
  return data.repository.object !== null;
}

/**
 * Asks each sync target for each retired `workflow_run` caller. A target that cannot be read leaves
 * the caller unknown, never gone. The result names no target, because some are private.
 */
export function findGoneCallers(
  callers: readonly string[],
  targets: readonly string[],
  ghFor: (isPrivate: boolean) => GhApi,
  privateNames: readonly string[],
): { gone: string[]; problems: string[] } {
  const gone: string[] = [];
  const problems: string[] = [];
  for (const caller of callers) {
    let unread = 0;
    const isHeld = targets.some((target) => {
      const gh = ghFor(privateNames.some((name) => target === `${OWNER}/${name}`));
      try {
        return hasFile(gh, target, `.github/workflows/${caller}`);
      } catch {
        unread += 1;
        return false;
      }
    });
    if (isHeld) continue;
    if (unread === 0) {
      gone.push(
        `No sync target has .github/workflows/${caller} any more. Fix: in one change, delete ${caller} from rules.dangerous-triggers.ignore in .github/zizmor.yaml and from retiredWorkflowRunCallers in distribution/dest-paths.json.`,
      );
    } else {
      problems.push(
        `Whether ${caller} is gone from every sync target is unknown: ${String(unread)} could not be read. Fix: re-run this job. Removing the ignore entry without this answer is not a fix.`,
      );
    }
  }
  return { gone, problems };
}
