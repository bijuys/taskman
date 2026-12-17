import type * as TemporalTypes from 'temporal-polyfill';

function getTemporal(): typeof TemporalTypes.Temporal {
  return (globalThis as unknown as { Temporal: typeof TemporalTypes.Temporal }).Temporal;
}

export function todayPlainDateString(): string {
  return getTemporal().Now.plainDateISO().toString();
}

export function currentYearMonthString(): string {
  return getTemporal().Now.plainDateISO().toPlainYearMonth().toString();
}

export function shiftPlainDate(dateStr: string, days: number): string {
  const T = getTemporal();
  return T.PlainDate.from(dateStr).add({ days }).toString();
}

export function shiftYearMonth(monthStr: string, months: number): string {
  const T = getTemporal();
  return T.PlainYearMonth.from(monthStr).add({ months }).toString();
}

export function formatReadableDate(dateStr: string, todayStr?: string): string {
  const T = getTemporal();
  const date = T.PlainDate.from(dateStr);
  if (todayStr) {
    const today = T.PlainDate.from(todayStr);
    const diff = today.until(date, { largestUnit: 'days' }).days;
    if (diff === 0) return `Today · ${date.toLocaleString('en-US', { month: 'short', day: 'numeric' })}`;
    if (diff === 1) return `Tomorrow · ${date.toLocaleString('en-US', { month: 'short', day: 'numeric' })}`;
    if (diff === -1) return `Yesterday · ${date.toLocaleString('en-US', { month: 'short', day: 'numeric' })}`;
  }
  return date.toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatShortDate(dateStr: string): string {
  const T = getTemporal();
  return T.PlainDate.from(dateStr).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

export function formatMonthTitle(monthStr: string): string {
  const T = getTemporal();
  const ym = T.PlainYearMonth.from(monthStr);
  return ym.toPlainDate({ day: 1 }).toLocaleString('en-US', {
    month: 'long',
    year: 'numeric',
  });
}

export function formatDeadlineInfo(
  deadline: string | null,
  status: 'pending' | 'completed' | 'rolled_over',
): { text: string; overdue: boolean; dueSoon: boolean } | null {
  if (!deadline) return null;
  const T = getTemporal();
  try {
    const tz = T.Now.timeZoneId();
    const hasTime = deadline.includes('T');
    const pdt = T.PlainDateTime.from(hasTime ? deadline : `${deadline}T23:59:59`);
    const deadlineZoned = pdt.toZonedDateTime(tz);
    const nowZoned = T.Now.zonedDateTimeISO(tz);

    const formatted = hasTime
      ? pdt.toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })
      : pdt.toPlainDate().toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
        });

    if (status === 'completed') {
      return { text: `Due ${formatted}`, overdue: false, dueSoon: false };
    }

    const diffMinutes = Math.round(nowZoned.until(deadlineZoned, { largestUnit: 'minutes' }).minutes);
    if (diffMinutes < 0) {
      return { text: `Overdue (${formatted})`, overdue: true, dueSoon: false };
    }
    if (diffMinutes <= 180) {
      return { text: `Due soon · ${formatted}`, overdue: false, dueSoon: true };
    }
    return { text: `Due ${formatted}`, overdue: false, dueSoon: false };
  } catch {
    return { text: `Due ${deadline}`, overdue: false, dueSoon: false };
  }
}

export function formatTimeFromIso(iso: string | null): string {
  if (!iso) return '';
  try {
    const T = getTemporal();
    const instant = T.Instant.from(iso);
    const zoned = instant.toZonedDateTimeISO(T.Now.timeZoneId());
    return zoned.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function getMonthGridDates(monthStr: string): Array<{ date: string; day: number; inMonth: boolean }> {
  const T = getTemporal();
  const ym = T.PlainYearMonth.from(monthStr);
  const firstDay = ym.toPlainDate({ day: 1 });
  // Start grid on Sunday (dayOfWeek 7 -> 0 offset; 1..6 -> 1..6 offset)
  const leadingBlankDays = firstDay.dayOfWeek % 7;
  const start = firstDay.subtract({ days: leadingBlankDays });
  const totalCells = leadingBlankDays + ym.daysInMonth > 35 ? 42 : 35;

  const cells: Array<{ date: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < totalCells; i += 1) {
    const current = start.add({ days: i });
    cells.push({
      date: current.toString(),
      day: current.day,
      inMonth: current.year === ym.year && current.month === ym.month,
    });
  }
  return cells;
}
