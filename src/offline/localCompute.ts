import type * as TemporalTypes from 'temporal-polyfill';
import type {
  AnalyticsPeriod,
  AnalyticsReport,
  CalendarDayStat,
  CalendarMonthResponse,
  Category,
  CategoryBreakdown,
  DayTasksResponse,
  GrowthAssessment,
  PeriodBucket,
  Priority,
  PriorityBreakdown,
  Project,
  ProjectBreakdown,
  Task,
} from '../types';
import { shiftPlainDate } from '../utils/dates';

function getTemporal(): typeof TemporalTypes.Temporal {
  return (globalThis as unknown as { Temporal: typeof TemporalTypes.Temporal }).Temporal;
}

const STATUS_RANK: Record<Task['status'], number> = {
  pending: 0,
  rolled_over: 1,
  completed: 2,
};

const PRIORITY_RANK: Record<Priority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export function sortTasksForDay(tasks: Task[]): Task[] {
  return tasks.toSorted(
    (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      a.sortOrder - b.sortOrder ||
      a.createdAt.localeCompare(b.createdAt),
  );
}

export function buildOfflineDayResponse(
  allTasks: Task[],
  date: string,
  todayStr: string,
): DayTasksResponse {
  const byId = new Map<string, Task>();
  for (const task of allTasks) {
    if (task.scheduledDate === date) {
      byId.set(task.id, task);
    }
  }

  // When viewing Today offline before the server has run rollover for the new day,
  // keep unrolled pending auto-rollover tasks from earlier days visible and actionable.
  let pendingCarryCount = 0;
  if (date === todayStr) {
    for (const task of allTasks) {
      if (
        task.status === 'pending' &&
        task.autoRollover &&
        !task.carriedToTaskId &&
        task.scheduledDate < todayStr &&
        !byId.has(task.id)
      ) {
        byId.set(task.id, task);
        pendingCarryCount += 1;
      }
    }
  }

  const tasks = sortTasksForDay([...byId.values()]);
  const total = tasks.length;
  const completed = tasks.filter((t) => t.status === 'completed').length;
  const rolledOver = tasks.filter((t) => t.status === 'rolled_over').length;

  return {
    date,
    today: todayStr,
    rolledOverThisCheck: pendingCarryCount,
    summary: {
      total,
      completed,
      pending: total - completed,
      rolledOver,
    },
    tasks,
  };
}

export function buildOfflineCalendarMonth(
  allTasks: Task[],
  month: string,
  todayStr: string,
): CalendarMonthResponse {
  const T = getTemporal();
  const ym = T.PlainYearMonth.from(month);
  const startDate = ym.toPlainDate({ day: 1 }).toString();
  const endDate = ym.toPlainDate({ day: ym.daysInMonth }).toString();

  const grouped = new Map<string, Task[]>();
  for (const task of allTasks) {
    if (task.scheduledDate < startDate || task.scheduledDate > endDate) continue;
    const list = grouped.get(task.scheduledDate);
    if (list) list.push(task);
    else grouped.set(task.scheduledDate, [task]);
  }

  const days: Record<string, CalendarDayStat> = {};
  let monthTotal = 0;
  let monthCompleted = 0;
  let greenDays = 0;
  let pendingDays = 0;

  for (const [date, dayTasks] of grouped) {
    if (dayTasks.length === 0) continue;
    const total = dayTasks.length;
    const completed = dayTasks.filter((t) => t.status === 'completed').length;
    const rolledOver = dayTasks.filter((t) => t.status === 'rolled_over').length;
    const pending = total - completed;
    const completionRate = Math.round((completed / total) * 1000) / 10;
    const incompletionPct = Math.round((pending / total) * 1000) / 10;

    days[date] = {
      date,
      total,
      completed,
      pending,
      rolledOver,
      completionRate,
      incompletionPct,
    };

    monthTotal += total;
    monthCompleted += completed;
    if (pending === 0) greenDays += 1;
    else pendingDays += 1;
  }

  return {
    month: ym.toString(),
    today: todayStr,
    daysInMonth: ym.daysInMonth,
    firstWeekday: ym.toPlainDate({ day: 1 }).dayOfWeek,
    summary: {
      total: monthTotal,
      completed: monthCompleted,
      pending: monthTotal - monthCompleted,
      greenDays,
      pendingDays,
    },
    days,
  };
}

export function enrichCategoryCounts(categories: Category[], tasks: Task[]): Category[] {
  const counts = new Map<string, { total: number; pending: number }>();
  for (const task of tasks) {
    if (!task.categoryId) continue;
    const entry = counts.get(task.categoryId) ?? { total: 0, pending: 0 };
    entry.total += 1;
    if (task.status === 'pending') entry.pending += 1;
    counts.set(task.categoryId, entry);
  }
  return categories.map((cat) => {
    const stat = counts.get(cat.id) ?? { total: 0, pending: 0 };
    return {
      ...cat,
      totalCount: stat.total,
      pendingCount: stat.pending,
    };
  });
}

export function enrichProjectCounts(projects: Project[], tasks: Task[]): Project[] {
  const counts = new Map<string, { total: number; pending: number }>();
  for (const task of tasks) {
    if (!task.projectId) continue;
    const entry = counts.get(task.projectId) ?? { total: 0, pending: 0 };
    entry.total += 1;
    if (task.status === 'pending') entry.pending += 1;
    counts.set(task.projectId, entry);
  }
  return projects.map((proj) => {
    const stat = counts.get(proj.id) ?? { total: 0, pending: 0 };
    return {
      ...proj,
      totalCount: stat.total,
      pendingCount: stat.pending,
    };
  });
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function startOfWeekMonday(dateStr: string): string {
  const T = getTemporal();
  const d = T.PlainDate.from(dateStr);
  return d.subtract({ days: d.dayOfWeek - 1 }).toString();
}

function isCompletedOnTime(
  completedAt: string | null,
  deadline: string | null,
  timeZone: string,
): boolean | null {
  if (!completedAt || !deadline) return null;
  try {
    const T = getTemporal();
    const completedInstant = T.Instant.from(completedAt);
    const hasTime = deadline.includes('T');
    const pdt = T.PlainDateTime.from(hasTime ? deadline : `${deadline}T23:59:59`);
    const deadlineInstant = pdt.toZonedDateTime(timeZone).toInstant();
    return T.Instant.compare(completedInstant, deadlineInstant) <= 0;
  } catch {
    return null;
  }
}

function buildAnalyticsBuckets(
  period: AnalyticsPeriod,
  todayStr: string,
  allTasks: Task[],
): PeriodBucket[] {
  const T = getTemporal();
  const today = T.PlainDate.from(todayStr);

  if (period === 'day') {
    const buckets: PeriodBucket[] = [];
    for (let offset = -13; offset <= 0; offset += 1) {
      const d = today.add({ days: offset });
      const key = d.toString();
      buckets.push({
        key,
        label: d.toLocaleString('en-US', { month: 'short', day: 'numeric' }),
        shortLabel: `${d.toLocaleString('en-US', { weekday: 'narrow' })} ${d.day}`,
        startDate: key,
        endDate: key,
        total: 0,
        completed: 0,
        pending: 0,
        rolledOver: 0,
        completionRate: null,
        onTimeCount: 0,
        onTimeEligible: 0,
      });
    }
    return buckets;
  }

  if (period === 'week') {
    const currentMonday = T.PlainDate.from(startOfWeekMonday(todayStr));
    const buckets: PeriodBucket[] = [];
    for (let offset = -11; offset <= 0; offset += 1) {
      const start = currentMonday.add({ weeks: offset });
      const end = start.add({ days: 6 });
      const startStr = start.toString();
      const startLabel = start.toLocaleString('en-US', { month: 'short', day: 'numeric' });
      const endLabel = end.toLocaleString('en-US', { day: 'numeric' });
      buckets.push({
        key: startStr,
        label: `${startLabel}–${endLabel}`,
        shortLabel: startLabel,
        startDate: startStr,
        endDate: end.toString(),
        total: 0,
        completed: 0,
        pending: 0,
        rolledOver: 0,
        completionRate: null,
        onTimeCount: 0,
        onTimeEligible: 0,
      });
    }
    return buckets;
  }

  if (period === 'month') {
    const currentYm = today.toPlainYearMonth();
    const buckets: PeriodBucket[] = [];
    for (let offset = -11; offset <= 0; offset += 1) {
      const ym = currentYm.add({ months: offset });
      const start = ym.toPlainDate({ day: 1 });
      const end = ym.toPlainDate({ day: ym.daysInMonth });
      buckets.push({
        key: ym.toString(),
        label: start.toLocaleString('en-US', { month: 'short', year: 'numeric' }),
        shortLabel: start.toLocaleString('en-US', { month: 'short' }),
        startDate: start.toString(),
        endDate: end.toString(),
        total: 0,
        completed: 0,
        pending: 0,
        rolledOver: 0,
        completionRate: null,
        onTimeCount: 0,
        onTimeEligible: 0,
      });
    }
    return buckets;
  }

  let minYear = today.year - 2;
  let maxYear = today.year;
  for (const t of allTasks) {
    const year = Number(t.scheduledDate.slice(0, 4));
    if (year < minYear) minYear = year;
    if (year > maxYear) maxYear = year;
  }
  const buckets: PeriodBucket[] = [];
  for (let y = minYear; y <= maxYear; y += 1) {
    const key = String(y);
    buckets.push({
      key,
      label: key,
      shortLabel: key,
      startDate: `${key}-01-01`,
      endDate: `${key}-12-31`,
      total: 0,
      completed: 0,
      pending: 0,
      rolledOver: 0,
      completionRate: null,
      onTimeCount: 0,
      onTimeEligible: 0,
    });
  }
  return buckets;
}

function getBucketKey(period: AnalyticsPeriod, scheduledDate: string): string {
  if (period === 'day') return scheduledDate;
  if (period === 'week') return startOfWeekMonday(scheduledDate);
  if (period === 'month') return scheduledDate.slice(0, 7);
  return scheduledDate.slice(0, 4);
}

function computeStreaks(tasks: Task[], todayStr: string): { current: number; best: number } {
  const byDay = new Map<string, { total: number; completed: number }>();
  for (const t of tasks) {
    if (t.scheduledDate > todayStr) continue;
    const entry = byDay.get(t.scheduledDate) ?? { total: 0, completed: 0 };
    entry.total += 1;
    if (t.status === 'completed') entry.completed += 1;
    byDay.set(t.scheduledDate, entry);
  }

  const datesAsc = [...byDay.keys()].toSorted();
  let best = 0;
  let running = 0;
  let prevPerfectDate: string | null = null;

  for (const d of datesAsc) {
    const stat = byDay.get(d)!;
    const isPerfect = stat.total > 0 && stat.completed === stat.total;
    if (isPerfect) {
      running = prevPerfectDate && shiftPlainDate(prevPerfectDate, 1) === d ? running + 1 : 1;
      prevPerfectDate = d;
      if (running > best) best = running;
    } else {
      running = 0;
      prevPerfectDate = null;
    }
  }

  let current = 0;
  let cursor = todayStr;
  const todayStat = byDay.get(todayStr);
  if (!todayStat || todayStat.completed < todayStat.total) {
    cursor = shiftPlainDate(todayStr, -1);
  }
  while (true) {
    const stat = byDay.get(cursor);
    if (!stat || stat.total === 0 || stat.completed < stat.total) break;
    current += 1;
    cursor = shiftPlainDate(cursor, -1);
  }

  return { current, best };
}

function linearSlope(values: number[]): number | null {
  const n = values.length;
  if (n < 2) return null;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += i;
    sumY += values[i];
    sumXY += i * values[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return 0;
  return roundOneDecimal((n * sumXY - sumX * sumY) / denom);
}

function buildGrowthAssessment(
  period: AnalyticsPeriod,
  buckets: PeriodBucket[],
  categories: CategoryBreakdown[],
): GrowthAssessment {
  const activeBuckets = buckets.filter((b) => b.total > 0);
  const scoredCategories = categories.filter((c) => c.total >= 1 && c.completionRate !== null);
  const strongestCategory =
    scoredCategories.length > 0
      ? scoredCategories.toSorted(
          (a, b) => (b.completionRate ?? 0) - (a.completionRate ?? 0) || b.completed - a.completed,
        )[0].name
      : null;

  const bottleneckCandidates = scoredCategories.filter((c) => (c.completionRate ?? 100) < 100);
  const bottleneckCategory =
    bottleneckCandidates.length > 0
      ? bottleneckCandidates.toSorted(
          (a, b) =>
            (a.completionRate ?? 100) - (b.completionRate ?? 100) ||
            b.pending + b.rolledOver - (a.pending + a.rolledOver),
        )[0].name
      : null;

  if (activeBuckets.length < 2) {
    const only = activeBuckets[0] ?? null;
    return {
      status: 'insufficient_data',
      headline: only
        ? `Baseline started (${only.completionRate ?? 0}% in ${only.label})`
        : 'Waiting for task activity',
      summary: only
        ? `Complete tasks across at least two ${period}s to measure your performance growth trend.`
        : `Add and complete tasks to unlock ${period}-by-${period} performance analytics.`,
      currentRate: only?.completionRate ?? null,
      previousRate: null,
      rateDelta: null,
      currentCompleted: only?.completed ?? 0,
      previousCompleted: 0,
      volumeDelta: only?.completed ?? 0,
      trendSlope: null,
      strongestCategory,
      bottleneckCategory,
    };
  }

  const current = activeBuckets.at(-1)!;
  const previous = activeBuckets.at(-2)!;
  const currentRate = current.completionRate ?? 0;
  const previousRate = previous.completionRate ?? 0;
  const rateDelta = roundOneDecimal(currentRate - previousRate);
  const volumeDelta = current.completed - previous.completed;
  const slope = linearSlope(activeBuckets.map((b) => b.completionRate ?? 0));

  let status: GrowthAssessment['status'] = 'steady';
  let headline = '';

  if (rateDelta >= 10 || (rateDelta >= 4 && (slope ?? 0) > 1.5)) {
    status = 'accelerating';
    headline = `Strong upward growth (+${rateDelta} pts vs prior ${period})`;
  } else if (rateDelta > 2 || ((slope ?? 0) > 0.5 && rateDelta >= -2)) {
    status = 'improving';
    headline =
      rateDelta >= 0
        ? `Improving consistency (+${rateDelta} pts vs prior ${period})`
        : `Upward overall trend (+${slope} pts/${period} slope)`;
  } else if (rateDelta <= -8 || ((slope ?? 0) < -2 && rateDelta < -2)) {
    status = 'declining';
    headline = `Completion dipped (${rateDelta} pts vs prior ${period})`;
  } else {
    const sign = rateDelta > 0 ? `+${rateDelta}` : `${rateDelta}`;
    headline = `Steady execution (${currentRate}%, ${sign} pts vs prior ${period})`;
  }

  const volumePhrase =
    volumeDelta > 0
      ? `completed ${volumeDelta} more task${volumeDelta === 1 ? '' : 's'}`
      : volumeDelta < 0
        ? `completed ${Math.abs(volumeDelta)} fewer task${Math.abs(volumeDelta) === 1 ? '' : 's'}`
        : `matched your prior ${period}'s volume (${current.completed} tasks)`;

  const categoryNote = strongestCategory
    ? bottleneckCategory && bottleneckCategory !== strongestCategory
      ? ` Strongest in ${strongestCategory}; most pending/carryover friction in ${bottleneckCategory}.`
      : ` Strongest performance in ${strongestCategory}.`
    : '';

  return {
    status,
    headline,
    summary: `In ${current.label}, you achieved ${currentRate}% completion (${current.completed}/${current.total}) and ${volumePhrase} compared to ${previous.label} (${previousRate}%).${categoryNote}`,
    currentRate,
    previousRate,
    rateDelta,
    currentCompleted: current.completed,
    previousCompleted: previous.completed,
    volumeDelta,
    trendSlope: slope,
    strongestCategory,
    bottleneckCategory,
  };
}

export function buildOfflineAnalyticsReport(
  allTasks: Task[],
  categoriesList: Category[],
  projectsList: Project[],
  period: AnalyticsPeriod,
  todayStr: string,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
): AnalyticsReport {
  const buckets = buildAnalyticsBuckets(period, todayStr, allTasks);
  const bucketMap = new Map(buckets.map((b) => [b.key, b]));
  const minDate = buckets[0]?.startDate ?? todayStr;
  const maxDate = buckets.at(-1)?.endDate ?? todayStr;
  const windowTasks = allTasks.filter(
    (t) => t.scheduledDate >= minDate && t.scheduledDate <= maxDate,
  );

  let totalTasks = 0;
  let completedTasks = 0;
  let pendingTasks = 0;
  let rolledOverTasks = 0;
  let totalOnTimeEligible = 0;
  let totalOnTimeCount = 0;
  const activeDates = new Set<string>();

  for (const task of windowTasks) {
    const bucket = bucketMap.get(getBucketKey(period, task.scheduledDate));
    if (!bucket) continue;

    totalTasks += 1;
    bucket.total += 1;
    activeDates.add(task.scheduledDate);

    if (task.status === 'completed') {
      completedTasks += 1;
      bucket.completed += 1;
      const onTime = isCompletedOnTime(task.completedAt, task.deadline, timeZone);
      if (onTime !== null) {
        totalOnTimeEligible += 1;
        bucket.onTimeEligible += 1;
        if (onTime) {
          totalOnTimeCount += 1;
          bucket.onTimeCount += 1;
        }
      }
    } else if (task.status === 'rolled_over') {
      rolledOverTasks += 1;
      bucket.rolledOver += 1;
    } else {
      pendingTasks += 1;
      bucket.pending += 1;
    }
  }

  for (const b of buckets) {
    b.completionRate = b.total > 0 ? roundOneDecimal((b.completed / b.total) * 100) : null;
  }

  const categoryById = new Map(categoriesList.map((c) => [c.id, c]));
  const catStats = new Map<string, CategoryBreakdown>();
  for (const cat of categoriesList) {
    catStats.set(cat.id, {
      categoryId: cat.id,
      name: cat.name,
      color: cat.color,
      icon: cat.icon,
      total: 0,
      completed: 0,
      pending: 0,
      rolledOver: 0,
      completionRate: null,
    });
  }
  const uncategorizedKey = '__uncategorized__';
  catStats.set(uncategorizedKey, {
    categoryId: null,
    name: 'General',
    color: '#64748b',
    icon: 'folder',
    total: 0,
    completed: 0,
    pending: 0,
    rolledOver: 0,
    completionRate: null,
  });

  const projectById = new Map(projectsList.map((p) => [p.id, p]));
  const projStats = new Map<string, ProjectBreakdown>();
  for (const proj of projectsList) {
    projStats.set(proj.id, {
      projectId: proj.id,
      name: proj.name,
      color: proj.color,
      total: 0,
      completed: 0,
      pending: 0,
      rolledOver: 0,
      completionRate: null,
    });
  }
  const noProjectKey = '__no_project__';
  projStats.set(noProjectKey, {
    projectId: null,
    name: 'No Project',
    color: '#64748b',
    total: 0,
    completed: 0,
    pending: 0,
    rolledOver: 0,
    completionRate: null,
  });

  const priorityOrder: Priority[] = ['urgent', 'high', 'medium', 'low'];
  const priorityMap = new Map<Priority, PriorityBreakdown>(
    priorityOrder.map((p) => [p, { priority: p, total: 0, completed: 0, completionRate: null }]),
  );

  for (const task of windowTasks) {
    const catKey =
      task.categoryId && categoryById.has(task.categoryId) ? task.categoryId : uncategorizedKey;
    const catStat = catStats.get(catKey)!;
    catStat.total += 1;
    if (task.status === 'completed') catStat.completed += 1;
    else if (task.status === 'rolled_over') catStat.rolledOver += 1;
    else catStat.pending += 1;

    const projKey =
      task.projectId && projectById.has(task.projectId) ? task.projectId : noProjectKey;
    const projStat = projStats.get(projKey)!;
    projStat.total += 1;
    if (task.status === 'completed') projStat.completed += 1;
    else if (task.status === 'rolled_over') projStat.rolledOver += 1;
    else projStat.pending += 1;

    const prioStat = priorityMap.get(task.priority)!;
    prioStat.total += 1;
    if (task.status === 'completed') prioStat.completed += 1;
  }

  const categories = [...catStats.values()]
    .filter((c) => c.total > 0 || c.categoryId !== null)
    .map((c) => ({
      ...c,
      completionRate: c.total > 0 ? roundOneDecimal((c.completed / c.total) * 100) : null,
    }))
    .toSorted((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const projects =
    projectsList.length > 0
      ? [...projStats.values()]
          .filter((p) => p.total > 0 || p.projectId !== null)
          .map((p) => ({
            ...p,
            completionRate: p.total > 0 ? roundOneDecimal((p.completed / p.total) * 100) : null,
          }))
          .toSorted((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      : [];

  const priorities = priorityOrder.map((p) => {
    const entry = priorityMap.get(p)!;
    return {
      ...entry,
      completionRate: entry.total > 0 ? roundOneDecimal((entry.completed / entry.total) * 100) : null,
    };
  });

  const streaks = computeStreaks(allTasks, todayStr);
  const activeBucketsCount = buckets.filter((b) => b.total > 0).length;

  return {
    period,
    today: todayStr,
    buckets,
    summary: {
      totalTasks,
      completedTasks,
      pendingTasks,
      rolledOverTasks,
      completionRate: totalTasks > 0 ? roundOneDecimal((completedTasks / totalTasks) * 100) : null,
      onTimeRate:
        totalOnTimeEligible > 0
          ? roundOneDecimal((totalOnTimeCount / totalOnTimeEligible) * 100)
          : null,
      avgCompletedPerActiveBucket:
        activeBucketsCount > 0 ? roundOneDecimal(completedTasks / activeBucketsCount) : 0,
      currentPerfectStreak: streaks.current,
      bestPerfectStreak: streaks.best,
      activeDaysInWindow: activeDates.size,
    },
    growth: buildGrowthAssessment(period, buckets, categories),
    categories,
    projects,
    priorities,
  };
}
