import source from "./settings.json" with { type: "json" };

const MINUTE_MS = 60_000;

export interface Timer {
  environment: string;
  minutes: number;
  ms: number;
}

const toMs = (minutes: number) => minutes * MINUTE_MS;

export const settings = {
  timers: source.timerMinutes
    .toSorted((left, right) => right - left)
    .map(
      (minutes): Timer => ({
        environment: `${source.timerEnvironmentPrefix}${String(minutes)}`,
        minutes,
        ms: toMs(minutes),
      }),
    ),
  unknownResetWaitMs: source.unknownResetWaitMinutes.map(toMs),
  recheckMs: source.recheckMinutes.map(toMs),
  reviewMaxMs: toMs(source.reviewMaxMinutes),
  reviewsAtOnce: source.reviewsAtOnce,
  reviewOnPushRepositories: source.reviewOnPushRepositories,
};

export type Settings = typeof settings;
