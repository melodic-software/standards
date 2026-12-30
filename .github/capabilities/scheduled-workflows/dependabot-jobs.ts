import type { GhApi } from "../shared/github.ts";
import { OWNER } from "../shared/github.ts";
import { HOUR_MS } from "./cron-schedule.ts";
import {
  describeUpdateJob,
  type RegisteredWorkflow,
  type ScheduledRun,
  UPDATE_RUNS_THAT_FAIL,
} from "./report-format.ts";

interface UpdateRun extends ScheduledRun {
  name: string;
}

const WORKFLOW_PATH = "dynamic/dependabot/dependabot-updates";
const TWO_WEEKLY_RUNS_MS = 15 * 24 * HOUR_MS;
const ONE_WEEKLY_RUN_MS = 8 * 24 * HOUR_MS;

const jobOf = ({ name }: UpdateRun): string => name.replace(/ - Update #\d+$/u, "");

export function listFailingUpdateJobs(
  gh: GhApi,
  repository: string,
  registered: ReadonlyMap<string, RegisteredWorkflow>,
  now: Date,
): { job: string; row: string }[] | undefined {
  const workflow = registered.get(WORKFLOW_PATH);
  if (workflow?.state !== "active") return undefined;
  const since = new Date(now.getTime() - TWO_WEEKLY_RUNS_MS).toISOString();
  const listRuns = (status: string) => {
    const query = `status=${status}&created=${encodeURIComponent(`>=${since}`)}&per_page=100`;
    const response = gh([
      `repos/${OWNER}/${repository}/actions/workflows/${String(workflow.id)}/runs?${query}`,
    ]) as { workflow_runs: UpdateRun[] };
    return response.workflow_runs;
  };
  const repeated = [...Map.groupBy(listRuns("failure"), jobOf)].filter(
    ([, [newest, ...older]]) =>
      newest &&
      older.length >= UPDATE_RUNS_THAT_FAIL - 1 &&
      new Date(newest.created_at).getTime() >= now.getTime() - ONE_WEEKLY_RUN_MS,
  );
  if (repeated.length === 0) return [];
  const successes = Map.groupBy(listRuns("success"), jobOf);
  return repeated.flatMap(([job, failures]) => {
    const [newest] = failures;
    const oldestThatCounts = failures[UPDATE_RUNS_THAT_FAIL - 1];
    const lastSuccess = successes.get(job)?.[0];
    if (!(newest && oldestThatCounts)) return [];
    if (lastSuccess && new Date(lastSuccess.created_at) > new Date(oldestThatCounts.created_at)) {
      return [];
    }
    return [{ job, row: describeUpdateJob(repository, job, newest, lastSuccess) }];
  });
}
