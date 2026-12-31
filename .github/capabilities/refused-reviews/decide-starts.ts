import type { Settings, Timer } from "./settings.ts";

export interface RefusedReview {
  repository: string;
  number: number;
  refusedAt: number;
  resetsAt: number | undefined;
  startedAt: number;
  runId: number;
  attempts: number;
}

export interface Alarm {
  until: number;
  ignoreBefore: number | undefined;
}

export interface NextAlarm extends Alarm {
  timer: Timer;
  tried: string[];
}

export interface Situation<Review extends RefusedReview> {
  refused: readonly Review[];
  resultTimes: readonly number[];
  alarm: Alarm | undefined;
  ignoreBefore: number | undefined;
  tried: ReadonlySet<string>;
  now: number;
}

export interface Plan<Review extends RefusedReview> {
  running: Review[];
  start: Review[];
  notStarted: Review[];
  alarm: NextAlarm | undefined;
}

const at = (values: readonly number[], index: number) =>
  values[Math.min(index, values.length - 1)] as number;

const attemptKey = ({ runId, attempts }: RefusedReview) => `${String(runId)}.${String(attempts)}`;

const lastTriedAt = (review: RefusedReview) => Math.max(review.refusedAt, review.startedAt);

export function limitEndsAt(
  { refusedAt, resetsAt, attempts }: RefusedReview,
  settings: Settings,
): number {
  if (resetsAt !== undefined && resetsAt > refusedAt) return resetsAt;
  return refusedAt + at(settings.unknownResetWaitMs, attempts - 1);
}

export function nextLookAt(startedAt: number, now: number, settings: Settings): number {
  let look = 0;
  let lookAt = startedAt + at(settings.recheckMs, look);
  while (lookAt <= now) {
    look += 1;
    lookAt += at(settings.recheckMs, look);
  }
  return Math.min(now + at(settings.recheckMs, look), startedAt + settings.reviewMaxMs);
}

export function decideStarts<Review extends RefusedReview>(
  { refused, resultTimes, alarm, ignoreBefore, tried, now }: Situation<Review>,
  settings: Settings,
): Plan<Review> {
  const newest = refused.toSorted((left, right) => right.refusedAt - left.refusedAt)[0];
  if (newest === undefined) return { running: [], start: [], notStarted: [], alarm: undefined };

  const refusalsCountFrom = ignoreBefore ?? alarm?.ignoreBefore;
  const endsAt = limitEndsAt(newest, settings);
  const isOver =
    endsAt <= now ||
    newest.refusedAt < (refusalsCountFrom ?? 0) ||
    resultTimes.some((time) => time > newest.refusedAt + settings.reviewMaxMs);

  const isRunning = ({ startedAt, refusedAt }: Review) =>
    startedAt > refusedAt && now - startedAt < settings.reviewMaxMs;
  const running = refused.filter(isRunning);
  const resting = refused.filter((review) => !isRunning(review));
  const notStarted = resting.filter((review) => tried.has(attemptKey(review)));
  const ready = resting
    .filter((review) => !tried.has(attemptKey(review)))
    .toSorted((left, right) => lastTriedAt(left) - lastTriedAt(right));
  const free = Math.max(0, settings.reviewsAtOnce - running.length);
  const start = isOver ? ready.slice(0, free) : [];

  const until = Math.min(
    ...running.map(({ startedAt }) => nextLookAt(startedAt, now, settings)),
    ...start.map(() => nextLookAt(now, now, settings)),
    ...(isOver ? [] : [endsAt]),
  );
  if (until === Number.POSITIVE_INFINITY) {
    return { running, start, notStarted, alarm: undefined };
  }
  const isSet =
    alarm !== undefined &&
    alarm.until > now &&
    alarm.until <= until &&
    alarm.ignoreBefore === refusalsCountFrom;
  const timer =
    settings.timers.find(({ ms }) => ms <= until - now) ?? (settings.timers.at(-1) as Timer);
  return {
    running,
    start,
    notStarted,
    alarm: isSet
      ? undefined
      : {
          until,
          ignoreBefore: refusalsCountFrom,
          timer,
          tried: [...notStarted, ...start].map(attemptKey),
        },
  };
}
