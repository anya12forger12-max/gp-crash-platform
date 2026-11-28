import { useId } from "react";
import { Icon, type IconName } from "./icons.js";
import { ProgressBar, TimeAgo } from "./interactive.js";
import { Card, CardBody, CardHeader } from "./primitives.js";

const VIEW_WIDTH = 320;
const DEFAULT_VIEW_HEIGHT = 160;

function truncateLabel(value: string, max = 8): string {
  return value.length > max ? `${value.slice(0, Math.max(1, max - 1))}…` : value;
}

function finiteEntries<T>(values: T[], read: (value: T, index: number) => { value: number; label?: string }) {
  return values
    .map((item, index) => read(item, index))
    .filter((entry): entry is { value: number; label?: string } => Number.isFinite(entry.value));
}

function EmptyChart({ label }: { label: string }) {
  return (
    <div role="img" aria-label={`${label}: no data`} className="ds-chart ds-body">
      No data available for {label}
    </div>
  );
}

export interface LineChartProps {
  points: number[];
  labels?: string[];
  label: string;
  height?: number;
  /** A CSS colour value, normally a design-token var such as `var(--brand-purple)`. */
  color?: string;
}

export function LineChart({ points, labels, label, height = DEFAULT_VIEW_HEIGHT, color }: LineChartProps) {
  const descId = useId();
  const entries = finiteEntries(points, (value, index) => ({ value, label: labels?.[index] }));
  if (entries.length === 0) return <EmptyChart label={label} />;

  const viewHeight = Math.max(80, height);
  const padX = VIEW_WIDTH * 0.08;
  const padY = viewHeight * 0.16;
  const plotWidth = VIEW_WIDTH - padX * 2;
  const plotHeight = viewHeight - padY * 2;
  const values = entries.map((entry) => entry.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const coordinates = entries.map((entry, index) => ({
    ...entry,
    x: entries.length === 1 ? VIEW_WIDTH / 2 : padX + (index / (entries.length - 1)) * plotWidth,
    y: padY + ((max - entry.value) / range) * plotHeight,
  }));
  const summary = `${entries.length} point${entries.length === 1 ? "" : "s"}; low ${min}, high ${max}.`;

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${viewHeight}`}
      className="ds-chart"
      role="img"
      aria-label={label}
      aria-describedby={descId}
    >
      <title>{label}</title>
      <desc id={descId}>{summary}</desc>
      {[0, 1, 2, 3].map((step) => {
        const y = padY + (plotHeight / 3) * step;
        return <line key={step} x1={padX} x2={VIEW_WIDTH - padX} y1={y} y2={y} className="ds-chart__grid" />;
      })}
      {coordinates.length > 1 ? (
        <polyline
          className="ds-chart__line"
          points={coordinates.map((point) => `${point.x},${point.y}`).join(" ")}
          style={color ? { stroke: color } : undefined}
        />
      ) : null}
      {coordinates.map((point, index) => (
        <circle
          key={`point-${index}`}
          cx={point.x}
          cy={point.y}
          r={3}
          fill={color ?? "var(--brand-cyan)"}
        >
          <title>{`${point.label ?? `Point ${index + 1}`}: ${point.value}`}</title>
        </circle>
      ))}
      {labels && labels.length > 0
        ? coordinates.map((point, index) => {
            const full = point.label ?? String(index + 1);
            return (
              <text
                key={`label-${index}`}
                x={point.x}
                y={viewHeight - padY / 2}
                textAnchor="middle"
                className="ds-chart__label"
              >
                <title>{full}</title>
                {truncateLabel(full)}
              </text>
            );
          })
        : null}
    </svg>
  );
}

export interface BarChartProps {
  values: number[];
  labels?: string[];
  label: string;
  height?: number;
}

export function BarChart({ values, labels, label, height = DEFAULT_VIEW_HEIGHT }: BarChartProps) {
  const descId = useId();
  const entries = finiteEntries(values, (value, index) => ({ value, label: labels?.[index] }));
  if (entries.length === 0) return <EmptyChart label={label} />;

  const viewHeight = Math.max(80, height);
  const padX = VIEW_WIDTH * 0.08;
  const padY = viewHeight * 0.16;
  const plotWidth = VIEW_WIDTH - padX * 2;
  const plotHeight = viewHeight - padY * 2;
  const numbers = entries.map((entry) => entry.value);
  const min = Math.min(0, ...numbers);
  const max = Math.max(0, ...numbers);
  const range = max - min || 1;
  const zeroY = padY + ((max - 0) / range) * plotHeight;
  const slot = plotWidth / entries.length;
  const barWidth = Math.max(2, slot * 0.6);
  const summary = `${entries.length} bar${entries.length === 1 ? "" : "s"}; low ${Math.min(...numbers)}, high ${Math.max(...numbers)}.`;

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${viewHeight}`}
      className="ds-chart"
      role="img"
      aria-label={label}
      aria-describedby={descId}
    >
      <title>{label}</title>
      <desc id={descId}>{summary}</desc>
      {[0, 0.5, 1].map((step) => {
        const y = padY + plotHeight * step;
        return <line key={step} x1={padX} x2={VIEW_WIDTH - padX} y1={y} y2={y} className="ds-chart__grid" />;
      })}
      {entries.map((entry, index) => {
        const x = padX + slot * index + (slot - barWidth) / 2;
        const valueY = padY + ((max - entry.value) / range) * plotHeight;
        const top = Math.min(valueY, zeroY);
        const barHeight = Math.max(1, Math.abs(valueY - zeroY));
        const full = entry.label ?? String(index + 1);
        return (
          <g key={`bar-${index}`}>
            <rect x={x} y={top} width={barWidth} height={barHeight} rx={2} className="ds-chart__bar">
              <title>{`${full}: ${entry.value}`}</title>
            </rect>
            <text
              x={x + barWidth / 2}
              y={Math.max(padY * 0.6, entry.value >= 0 ? top - 4 : top + barHeight + 10)}
              textAnchor="middle"
              className="ds-chart__label"
            >
              {truncateLabel(String(entry.value), 5)}
            </text>
            {labels && labels.length > 0 ? (
              <text x={x + barWidth / 2} y={viewHeight - padY / 2} textAnchor="middle" className="ds-chart__label">
                <title>{full}</title>
                {truncateLabel(full)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

export type StatTone = "neutral" | "success" | "warning" | "danger" | "info";

const STAT_TONE_COLOR: Record<StatTone, string> = {
  neutral: "var(--text-strong)",
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--danger)",
  info: "var(--info)",
};

export interface StatCardProps {
  label: string;
  value: string | number;
  hint?: string;
  icon?: IconName;
  tone?: StatTone;
}

export function StatCard({ label, value, hint, icon, tone = "neutral" }: StatCardProps) {
  return (
    <Card variant="stats">
      <CardHeader className="flex items-center justify-between gap-[var(--space-2)]">
        <span className="ds-meta">{label}</span>
        {icon ? (
          <span aria-hidden style={{ color: STAT_TONE_COLOR[tone] }}>
            <Icon name={icon} size={18} />
          </span>
        ) : null}
      </CardHeader>
      <CardBody>
        <p className="ds-numeric text-[var(--text-2xl)] font-bold" style={{ color: STAT_TONE_COLOR[tone] }}>
          {value}
        </p>
        {hint ? <p className="ds-body mt-[var(--space-1)]">{hint}</p> : null}
      </CardBody>
    </Card>
  );
}

export interface RankingIndicatorProps {
  rank: number;
  label?: string;
}

export function RankingIndicator({ rank, label }: RankingIndicatorProps) {
  return (
    <span
      role="img"
      aria-label={label ?? `Rank ${rank}`}
      className="ds-meta inline-flex min-h-[var(--tap-min)] items-center gap-[var(--space-1)] rounded-[var(--radius-chip)] border border-[var(--border-glass)] px-[var(--space-2)] py-[var(--space-1)]"
    >
      <Icon name="trophy" size={16} aria-hidden />
      {`#${rank}`}
    </span>
  );
}

export type ActivityTone = "neutral" | "success" | "warning" | "danger" | "info";

const ACTIVITY_TONE_COLOR: Record<ActivityTone, string> = {
  neutral: "var(--brand-cyan)",
  success: "var(--success)",
  warning: "var(--warning)",
  danger: "var(--danger)",
  info: "var(--info)",
};

export interface ActivityEvent {
  id: string;
  at: string | number | Date;
  label: string;
  detail?: string;
  tone?: ActivityTone;
}

export function ActivityTimeline({ events }: { events: ActivityEvent[] }) {
  if (events.length === 0) return <p className="ds-body">No activity yet.</p>;
  return (
    <ol aria-label="Activity timeline" className="flex flex-col gap-[var(--space-3)]">
      {events.map((event) => (
        <li key={event.id} className="flex gap-[var(--space-3)]">
          <span
            aria-hidden
            className="mt-[var(--space-2)] h-[var(--space-2)] w-[var(--space-2)] shrink-0 rounded-full"
            style={{ backgroundColor: ACTIVITY_TONE_COLOR[event.tone ?? "neutral"] }}
          />
          <div className="min-w-0 flex-1">
            <p className="ds-toast__title">{event.label}</p>
            {event.detail ? <p className="ds-body">{event.detail}</p> : null}
            <p className="ds-meta mt-[var(--space-1)]">
              <TimeAgo at={event.at} />
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export interface VipProgressProps {
  tier: string;
  percent: number;
  nextTier?: string;
  benefits?: string[];
}

export function VipProgress({ tier, percent, nextTier, benefits }: VipProgressProps) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <Card variant="vip">
      <CardHeader className="flex items-center justify-between gap-[var(--space-3)]">
        <span className="ds-heading">{tier}</span>
        {nextTier ? <span className="ds-meta">{`Next: ${nextTier}`}</span> : null}
      </CardHeader>
      <CardBody className="flex flex-col gap-[var(--space-3)]">
        <ProgressBar percent={clamped} label={nextTier ? `${tier} progress to ${nextTier}` : `${tier} progress`} />
        <p className="ds-meta ds-numeric">{`${Math.round(clamped)}%`}</p>
        {benefits && benefits.length > 0 ? (
          <ul className="flex flex-col gap-[var(--space-2)]">
            {benefits.map((benefit, index) => (
              <li key={`${index}-${benefit}`} className="flex items-center gap-[var(--space-2)] ds-body">
                <Icon name="check" size={16} aria-hidden />
                {benefit}
              </li>
            ))}
          </ul>
        ) : null}
      </CardBody>
    </Card>
  );
}
