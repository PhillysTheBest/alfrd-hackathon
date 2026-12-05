// Time helpers (CONTRACT §1). Dates are Europe/London local `YYYY-MM-DD` strings; we only do
// calendar arithmetic on them, so UTC midnight is used internally and no clock time is involved.

export class CoreError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERIOD = /^(\d{4})-W(\d{2})$/;

function clock(value: string): number {
  const m = HHMM.exec(value);
  if (!m) throw new CoreError('BAD_TIME', `Expected HH:MM, got "${value}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Minutes worked = (out - in) - break. Same-day shifts only. Throws BAD_TIME unless > 0. */
export function minutesWorked(time_in: string, time_out: string, break_minutes: number): number {
  const start = clock(time_in);
  const end = clock(time_out);
  if (end <= start) throw new CoreError('BAD_TIME', 'time_out must be after time_in');
  if (!Number.isInteger(break_minutes) || break_minutes < 0)
    throw new CoreError('BAD_TIME', 'break_minutes must be a whole number >= 0');
  const minutes = end - start - break_minutes;
  if (minutes <= 0) throw new CoreError('BAD_TIME', 'Break is as long as the shift');
  return minutes;
}

function utcDate(date: string): Date {
  const m = DATE.exec(date);
  if (!m) throw new CoreError('BAD_DATE', `Expected YYYY-MM-DD, got "${date}"`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.toISOString().slice(0, 10) !== date)
    throw new CoreError('BAD_DATE', `No such date "${date}"`);
  return d;
}

const DAY_MS = 86_400_000;

/** ISO-8601 week (Monday start), e.g. "2026-11-30" -> "2026-W49". */
export function isoWeek(date: string): string {
  const d = utcDate(date);
  const weekday = (d.getUTCDay() + 6) % 7; // Mon = 0
  const thursday = new Date(d.getTime() + (3 - weekday) * DAY_MS);
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / DAY_MS / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The seven dates (Mon..Sun) of an ISO week such as "2026-W49". */
export function datesInWeek(period: string): string[] {
  const m = PERIOD.exec(period);
  if (!m) throw new CoreError('BAD_PERIOD', `Expected YYYY-Www, got "${period}"`);
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4)); // always in week 1
  const monday1 = jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * DAY_MS;
  const monday = monday1 + (week - 1) * 7 * DAY_MS;
  const dates = Array.from({ length: 7 }, (_, i) =>
    new Date(monday + i * DAY_MS).toISOString().slice(0, 10),
  );
  if (week < 1 || isoWeek(dates[0]!) !== period)
    throw new CoreError('BAD_PERIOD', `No such week "${period}"`);
  return dates;
}
