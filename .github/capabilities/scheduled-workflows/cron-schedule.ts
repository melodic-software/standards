export interface ScheduleEntry {
  cron: string;
  timezone?: string;
}

const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
const LATE_START_MS = 3 * HOUR_MS;
export const MIN_WINDOW_MS = 24 * HOUR_MS;
const CRON_SEARCH_MS = 3 * 366 * 24 * HOUR_MS;
const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
const WEEKDAYS = "SUN MON TUE WED THU FRI SAT".split(" ");

function parseCronField(
  field: string,
  min: number,
  max: number,
  names: readonly string[] = [],
): Set<number> {
  const toNumber = (text: string): number => {
    const index = names.indexOf(text.toUpperCase());
    return index === -1 ? Number(text) : index + min;
  };
  const values = field.split(",").flatMap((part) => {
    const [range = "", every] = part.split("/");
    const [start = min, end = every === undefined ? start : max] =
      range === "*" ? [min, max] : range.split("-").map(toNumber);
    const step = Number(every ?? 1);
    const readable = /^(?:\*|\w+(?:-\w+)?)(?:\/\d+)?$/u.test(part);
    if (!(readable && start >= min && start <= end && end <= max && step > 0)) {
      throw new Error(`unsupported cron field '${field}'`);
    }
    const count = Math.floor((end - start) / step) + 1;
    return Array.from({ length: count }, (_, index) => start + index * step);
  });
  return new Set(values);
}

function cronMatcher(cron: string): (wallClock: Date) => boolean {
  const fields = cron.trim().split(/\s+/u);
  const [minute = "", hour = "", monthDay = "", month = "", weekday = ""] = fields;
  if (fields.length !== 5) throw new Error(`unsupported cron '${cron}'`);
  const minutes = parseCronField(minute, 0, 59);
  const hours = parseCronField(hour, 0, 23);
  const monthDays = parseCronField(monthDay, 1, 31);
  const months = parseCronField(month, 1, 12, MONTHS);
  const weekdays = parseCronField(weekday, 0, 6, WEEKDAYS);
  const eitherDay = !monthDay.startsWith("*") && !weekday.startsWith("*");
  return (at) => {
    const onMonthDay = monthDays.has(at.getUTCDate());
    const onWeekday = weekdays.has(at.getUTCDay());
    return (
      minutes.has(at.getUTCMinutes()) &&
      hours.has(at.getUTCHours()) &&
      months.has(at.getUTCMonth() + 1) &&
      (eitherDay ? onMonthDay || onWeekday : onMonthDay && onWeekday)
    );
  };
}

function wallClockIn(timeZone = "UTC"): (at: number) => Date {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    dateStyle: "medium",
    timeStyle: "medium",
  });
  return (at) => new Date(`${format.format(at)} UTC`);
}

export function twoCyclesAgo(schedule: readonly ScheduleEntry[], now: Date): Date {
  const latest = Math.floor((now.getTime() - LATE_START_MS) / MINUTE_MS) * MINUTE_MS;
  const entries = schedule.map(({ cron, timezone }) => ({
    matches: cronMatcher(cron),
    wallClock: wallClockIn(timezone),
  }));
  let dueTimes = 0;
  for (let at = latest; at > latest - CRON_SEARCH_MS; at -= MINUTE_MS) {
    if (!entries.some(({ matches, wallClock }) => matches(wallClock(at)))) continue;
    dueTimes += 1;
    if (dueTimes === 2) return new Date(Math.min(at, now.getTime() - MIN_WINDOW_MS));
  }
  throw new Error("the schedule is not due twice in three years");
}
