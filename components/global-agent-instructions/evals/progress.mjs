const SECONDS_PER_RUN = 15;
const RUNS_PER_LINE = 20;
const RUNS_PER_WORKER_BEFORE_WARNING = 5;
const MINUTE = 60_000;

export const expectedDuration = (runs, workers) => (runs * SECONDS_PER_RUN * 1000) / workers;

export function measureSpeed({ finished, left, startedAt, now }) {
  const elapsed = now - startedAt;
  return {
    elapsed,
    perMinute: (finished * MINUTE) / elapsed,
    end: now + (left * elapsed) / finished,
  };
}

function inHours(duration) {
  const minutes = Math.ceil(duration / MINUTE);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const inUtc = (time) => `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;

export function describePlan({ runs, earlier, workers }) {
  const goingOn = earlier > 0 ? ` after ${earlier} earlier ones` : "";
  const duration = inHours(expectedDuration(runs, workers));
  return `Planned: ${runs} agent runs${goingOn}, workers: ${workers}, expected duration: ${duration} (${SECONDS_PER_RUN} s for each run). Retests come on top.`;
}

export function createProgress({
  runs,
  earlier,
  workers,
  endsAt,
  describeUsage,
  log,
  now = Date.now,
}) {
  const startedAt = now();
  let planned = runs;
  let finished = 0;
  let warned = false;
  return {
    addRetests(count) {
      planned += count;
    },
    finishRun() {
      finished += 1;
      const left = planned - finished;
      const { elapsed, perMinute, end } = measureSpeed({ finished, left, startedAt, now: now() });
      const speed = `${perMinute.toFixed(1)} runs per minute`;
      if ((earlier + finished) % RUNS_PER_LINE === 0) {
        log(
          `${earlier + finished} of ${earlier + planned} agent runs, ${inHours(elapsed)} elapsed, ${speed}, expected end ${inUtc(end)}, ${describeUsage()}`,
        );
      }
      if (!warned && end > endsAt && finished >= workers * RUNS_PER_WORKER_BEFORE_WARNING) {
        warned = true;
        log(
          `::warning::The comparison will probably end unfinished: at ${speed} it needs until ${inUtc(end)}, but its deadline is ${inUtc(endsAt)}.`,
        );
      }
    },
  };
}
