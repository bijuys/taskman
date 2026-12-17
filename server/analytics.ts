import type { DatabaseSync } from 'node:sqlite';
import type { DbCategory, DbProject, DbTask } from './db.js';
import { addDays, isCompletedOnTime, startOfWeekMonday, Temporal } from './date.js';

export type AnalyticsPeriod = 'day' | 'week' | 'month' | 'year';

export interface PeriodBucket {
  key: string;
  label: string;
  shortLabel: string;
  startDate: string;
  endDate: string;
  total: number;
  completed: number;
  pending: number;
  rolledOver: number;
  completionRate: number | null;
  onTimeCount: number;
  onTimeEligible: number;
}

export interface CategoryBreakdown {
  categoryId: string | null;
  name: string;
  color: string;
  icon: string;
  total: number;
  completed: number;
  pending: number;
  rolledOver: number;
  completionRate: number | null;
}

export interface ProjectBreakdown {
  projectId: string | null;
  name: string;
  color: string;
  total: number;
  completed: number;
  pending: number;
  rolledOver: number;
  completionRate: number | null;
}

export interface PriorityBreakdown {
  priority: 'urgent' | 'high' | 'medium' | 'low';
  total: number;
  completed: number;
  completionRate: number | null;
}

export interface GrowthAssessment {
  status: 'accelerating' | 'improving' | 'steady' | 'declining' | 'insufficient_data';
  headline: string;
  summary: string;
  currentRate: number | null;
  previousRate: number | null;
  rateDelta: number | null;
  currentCompleted: number;
  previousCompleted: number;
  volumeDelta: number;
  trendSlope: number | null;
  strongestCategory: string | null;
  bottleneckCategory: string | null;
}

export interface AnalyticsReport {
  period: AnalyticsPeriod;
  today: string;
  buckets: PeriodBucket[];
  summary: {
    totalTasks: number;
    completedTasks: number;
    pendingTasks: number;
    rolledOverTasks: number;
    completionRate: number | null;
    onTimeRate: number | null;
    avgCompletedPerActiveBucket: number;
    currentPerfectStreak: number;
    bestPerfectStreak: number;
    activeDaysInWindow: number;
  };
  growth: GrowthAssessment;
  categories: CategoryBreakdown[];
  projects: ProjectBreakdown[];
  priorities: PriorityBreakdown[];
}

