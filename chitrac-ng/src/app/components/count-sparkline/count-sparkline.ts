import type { CountSparklinePoint, DashboardCacheState } from '../../services/websocket.service';
import type { DateTimeService } from '../../services/date-time.service';

export interface CountSparkline {
  sparklineData?: SparklineDataPoint[];
  comparisonSparklineData?: SparklineDataPoint[];
  sparklineLinePoints?: string;
  comparisonSparklineLinePoints?: string;
  sparklineAreaPath?: string;
  sparklineSegments?: SparklineSegment[];
}

type SparklineShiftState = "shift" | "break" | "outsideShift";

export interface SparklineDataPoint {
  value: number;
  shiftState: SparklineShiftState;
}

interface SparklineRenderPoint extends SparklineDataPoint {
  x: number;
  y: number;
}

interface SparklineSegment {
  shiftState: SparklineShiftState;
  linePoints: string;
}

export function showCountSparkline(dates: DateTimeService, start: string, end: string): boolean {
  const timeframe = dates.getTimeframe();
  if (timeframe) return timeframe === 'today';
  if (dates.getLiveMode()) return true;
  const today = new Date().toDateString();
  return !dates.getConfirmed() && [start, end].every(value => new Date(value).toDateString() === today);
}

export function countSparkline(cache?: DashboardCacheState | null, fallback?: () => SparklineDataPoint[]): CountSparkline {
  const sparkline = cache?.countSparkline || cache?.dashboard?.counts?.sparkline ||
    cache?.today?.countSparkline || cache?.currentShift?.countSparkline;
  const data = toPoints(sparkline?.allMachines);
  if (data.length < 2) return fallback ? renderSparkline(fallback(), []) : {};

  const dayMs = 24 * 60 * 60 * 1000;
  const start = new Date(sparkline?.range?.start).getTime() - dayMs;
  const end = new Date(sparkline?.range?.end).getTime() - dayMs;
  const history = sparkline?.history?.allMachines;
  const comparison = Array.isArray(history) ? history.filter(point => {
    const timestamp = new Date(point?.minuteStart).getTime();
    return timestamp >= start && timestamp < end;
  }) : [];
  return renderSparkline(data, toPoints(comparison));
}

function toPoints(points?: CountSparklinePoint[]): SparklineDataPoint[] {
  if (!Array.isArray(points)) return [];
  return points.map(point => ({
    value: Number(point?.count),
    shiftState: normalizeSparklineShiftState(point?.shiftState),
  })).filter(point => Number.isFinite(point.value));
}

function renderSparkline(data: SparklineDataPoint[], comparisonData: SparklineDataPoint[]): CountSparkline {
  const width = 160;
  const height = 48;
  const values = [
    ...data.map((point) => point.value),
    ...comparisonData.map((point) => point.value),
  ];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const points = data.map((value, index) => {
    const x = (index / (data.length - 1)) * width;
    const y = height - ((value.value - min) / range) * (height - 8) - 4;
    return { ...value, x, y };
  });
  const linePoints = points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
  const comparisonLinePoints = comparisonData.length >= 2
    ? comparisonData.map((value, index) => {
      const x = (index / (comparisonData.length - 1)) * width;
      const y = height - ((value.value - min) / range) * (height - 8) - 4;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(" ")
    : undefined;
  const areaPath = [
    `M0,${height}`,
    ...points.map((point) => `L${point.x.toFixed(2)},${point.y.toFixed(2)}`),
    `L${width},${height}`,
    "Z",
  ].join(" ");

  return {
    sparklineData: data,
    comparisonSparklineData: comparisonData,
    sparklineLinePoints: linePoints,
    comparisonSparklineLinePoints: comparisonLinePoints,
    sparklineAreaPath: areaPath,
    sparklineSegments: buildSparklineSegments(points),
  };
}

function normalizeSparklineShiftState(value: unknown): SparklineShiftState {
  return value === "break" || value === "outsideShift" ? value : "shift";
}

function buildSparklineSegments(points: SparklineRenderPoint[]): SparklineSegment[] {
  const segments: { shiftState: SparklineShiftState; points: SparklineRenderPoint[] }[] = [];

  for (let index = 1; index < points.length; index += 1) {
    const shiftState = points[index].shiftState;
    const previousPoint = points[index - 1];
    const point = points[index];
    const currentSegment = segments[segments.length - 1];

    if (currentSegment?.shiftState === shiftState) {
      currentSegment.points.push(point);
    } else {
      segments.push({ shiftState, points: [previousPoint, point] });
    }
  }

  return segments.map((segment) => ({
    shiftState: segment.shiftState,
    linePoints: segment.points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" "),
  }));
}
