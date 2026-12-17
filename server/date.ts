import { Temporal as PolyfillTemporal } from 'temporal-polyfill';

const TemporalApi: typeof PolyfillTemporal =
  (globalThis as unknown as { Temporal?: typeof PolyfillTemporal }).Temporal ?? PolyfillTemporal;

export { TemporalApi as Temporal };

const PLAIN_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLAIN_YEAR_MONTH_RE = /^\d{4}-\d{2}$/;

export function parsePlainDate(value: string | null | undefined): PolyfillTemporal.PlainDate | null {
  if (!value || !PLAIN_DATE_RE.test(value)) return null;
  try {
    return TemporalApi.PlainDate.from(value, { overflow: 'reject' });
  } catch {
    return null;
  }
}

export function parsePlainYearMonth(value: string | null | undefined): PolyfillTemporal.PlainYearMonth | null {
  if (!value || !PLAIN_YEAR_MONTH_RE.test(value)) return null;
  try {
    return TemporalApi.PlainYearMonth.from(value, { overflow: 'reject' });
  } catch {
    return null;
  }
}

export function getServerToday(): string {
  return TemporalApi.Now.plainDateISO().toString();
}

export function getClientToday(headerDate?: string | null): string {
  const parsed = parsePlainDate(headerDate);
  const serverToday = TemporalApi.Now.plainDateISO();
  if (!parsed) return serverToday.toString();

  const diff = Math.abs(serverToday.until(parsed, { largestUnit: 'days' }).days);
  if (diff <= 2) {
    return parsed.toString();
  }
  return serverToday.toString();
}

export function addDays(dateStr: string, days: number): string {
  const d = TemporalApi.PlainDate.from(dateStr);
  return d.add({ days }).toString();
}

export function daysBetween(startStr: string, endStr: string): number {
  const start = TemporalApi.PlainDate.from(startStr);
  const end = TemporalApi.PlainDate.from(endStr);
  return start.until(end, { largestUnit: 'days' }).days;
}

export function startOfWeekMonday(dateStr: string): string {
  const d = TemporalApi.PlainDate.from(dateStr);
  // dayOfWeek: 1 = Monday ... 7 = Sunday
  return d.subtract({ days: d.dayOfWeek - 1 }).toString();
}

export function isValidDeadline(value: string | null | undefined): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (PLAIN_DATE_RE.test(value)) {
    return parsePlainDate(value) !== null;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) {
    try {
      TemporalApi.PlainDateTime.from(value, { overflow: 'reject' });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Compares an ISO completion instant against a location-agnostic deadline string.
 * Interprets the deadline in the caller's timezone offset if provided, else UTC/server local.
 */
export function isCompletedOnTime(
  completedAtIso: string | null,
  deadline: string | null,
  timeZone = 'UTC',
): boolean | null {
  if (!completedAtIso || !deadline) return null;
  try {
    const completedInstant = TemporalApi.Instant.from(completedAtIso);
    const plainDateTimeStr = deadline.includes('T') ? deadline : `${deadline}T23:59:59`;
    const pdt = TemporalApi.PlainDateTime.from(plainDateTimeStr);
    let tz = timeZone;
    try {
      TemporalApi.Now.zonedDateTimeISO(tz);
    } catch {
      tz = 'UTC';
    }
    const deadlineInstant = pdt.toZonedDateTime(tz).toInstant();
    return TemporalApi.Instant.compare(completedInstant, deadlineInstant) <= 0;
  } catch {
    return null;
  }
}
