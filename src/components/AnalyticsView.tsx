import { useEffect, useState } from 'react';
import { Award, Flame, Minus, TrendingDown, TrendingUp } from 'lucide-react';
import { api } from '../api';
import type { AnalyticsPeriod, AnalyticsReport } from '../types';

interface AnalyticsViewProps {
  refreshTrigger: number;
}

const PERIOD_TABS: Array<{ id: AnalyticsPeriod; label: string }> = [
  { id: 'day', label: 'Days' },
  { id: 'week', label: 'Weeks' },
  { id: 'month', label: 'Months' },
  { id: 'year', label: 'Years' },
];

export function AnalyticsView({ refreshTrigger }: AnalyticsViewProps) {
  const [period, setPeriod] = useState<AnalyticsPeriod>('day');
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getAnalytics(period)
      .then((res) => {
        if (active) {
          setReport(res);
          setHoveredIdx(null);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [period, refreshTrigger]);

  const buckets = report?.buckets ?? [];
  const maxVolume = Math.max(1, ...buckets.map((b) => b.total));
  const chartWidth = Math.max(540, buckets.length * 46);
  const chartHeight = 230;
  const padLeft = 40;
  const padRight = 18;
  const padTop = 20;
  const padBottom = 42;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const stepX = buckets.length > 0 ? plotW / buckets.length : plotW;

  const linePoints = buckets
    .map((b, i) => {
      if (b.completionRate === null) return null;
      const cx = padLeft + i * stepX + stepX / 2;
      const cy = padTop + plotH * (1 - b.completionRate / 100);
      return `${cx},${cy}`;
    })
    .filter((p): p is string => p !== null);

  const activeBucket = hoveredIdx !== null ? buckets[hoveredIdx] : null;
  const growth = report?.growth;

  return (
    <section aria-labelledby="analytics-heading" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div className="page-header">
        <div>
          <h1 id="analytics-heading" className="page-title">
            Performance &amp; Growth Reports
          </h1>
          <p className="page-subtitle">
            Analyze task completion across days, weeks, months, and years and track your execution growth.
          </p>
        </div>

        <div className="segmented-tabs" role="tablist" aria-label="Reporting period">
          {PERIOD_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={period === tab.id}
              className="segmented-tab"
              onClick={() => setPeriod(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loading && !report ? (
        <div className="card empty-state">
          <p className="page-subtitle">Analyzing performance history…</p>
        </div>
      ) : report ? (
        <>
          {/* Growth Assessment Card */}
          <div className={`growth-banner status-${growth?.status ?? 'steady'}`}>
            <div className="growth-header">
              <h2 className="growth-title">
                {growth?.status === 'accelerating' || growth?.status === 'improving' ? (
                  <TrendingUp size={22} aria-hidden="true" />
                ) : growth?.status === 'declining' ? (
                  <TrendingDown size={22} aria-hidden="true" />
                ) : (
                  <Minus size={22} aria-hidden="true" />
                )}
                <span>{growth?.headline}</span>
              </h2>

              <div className="growth-pills">
                {growth?.rateDelta !== null && growth?.rateDelta !== undefined ? (
                  <span
                    className={`badge ${
                      growth.rateDelta > 0
                        ? 'badge-success'
                        : growth.rateDelta < 0
                          ? 'badge-overdue'
                          : 'badge-neutral'
                    }`}
                  >
                    Rate: {growth.rateDelta > 0 ? `+${growth.rateDelta}` : growth.rateDelta} pts
                  </span>
                ) : null}
                {growth && growth.previousCompleted > 0 ? (
                  <span className="badge badge-neutral">
                    Volume: {growth.volumeDelta > 0 ? `+${growth.volumeDelta}` : growth.volumeDelta} tasks
                  </span>
                ) : null}
                {growth?.trendSlope !== null && growth?.trendSlope !== undefined ? (
                  <span className="badge badge-neutral">
                    Slope: {growth.trendSlope > 0 ? `+${growth.trendSlope}` : growth.trendSlope}%/{period}
                  </span>
                ) : null}
              </div>
            </div>

            <p style={{ margin: 0, fontSize: '0.9375rem', lineHeight: 1.55 }}>{growth?.summary}</p>
          </div>

          {/* KPI Grid */}
          <div className="kpi-grid">
            <div className="card kpi-card">
              <span className="kpi-label">Completion Rate</span>
              <span className="kpi-value">
                {report.summary.completionRate !== null ? `${report.summary.completionRate}%` : '—'}
              </span>
              <span className="kpi-sub">
                {report.summary.completedTasks} of {report.summary.totalTasks} tasks finished
              </span>
            </div>

            <div className="card kpi-card">
              <span className="kpi-label">On-Time Deadline Rate</span>
              <span className="kpi-value">
                {report.summary.onTimeRate !== null ? `${report.summary.onTimeRate}%` : '—'}
              </span>
              <span className="kpi-sub">Completed before or on deadline</span>
            </div>

            <div className="card kpi-card">
              <span className="kpi-label">Perfect Day Streak</span>
              <span className="kpi-value" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Flame size={22} color="var(--warning)" aria-hidden="true" />
                <span>{report.summary.currentPerfectStreak}d</span>
              </span>
              <span className="kpi-sub">Best streak: {report.summary.bestPerfectStreak} days</span>
            </div>

            <div className="card kpi-card">
              <span className="kpi-label">Avg Completed / Active {period}</span>
              <span className="kpi-value" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Award size={22} color="var(--accent)" aria-hidden="true" />
                <span>{report.summary.avgCompletedPerActiveBucket}</span>
              </span>
              <span className="kpi-sub">
                {report.summary.rolledOverTasks} carried over in window
              </span>
            </div>
          </div>

          {/* Interactive SVG Trend Chart */}
          <div className="card chart-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>
                  Completion Rate &amp; Task Volume ({PERIOD_TABS.find((t) => t.id === period)?.label})
                </h2>
                <p className="field-hint" style={{ marginTop: '0.2rem' }}>
                  {activeBucket
                    ? `${activeBucket.label}: ${activeBucket.completed}/${activeBucket.total} completed (${activeBucket.completionRate ?? 0}%)`
                    : 'Hover or tap any bar to inspect exact period figures.'}
                </p>
              </div>
              <div style={{ display: 'flex', gap: '0.875rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ inlineSize: 10, blockSize: 10, borderRadius: 2, background: 'var(--success)' }} />
                  Completed
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ inlineSize: 10, blockSize: 10, borderRadius: 2, background: 'var(--danger-border)' }} />
                  Pending / Rolled
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span style={{ inlineSize: 14, blockSize: 3, borderRadius: 2, background: 'var(--accent)' }} />
                  Rate %
                </span>
              </div>
            </div>

            <div
              className="chart-scroll"
              tabIndex={0}
              role="region"
              aria-label={`Scrollable ${period} completion chart`}
            >
              <svg
                role="img"
                aria-label={`Task completion chart grouped by ${period}`}
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                style={{ inlineSize: '100%', minInlineSize: chartWidth, blockSize: 'auto' }}
              >
                {[0, 25, 50, 75, 100].map((tick) => {
                  const y = padTop + plotH * (1 - tick / 100);
                  return (
                    <g key={tick}>
                      <line
                        x1={padLeft}
                        y1={y}
                        x2={chartWidth - padRight}
                        y2={y}
                        stroke="var(--border-subtle)"
                        strokeDasharray={tick === 0 ? undefined : '3 3'}
                      />
                      <text
                        x={padLeft - 8}
                        y={y + 4}
                        textAnchor="end"
                        fontSize="11"
                        fill="var(--text-muted)"
                      >
                        {tick}%
                      </text>
                    </g>
                  );
                })}

                {buckets.map((bucket, idx) => {
                  const barW = Math.min(24, Math.max(12, stepX * 0.56));
                  const bx = padLeft + idx * stepX + (stepX - barW) / 2;
                  const totalH = (bucket.total / maxVolume) * plotH;
                  const completedH = (bucket.completed / maxVolume) * plotH;
                  const pendingH = Math.max(0, totalH - completedH);
                  const baseLineY = padTop + plotH;

                  return (
                    <g
                      key={bucket.key}
                      tabIndex={0}
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onFocus={() => setHoveredIdx(idx)}
                      onClick={() => setHoveredIdx(idx)}
                      style={{ cursor: 'pointer' }}
                    >
                      <rect
                        x={padLeft + idx * stepX}
                        y={padTop}
                        width={stepX}
                        height={plotH}
                        fill={hoveredIdx === idx ? 'var(--bg-hover)' : 'transparent'}
                        rx={4}
                      />
                      {pendingH > 0 ? (
                        <rect
                          x={bx}
                          y={baseLineY - totalH}
                          width={barW}
                          height={pendingH}
                          rx={4}
                          fill="var(--danger-border)"
                          opacity={0.7}
                        />
                      ) : null}
                      {completedH > 0 ? (
                        <rect
                          x={bx}
                          y={baseLineY - completedH}
                          width={barW}
                          height={completedH}
                          rx={4}
                          fill="var(--success)"
                          opacity={0.85}
                        />
                      ) : null}
                      <text
                        x={padLeft + idx * stepX + stepX / 2}
                        y={chartHeight - 14}
                        textAnchor="middle"
                        fontSize="11"
                        fill="var(--text-muted)"
                      >
                        {bucket.shortLabel}
                      </text>
                    </g>
                  );
                })}

                {linePoints.length > 1 ? (
                  <polyline
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="2.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={linePoints.join(' ')}
                  />
                ) : null}

                {buckets.map((bucket, idx) => {
                  if (bucket.completionRate === null) return null;
                  const cx = padLeft + idx * stepX + stepX / 2;
                  const cy = padTop + plotH * (1 - bucket.completionRate / 100);
                  return (
                    <circle
                      key={`pt-${bucket.key}`}
                      cx={cx}
                      cy={cy}
                      r={hoveredIdx === idx ? 5.5 : 4}
                      fill="var(--bg-surface)"
                      stroke="var(--accent)"
                      strokeWidth="2.5"
                    />
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Category & Priority Breakdowns */}
          <div className="analytics-split">
            <div className="card chart-card">
              <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>Category Performance</h2>
              {report.categories.length === 0 ? (
                <p className="field-hint">No categorized tasks in this timeframe yet.</p>
              ) : (
                <div className="bar-list">
                  {report.categories.map((cat) => (
                    <div key={cat.categoryId ?? 'general'} className="bar-row">
                      <div className="bar-row-head">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600 }}>
                          <span className="cat-dot" style={{ backgroundColor: cat.color }} aria-hidden="true" />
                          <span>{cat.name}</span>
                        </span>
                        <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-secondary)' }}>
                          {cat.completed}/{cat.total} ({cat.completionRate ?? 0}%)
                        </span>
                      </div>
                      <div className="bar-track">
                        <div
                          className="bar-fill"
                          style={{
                            inlineSize: `${cat.completionRate ?? 0}%`,
                            backgroundColor: cat.color,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card chart-card">
              <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>Priority Breakdown</h2>
              <div className="bar-list">
                {report.priorities.map((prio) => (
                  <div key={prio.priority} className="bar-row">
                    <div className="bar-row-head">
                      <span style={{ fontWeight: 600, textTransform: 'capitalize' }}>{prio.priority}</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-secondary)' }}>
                        {prio.completed}/{prio.total} ({prio.completionRate ?? 0}%)
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{
                          inlineSize: `${prio.completionRate ?? 0}%`,
                          backgroundColor:
                            prio.priority === 'urgent'
                              ? 'var(--danger)'
                              : prio.priority === 'high'
                                ? 'var(--warning)'
                                : 'var(--accent)',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {report.projects.length > 0 ? (
            <div className="card chart-card">
              <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>Project Performance</h2>
              <div className="bar-list">
                {report.projects.map((proj) => (
                  <div key={proj.projectId ?? 'no-project'} className="bar-row">
                    <div className="bar-row-head">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600 }}>
                        <span className="cat-dot" style={{ backgroundColor: proj.color }} aria-hidden="true" />
                        <span>{proj.name}</span>
                      </span>
                      <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-secondary)' }}>
                        {proj.completed}/{proj.total} ({proj.completionRate ?? 0}%)
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{
                          inlineSize: `${proj.completionRate ?? 0}%`,
                          backgroundColor: proj.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* Accessible Data Table for Chart Values */}
          <details className="card" style={{ padding: '1rem 1.25rem' }}>
            <summary style={{ fontWeight: 600, cursor: 'pointer' }}>
              Detailed {PERIOD_TABS.find((t) => t.id === period)?.label} Breakdown Table
            </summary>
            <div
              className="data-table-wrap"
              style={{ marginTop: '0.875rem' }}
              tabIndex={0}
              role="region"
              aria-label={`Performance breakdown table by ${period}`}
            >
              <table className="data-table">
                <caption>Performance breakdown by {period}</caption>
                <thead>
                  <tr>
                    <th scope="col">Period</th>
                    <th scope="col">Completed</th>
                    <th scope="col">Pending / Rolled</th>
                    <th scope="col">Total</th>
                    <th scope="col">Completion %</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((b) => (
                    <tr key={b.key}>
                      <td>{b.label}</td>
                      <td>{b.completed}</td>
                      <td>{b.pending + b.rolledOver}</td>
                      <td>{b.total}</td>
                      <td>{b.completionRate !== null ? `${b.completionRate}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      ) : null}
    </section>
  );
}