function buildBuckets(period: AnalyticsPeriod, todayStr: string, allTasks: DbTask[]): PeriodBucket[] {
  const today = Temporal.PlainDate.from(todayStr);

  if (period === 'day') {
    const buckets: PeriodBucket[] = [];
    for (let offset = -13; offset <= 0; offset += 1) {
      const d = today.add({ days: offset });
      const key = d.toString();
      const label = d.toLocaleString('en-US', { month: 'short', day: 'numeric' });
      const shortLabel = d.toLocaleString('en-US', { weekday: 'narrow' }) + ' ' + String(d.day);
      buckets.push({
        key,
        label,
        shortLabel,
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
    const currentMonday = Temporal.PlainDate.from(startOfWeekMonday(todayStr));
    const buckets: PeriodBucket[] = [];
    for (let offset = -11; offset <= 0; offset += 1) {
      const start = currentMonday.add({ weeks: offset });
      const end = start.add({ days: 6 });
      const startStr = start.toString();
      const endStr = end.toString();
      const startLabel = start.toLocaleString('en-US', { month: 'short', day: 'numeric' });
      const endLabel = end.toLocaleString('en-US', { day: 'numeric' });
      buckets.push({
        key: startStr,
        label: `${startLabel}–${endLabel}`,
        shortLabel: startLabel,
        startDate: startStr,
        endDate: endStr,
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
      const key = ym.toString();
      buckets.push({
        key,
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

  // Year period: cover earliest task year up to current year (at least 3 years for trend view)
  let minYear = today.year - 2;
  let maxYear = today.year;
  for (const t of allTasks) {
    const year = Number(t.scheduled_date.slice(0, 4));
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

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function computeStreaks(tasks: DbTask[], todayStr: string): { current: number; best: number } {
  const byDay = new Map<string, { total: number; completed: number }>();
  for (const t of tasks) {
    if (t.scheduled_date > todayStr) continue;
    const entry = byDay.get(t.scheduled_date) ?? { total: 0, completed: 0 };
    entry.total += 1;
    if (t.status === 'completed') entry.completed += 1;
    byDay.set(t.scheduled_date, entry);
  }

  const datesAsc = [...byDay.keys()].sort();
  let best = 0;
  let running = 0;
  let prevPerfectDate: string | null = null;

  for (const d of datesAsc) {
    const stat = byDay.get(d)!;
    const isPerfect = stat.total > 0 && stat.completed === stat.total;
    if (isPerfect) {
      if (prevPerfectDate && addDays(prevPerfectDate, 1) === d) {
        running += 1;
      } else {
        running = 1;
      }
      prevPerfectDate = d;
      if (running > best) best = running;
    } else {
      running = 0;
      prevPerfectDate = null;
    }
  }

  // Current streak: check today; if today has 0 tasks or pending tasks, check starting from yesterday
  let current = 0;
  let cursor = todayStr;
  const todayStat = byDay.get(todayStr);
  if (!todayStat || todayStat.completed < todayStat.total) {
    cursor = addDays(todayStr, -1);
  }
  while (true) {
    const stat = byDay.get(cursor);
    if (!stat || stat.total === 0 || stat.completed < stat.total) break;
    current += 1;
    cursor = addDays(cursor, -1);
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
      ? scoredCategories.toSorted((a, b) => (b.completionRate ?? 0) - (a.completionRate ?? 0) || b.completed - a.completed)[0].name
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
  const rates = activeBuckets.map((b) => b.completionRate ?? 0);
  const slope = linearSlope(rates);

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
    status = 'steady';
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

  const summary = `In ${current.label}, you achieved ${currentRate}% completion (${current.completed}/${current.total}) and ${volumePhrase} compared to ${previous.label} (${previousRate}%).${categoryNote}`;

  return {
    status,
    headline,
    summary,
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

export function computeAnalytics(
  db: DatabaseSync,
  userId: number,
  period: AnalyticsPeriod,
  todayStr: string,
  timeZone = 'UTC',
): AnalyticsReport {
  const allTasks = db
    .prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY scheduled_date ASC')
    .all(userId) as unknown as DbTask[];

  const categoriesList = db
    .prepare('SELECT * FROM categories WHERE user_id = ? ORDER BY sort_order ASC, name ASC')
    .all(userId) as unknown as DbCategory[];

  const projectsList = db
    .prepare('SELECT * FROM projects WHERE user_id = ? ORDER BY sort_order ASC, name ASC')
    .all(userId) as unknown as DbProject[];

  const buckets = buildBuckets(period, todayStr, allTasks);
  const bucketMap = new Map(buckets.map((b) => [b.key, b]));

  const minDate = buckets[0]?.startDate ?? todayStr;
  const maxDate = buckets.at(-1)?.endDate ?? todayStr;

  const windowTasks = allTasks.filter((t) => t.scheduled_date >= minDate && t.scheduled_date <= maxDate);

  let totalTasks = 0;
  let completedTasks = 0;
  let pendingTasks = 0;
  let rolledOverTasks = 0;
  let totalOnTimeEligible = 0;
  let totalOnTimeCount = 0;
  const activeDates = new Set<string>();

  for (const task of windowTasks) {
    const key = getBucketKey(period, task.scheduled_date);
    const bucket = bucketMap.get(key);
    if (!bucket) continue;

    totalTasks += 1;
    bucket.total += 1;
    activeDates.add(task.scheduled_date);

    if (task.status === 'completed') {
      completedTasks += 1;
      bucket.completed += 1;
      const onTime = isCompletedOnTime(task.completed_at, task.deadline, timeZone);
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

  const priorityOrder: Array<'urgent' | 'high' | 'medium' | 'low'> = ['urgent', 'high', 'medium', 'low'];
  const priorityMap = new Map<string, PriorityBreakdown>(
    priorityOrder.map((p) => [p, { priority: p, total: 0, completed: 0, completionRate: null }]),
  );

  for (const task of windowTasks) {
    const catKey = task.category_id && categoryById.has(task.category_id) ? task.category_id : uncategorizedKey;
    const catStat = catStats.get(catKey)!;
    catStat.total += 1;
    if (task.status === 'completed') catStat.completed += 1;
    else if (task.status === 'rolled_over') catStat.rolledOver += 1;
    else catStat.pending += 1;

    const projKey = task.project_id && projectById.has(task.project_id) ? task.project_id : noProjectKey;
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
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const projects =
    projectsList.length > 0
      ? [...projStats.values()]
          .filter((p) => p.total > 0 || p.projectId !== null)
          .map((p) => ({
            ...p,
            completionRate: p.total > 0 ? roundOneDecimal((p.completed / p.total) * 100) : null,
          }))
          .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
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
  const growth = buildGrowthAssessment(period, buckets, categories);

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
      onTimeRate: totalOnTimeEligible > 0 ? roundOneDecimal((totalOnTimeCount / totalOnTimeEligible) * 100) : null,
      avgCompletedPerActiveBucket: activeBucketsCount > 0 ? roundOneDecimal(completedTasks / activeBucketsCount) : 0,
      currentPerfectStreak: streaks.current,
      bestPerfectStreak: streaks.best,
      activeDaysInWindow: activeDates.size,
    },
    growth,
    categories,
    projects,
    priorities,
  };
}
