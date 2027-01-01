const WINDOWS = { fiveHour: "5-hour limit", weekly: "weekly limit" };

const inPercent = (share) => `${Number((100 * share).toFixed(1))} %`;

/** Keeps the newest usage that any reply reported. `maxPercent` holds for each limit of the subscription. */
export function createUsageMeter(maxPercent) {
  const max = Number(maxPercent) / 100;
  if (!(max > 0 && max <= 1)) {
    throw new Error(
      `The highest usage must be above 0 and at most 100 percent, not "${maxPercent}".`,
    );
  }
  let latest = {};
  return {
    watch: (ask) => async (request) => {
      const reply = await ask(request);
      latest = { ...latest, ...reply.usage };
      return reply;
    },
    describe: () =>
      Object.entries(WINDOWS)
        .map(([key, name]) =>
          key in latest ? `${name} ${inPercent(latest[key])} used` : `${name} unknown, not checked`,
        )
        .join(", "),
    reasonToStop() {
      const passed = Object.keys(WINDOWS).find((key) => latest[key] > max);
      return (
        passed &&
        `${WINDOWS[passed]} ${inPercent(latest[passed])} used, more than the allowed ${inPercent(max)}`
      );
    },
  };
}
