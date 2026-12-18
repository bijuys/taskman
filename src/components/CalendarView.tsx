import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { api } from '../api';
import type { CalendarMonthResponse, DayTasksResponse, Task } from '../types';
import {
  formatMonthTitle,
  formatReadableDate,
  getMonthGridDates,
  shiftYearMonth,
} from '../utils/dates';

interface CalendarViewProps {
  activeMonth: string;
  onChangeMonth: (month: string) => void;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  onNewTaskForDate: (date: string) => void;
  onOpenInTasksTab: (date: string) => void;
  refreshTrigger: number;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function CalendarView({
  activeMonth,
  onChangeMonth,
  selectedDate,
  onSelectDate,
  onNewTaskForDate,
  onOpenInTasksTab,
  refreshTrigger,
}: CalendarViewProps) {
  const [monthData, setMonthData] = useState<CalendarMonthResponse | null>(null);
  const [selectedDayTasks, setSelectedDayTasks] = useState<DayTasksResponse | null>(null);
  const [loadingMonth, setLoadingMonth] = useState(true);
  const [loadingDay, setLoadingDay] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingMonth(true);
    api
      .getCalendarMonth(activeMonth)
      .then((res) => {
        if (active) setMonthData(res);
      })
      .finally(() => {
        if (active) setLoadingMonth(false);
      });
    return () => {
      active = false;
    };
  }, [activeMonth, refreshTrigger]);

  useEffect(() => {
    let active = true;
    setLoadingDay(true);
    api
      .getTasksForDate(selectedDate)
      .then((res) => {
        if (active) setSelectedDayTasks(res);
      })
      .finally(() => {
        if (active) setLoadingDay(false);
      });
    return () => {
      active = false;
    };
  }, [selectedDate, refreshTrigger]);

  const cells = getMonthGridDates(activeMonth);
  const todayStr = monthData?.today ?? selectedDate;
  const currentMonthStr = todayStr.slice(0, 7);

  const handleQuickToggle = async (task: Task) => {
    if (task.status === 'completed') {
      await api.undoCompleteTask(task.id);
    } else {
      await api.completeTask(task.id);
    }
    const [mRes, dRes] = await Promise.all([
      api.getCalendarMonth(activeMonth),
      api.getTasksForDate(selectedDate),
    ]);
    setMonthData(mRes);
    setSelectedDayTasks(dRes);
  };

  return (
    <section aria-labelledby="calendar-heading" style={{ display: 'flex', flexDirection: 'column', gap: '1.125rem' }}>
      <div className="page-header">
        <div>
          <h1 id="calendar-heading" className="page-title">
            Calendar Overview
          </h1>
          <p className="page-subtitle">
            Green days are 100% completed. Red intensity reflects the percentage of pending tasks.
          </p>
        </div>

        <div className="calendar-legend" aria-label="Calendar color legend">
          <span className="legend-item">
            <span className="legend-swatch legend-green" aria-hidden="true" />
            <span>All tasks completed</span>
          </span>
          <span className="legend-item">
            <span className="legend-swatch legend-red-gradient" aria-hidden="true" />
            <span>Pending % (light → intense red)</span>
          </span>
        </div>
      </div>

      <div className="calendar-layout">
        <div className="card calendar-panel">
          <div className="calendar-toolbar">
            <div className="date-pill-row">
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Previous month"
                onClick={() => onChangeMonth(shiftYearMonth(activeMonth, -1))}
              >
                <ChevronLeft size={18} aria-hidden="true" />
              </button>
              <span style={{ fontWeight: 700, paddingInline: '0.75rem', fontSize: '1.0625rem' }}>
                {formatMonthTitle(activeMonth)}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Next month"
                onClick={() => onChangeMonth(shiftYearMonth(activeMonth, 1))}
              >
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              {activeMonth !== currentMonthStr ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    onChangeMonth(currentMonthStr);
                    onSelectDate(todayStr);
                  }}
                >
                  This Month
                </button>
              ) : null}
              {monthData ? (
                <span className="badge badge-neutral">
                  {monthData.summary.completed}/{monthData.summary.total} done this month
                </span>
              ) : null}
            </div>
          </div>

          <div className="calendar-weekdays" aria-hidden="true">
            {WEEKDAYS.map((d) => (
              <div key={d}>{d}</div>
            ))}
          </div>

          <div className="calendar-grid" role="grid" aria-label={`Tasks for ${formatMonthTitle(activeMonth)}`}>
            {cells.map((cell) => {
              const stat = monthData?.days[cell.date];
              const hasTasks = Boolean(stat && stat.total > 0);
              const isAllDone = Boolean(stat && stat.total > 0 && stat.completed === stat.total);
              const isPending = Boolean(stat && stat.total > 0 && stat.completed < stat.total);
              const intensity = stat ? Math.max(0.08, Math.min(1, stat.incompletionPct / 100)) : 0;
              const isHighIntensity = Boolean(stat && stat.incompletionPct >= 55);
              const isSelected = cell.date === selectedDate;
              const isToday = cell.date === todayStr;

              const statusText = stat
                ? `${stat.completed}/${stat.total} tasks done`
                : 'No tasks';

              return (
                <button
                  key={cell.date}
                  type="button"
                  onClick={() => {
                    if (!cell.inMonth) {
                      onChangeMonth(cell.date.slice(0, 7));
                    }
                    onSelectDate(cell.date);
                  }}
                  className={[
                    'cal-day',
                    !cell.inMonth ? 'is-outside' : '',
                    isSelected ? 'is-selected' : '',
                    isToday ? 'is-today' : '',
                    isAllDone ? 'is-green' : '',
                    isPending ? 'is-red' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={
                    isPending
                      ? ({ '--intensity': intensity.toFixed(3) } as React.CSSProperties)
                      : undefined
                  }
                  data-intensity={isPending && isHighIntensity ? 'high' : undefined}
                  aria-label={`${cell.date}: ${statusText}`}
                  aria-pressed={isSelected}
                >
                  <div className="cal-day-head">
                    <span className="cal-day-num">{cell.day}</span>
                    {isAllDone ? <Check size={14} strokeWidth={2.75} aria-hidden="true" /> : null}
                  </div>

                  {hasTasks && stat ? (
                    <div>
                      <div className="cal-day-status">
                        {stat.completed}/{stat.total}
                        <span className="cal-done-word"> done</span>
                      </div>
                      <div className="cal-day-bar" aria-hidden="true">
                        <div
                          className="cal-day-bar-fill"
                          style={{ inlineSize: `${stat.completionRate}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <span className="cal-day-status" style={{ opacity: 0.45, fontWeight: 500 }}>
                      {loadingMonth ? '…' : ''}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <aside className="card cal-detail-card" aria-label="Selected day tasks">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.125rem' }}>
                {formatReadableDate(selectedDate, todayStr)}
              </h2>
              <p className="field-hint" style={{ marginTop: '0.15rem' }}>
                {selectedDayTasks
                  ? `${selectedDayTasks.summary.completed}/${selectedDayTasks.summary.total} tasks done`
                  : 'Loading…'}
              </p>
            </div>
            <div style={{ display: 'flex', gap: '0.375rem' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onOpenInTasksTab(selectedDate)}
              >
                Full View
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNewTaskForDate(selectedDate)}
              >
                <Plus size={15} aria-hidden="true" />
                <span>Add</span>
              </button>
            </div>
          </div>

          {loadingDay && !selectedDayTasks ? (
            <p className="field-hint">Loading tasks for {selectedDate}…</p>
          ) : selectedDayTasks && selectedDayTasks.tasks.length === 0 ? (
            <div style={{ paddingBlock: '1.5rem', textAlign: 'center' }}>
              <p className="field-hint">No tasks scheduled on this date.</p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ marginTop: '0.5rem' }}
                onClick={() => onNewTaskForDate(selectedDate)}
              >
                Schedule a Task
              </button>
            </div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {selectedDayTasks?.tasks.map((t) => (
                <li
                  key={t.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.625rem',
                    padding: '0.625rem 0.75rem',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-subtle)',
                    backgroundColor:
                      t.status === 'completed'
                        ? 'color-mix(in oklab, var(--bg-surface-alt) 70%, var(--success-soft))'
                        : 'var(--bg-surface-alt)',
                  }}
                >
                  <input
                    type="checkbox"
                    className="task-checkbox"
                    style={{ inlineSize: 20, blockSize: 20 }}
                    checked={t.status === 'completed'}
                    onChange={() => void handleQuickToggle(t)}
                    aria-label={`Toggle ${t.title}`}
                  />
                  <div style={{ minInlineSize: 0, flex: 1 }}>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: '0.9375rem',
                        textDecoration: t.status === 'completed' ? 'line-through' : undefined,
                      }}
                    >
                      {t.title}
                    </div>
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                      {t.category ? (
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          {t.category.name}
                        </span>
                      ) : null}
                      {t.project ? (
                        <span style={{ fontSize: '0.75rem', color: 'var(--accent-text)' }}>
                          · {t.project.name}
                        </span>
                      ) : null}
                      {t.status === 'rolled_over' ? (
                        <span style={{ fontSize: '0.75rem', color: 'var(--warning-text)' }}>
                          · Rolled over
                        </span>
                      ) : null}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </section>
  );
}
