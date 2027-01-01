import type { Settings, Timer } from "./settings.ts";

export interface Review {
  repository: string;
  number: number;
  startedAt: number;
  runId: number;
  attempts: number;
}

interface Refusal {
  refusedAt: number;
  resetsAt: number | undefined;
}

export type RefusedReview = Review & Refusal;

export interface Alarm {
  until: number;
  ignoreBefore: number | undefined;
}

export interface NextAlarm extends Alarm {
  timer: Timer;
  tried: string[];
}

export interface Situation<Found extends Review> {
  refused: readonly (Found & Refusal)[];
  lost: readonly Found[];
  unchecked: readonly Found[];
  resultTimes: readonly number[];
  alarm: Alarm | undefined;
  ignoreBefore: number | undefined;
  tried: ReadonlySet<string>;
  now: number;
}

export interface Plan<Found extends Review> {
  running: Found[];
  start: Found[];
  notStarted: Found[];
  alarm: NextAlarm | undefined;
}

const at = (values: readonly number[], index: number) =>
  values[Math.min(index, values.length - 1)] as number;

const attemptKey = ({ runId, attempts }: Review) => `${String(runId)}.${String(attempts)}`;

const lastTriedAt = ({ startedAt, refusedAt = startedAt }: Review & Partial<Refusal>) =>
  Math.max(refusedAt, startedAt);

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

export function decideStarts<Found extends Review>(
  { refused, lost, unchecked, resultTimes, alarm, ignoreBefore, tried, now }: Situation<Found>,
  settings: Settings,
): Plan<Found> {
  const refusalsCountFrom = ignoreBefore ?? alarm?.ignoreBefore;
  const newest = refused.toSorted((left, right) => right.refusedAt - left.refusedAt)[0];
  const endsAt = newest === undefined ? now : limitEndsAt(newest, settings);
  const isOver =
    newest === undefined ||
    endsAt <= now ||
    newest.refusedAt < (refusalsCountFrom ?? 0) ||
    resultTimes.some((time) => time > newest.refusedAt + settings.reviewMaxMs);

  const mayStillRun = ({ startedAt }: Review) => now - startedAt < settings.reviewMaxMs;
  const running: Found[] = [
    ...refused.filter((review) => review.startedAt > review.refusedAt && mayStillRun(review)),
    ...lost.filter(mayStillRun),
  ];
  const resting = [...refused, ...lost, ...unchecked].filter((review) => !running.includes(review));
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
