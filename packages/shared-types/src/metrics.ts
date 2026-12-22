import Decimal from "decimal.js";

/**
 * Minimal Prometheus text exposition for the two services that need
 * gameplay/connection metrics (game and realtime).
 *
 * Deliberately dependency-free: a full client library would add a native
 * dependency to every service image, while these four metric shapes are all
 * the candidate alerts currently require. Money counters keep their values as
 * Decimal so 8dp stake/payout totals cannot drift through a JS float.
 */
export type MetricLabels = Record<string, string>;

const METRIC_NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;

function assertMetricName(name: string): void {
  if (!METRIC_NAME.test(name)) throw new Error(`invalid metric name: ${name}`);
}

function labelText(labels: MetricLabels): string {
  const entries = Object.entries(labels)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "";
  const body = entries
    .map(([key, value]) => `${key}="${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`)
    .join(",");
  return `{${body}}`;
}

function numeric(value: Decimal.Value): Decimal {
  const parsed = new Decimal(value);
  if (!parsed.isFinite()) throw new Error("metric value must be finite");
  return parsed;
}

interface Series {
  labels: MetricLabels;
  value: Decimal;
}

interface HistogramSeries {
  labels: MetricLabels;
  buckets: number[];
  sum: number;
  count: number;
}

export interface Counter {
  inc(labels?: MetricLabels, value?: Decimal.Value): void;
}

export interface Gauge {
  set(labelsOrValue: MetricLabels | Decimal.Value, value?: Decimal.Value): void;
  inc(labels?: MetricLabels, value?: Decimal.Value): void;
  dec(labels?: MetricLabels, value?: Decimal.Value): void;
}

export interface Histogram {
  observe(labels: MetricLabels, value: number): void;
}

export interface MetricRegistry {
  counter(name: string, help: string): Counter;
  gauge(name: string, help: string): Gauge;
  histogram(name: string, help: string, buckets?: number[]): Histogram;
  render(): string;
}

/** Convert an 8dp money string into the integer units expected by the RTP alerts. */
export function moneyToScaledUnits(value: Decimal.Value): string {
  return numeric(value).times("100000000").toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toString();
}

export function createMetricRegistry(): MetricRegistry {
  const counters = new Map<string, { help: string; series: Map<string, Series> }>();
  const gauges = new Map<string, { help: string; series: Map<string, Series> }>();
  const histograms = new Map<string, { help: string; buckets: number[]; series: Map<string, HistogramSeries> }>();

  const seriesKey = (labels: MetricLabels): string => JSON.stringify(Object.entries(labels).sort());

  const counter = (name: string, help: string): Counter => {
    assertMetricName(name);
    let metric = counters.get(name);
    if (!metric) {
      metric = { help, series: new Map() };
      counters.set(name, metric);
    }
    return {
      inc(labels = {}, value = 1): void {
        const key = seriesKey(labels);
        const existing = metric!.series.get(key);
        if (existing) existing.value = existing.value.plus(numeric(value));
        else metric!.series.set(key, { labels: { ...labels }, value: numeric(value) });
      },
    };
  };

  const gauge = (name: string, help: string): Gauge => {
    assertMetricName(name);
    let metric = gauges.get(name);
    if (!metric) {
      metric = { help, series: new Map() };
      gauges.set(name, metric);
    }
    const get = (labels: MetricLabels): Series => {
      const key = seriesKey(labels);
      let value = metric!.series.get(key);
      if (!value) {
        value = { labels: { ...labels }, value: new Decimal(0) };
        metric!.series.set(key, value);
      }
      return value;
    };
    return {
      set(labelsOrValue, value): void {
        const hasLabels = typeof labelsOrValue === "object" && labelsOrValue !== null && !Decimal.isDecimal(labelsOrValue);
        const target = hasLabels ? get(labelsOrValue as MetricLabels) : get({});
        target.value = numeric(hasLabels ? (value ?? 0) : (labelsOrValue as Decimal.Value));
      },
      inc(labels = {}, value = 1): void {
        const target = get(labels);
        target.value = target.value.plus(numeric(value));
      },
      dec(labels = {}, value = 1): void {
        const target = get(labels);
        target.value = target.value.minus(numeric(value));
      },
    };
  };

  const histogram = (name: string, help: string, buckets: number[] = [5, 10, 25, 50, 100, 200, 300, 500, 1000]): Histogram => {
    assertMetricName(name);
    if (
      buckets.length === 0 ||
      buckets.some((b) => !Number.isFinite(b)) ||
      buckets.some((b, i) => i > 0 && b <= buckets[i - 1]!)
    ) {
      throw new Error("histogram buckets must be a non-empty strictly increasing finite list");
    }
    const existing = histograms.get(name);
    if (existing && existing.buckets.join(",") !== buckets.join(",")) {
      throw new Error(`histogram ${name} already registered with different buckets`);
    }
    const metric = existing ?? { help, buckets: [...buckets], series: new Map<string, HistogramSeries>() };
    histograms.set(name, metric);
    return {
      observe(labels, value): void {
        if (!Number.isFinite(value)) throw new Error("histogram observation must be finite");
        const key = seriesKey(labels);
        let series = metric.series.get(key);
        if (!series) {
          series = { labels: { ...labels }, buckets: metric.buckets.map(() => 0), sum: 0, count: 0 };
          metric.series.set(key, series);
        }
        for (let i = 0; i < series.buckets.length; i += 1) {
          if (value <= metric.buckets[i]!) series.buckets[i] = (series.buckets[i] ?? 0) + 1;
        }
        series.sum += value;
        series.count += 1;
      },
    };
  };

  const render = (): string => {
    const lines: string[] = [];
    for (const [name, metric] of [...counters.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} counter`);
      for (const series of [...metric.series.values()].sort((a, b) => labelText(a.labels).localeCompare(labelText(b.labels)))) {
        lines.push(`${name}${labelText(series.labels)} ${series.value.toString()}`);
      }
    }
    for (const [name, metric] of [...gauges.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} gauge`);
      for (const series of [...metric.series.values()].sort((a, b) => labelText(a.labels).localeCompare(labelText(b.labels)))) {
        lines.push(`${name}${labelText(series.labels)} ${series.value.toString()}`);
      }
    }
    for (const [name, metric] of [...histograms.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} histogram`);
      const ordered = [...metric.series.values()].sort((a, b) => labelText(a.labels).localeCompare(labelText(b.labels)));
      for (const series of ordered) {
        for (let i = 0; i < metric.buckets.length; i += 1) {
          lines.push(`${name}_bucket${labelText({ ...series.labels, le: String(metric.buckets[i]) })} ${series.buckets[i]}`);
        }
        lines.push(`${name}_bucket${labelText({ ...series.labels, le: "+Inf" })} ${series.count}`);
        lines.push(`${name}_sum${labelText(series.labels)} ${series.sum}`);
        lines.push(`${name}_count${labelText(series.labels)} ${series.count}`);
      }
    }
    return `${lines.join("\n")}\n`;
  };

  return { counter, gauge, histogram, render };
}
