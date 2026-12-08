import { PolarChartData } from '../charts/polar-chart/polar-chart.component';
import { formatDurationMilliseconds, formatDurationParts } from '../shared/utils/duration-format';

export type ComparisonEntityType = 'machines' | 'operators';
export const MIN_COMPARISONS = 2;
export const MAX_COMPARISONS = 5;

export interface ComparisonPolarChartData extends PolarChartData {
  percentMax: number;
}

interface MetricRow {
  label: string;
  value: string;
  rawValue: number;
  delta?: MetricDelta | null;
  format: 'percent' | 'duration' | 'number';
}

interface MetricDelta {
  direction: 'up' | 'down';
  icon: 'arrow_drop_up' | 'arrow_drop_down';
  display: string;
}

export interface ComparisonColumn {
  title: string;
  subtitle: string;
  rows: MetricRow[];
  rawData: any | null;
}

export interface ComparisonResultInput {
  title: string;
  subtitle: string;
  rawData: any | null;
}

export function buildComparisonResults(entries: ComparisonResultInput[], type: ComparisonEntityType, sameEntity = false) {
  return new ComparisonResultsBuilder(type, sameEntity).build(entries);
}

class ComparisonResultsBuilder {
  constructor(private entityType: ComparisonEntityType, private sameEntity: boolean) {}

  build(entries: ComparisonResultInput[]) {
    const columns = entries.map(entry => ({
      ...entry,
      rows: entry.rawData ? this.toMetricRows(entry.rawData) : []
    }));
    return {
      columns: this.applyDifferenceIndicators(columns),
      chart: this.buildPolarChartData(columns)
    };
  }

  private toMetricRows(row: any | null): MetricRow[] {
    const performance = row?.metrics?.performance || {};
    const output = row?.metrics?.output || {};
    const runtime = row?.metrics?.runtime || {};

    return [
      {
        label: 'Availability%',
        value: this.percentValue(performance.availability),
        rawValue: this.percentNumber(performance.availability),
        format: 'percent'
      },
      {
        label: 'Efficiency%',
        value: this.percentValue(performance.efficiency),
        rawValue: this.percentNumber(performance.efficiency),
        format: 'percent'
      },
      {
        label: 'Throughput%',
        value: this.percentValue(performance.throughput),
        rawValue: this.percentNumber(performance.throughput),
        format: 'percent'
      },
      {
        label: this.overallEfficiencyLabel(),
        value: this.percentValue(performance.oee),
        rawValue: this.percentNumber(performance.oee),
        format: 'percent'
      },
      {
        label: 'Runtime',
        value: this.durationValue(runtime),
        rawValue: this.runtimeMsValue(runtime),
        format: 'duration'
      },
      {
        label: 'Total Count',
        value: this.numberValue(output.totalCount),
        rawValue: Number(output.totalCount || 0),
        format: 'number'
      }
    ];
  }

  private applyDifferenceIndicators(columns: ComparisonColumn[]): ComparisonColumn[] {
    return columns.map((column, index) => {
      const reference = columns[columns.length === 2 && index === 0 ? 1 : 0];
      if (reference === column || !reference?.rawData || !column.rawData) return column;
      return {
        ...column,
        rows: column.rows.map((row, rowIndex) => ({
          ...row,
          delta: this.buildMetricDelta(row.rawValue, reference.rows[rowIndex].rawValue, row.format)
        }))
      };
    });
  }

  private buildMetricDelta(value: number, comparisonValue: number, format: MetricRow['format']): MetricDelta | null {
    const diff = value - comparisonValue;
    if (Math.abs(diff) < 0.0001) return null;

    return {
      direction: diff > 0 ? 'up' : 'down',
      icon: diff > 0 ? 'arrow_drop_up' : 'arrow_drop_down',
      display: `${diff > 0 ? '+' : '-'}${this.formatDeltaValue(Math.abs(diff), format)}`
    };
  }

  private formatDeltaValue(value: number, format: MetricRow['format']): string {
    if (format === 'percent') {
      return `${value.toFixed(2)} pp`;
    }
    if (format === 'duration') {
      return this.durationFromMs(value);
    }
    return value.toLocaleString(undefined, { maximumFractionDigits: 0 });
  }

  private buildPolarChartData(columns: ComparisonColumn[]): ComparisonPolarChartData | null {
    const sameEntity = this.sameEntity;
    const series = columns.filter(column => column.rawData !== null).map(column => {
      const performance = column.rawData.metrics?.performance || {};
      return {
        name: sameEntity ? column.title + ' — ' + column.subtitle : column.title,
        values: {
          totalCount: this.totalCountValue(column.rawData),
          availability: this.percentNumber(performance.availability),
          efficiency: this.percentNumber(performance.efficiency),
          throughput: this.percentNumber(performance.throughput),
          oee: this.percentNumber(performance.oee)
        }
      };
    });
    if (!series.length) return null;

    const totalCountMax = Math.max(1, ...series.map(({ values }) => values.totalCount));
    const percentMax = Math.ceil(Math.max(100, ...series.flatMap(({ values }) =>
      [values.availability, values.efficiency, values.throughput, values.oee])) / 10) * 10;
    return {
      percentMax,
      axes: [
        { key: 'totalCount', label: 'Total Count', max: totalCountMax, unit: 'count' },
        { key: 'availability', label: 'Availability%', max: percentMax, unit: 'percent' },
        { key: 'efficiency', label: 'Efficiency%', max: percentMax, unit: 'percent' },
        { key: 'throughput', label: 'Throughput%', max: percentMax, unit: 'percent' },
        { key: 'oee', label: this.overallEfficiencyLabel(), max: percentMax, unit: 'percent' }
      ],
      series
    };
  }

  private totalCountValue(row: any | null): number {
    const count = Number(row?.metrics?.output?.totalCount);
    return Number.isFinite(count) ? count : 0;
  }

  private overallEfficiencyLabel(): 'OEE%' | 'OOE%' {
    return this.entityType === 'operators' ? 'OOE%' : 'OEE%';
  }

  private percentNumber(metric: any): number {
    const percent = metric?.percentage != null ? Number(metric.percentage) : Number(metric?.value) * 100;
    return Number.isFinite(percent) ? percent : 0;
  }

  private percentValue(metric: any): string {
    if (metric?.percentage !== undefined && metric?.percentage !== null) {
      return `${Number(metric.percentage).toFixed(2)}%`;
    }
    if (metric?.value !== undefined && metric?.value !== null) {
      return `${(Number(metric.value) * 100).toFixed(2)}%`;
    }
    return '0.00%';
  }

  private durationValue(runtime: any): string {
    if (runtime?.formatted) {
      return formatDurationParts(runtime.formatted);
    }
    const totalMs = this.runtimeMsValue(runtime);
    return this.durationFromMs(totalMs);
  }

  private runtimeMsValue(runtime: any): number {
    return Number(runtime?.total || 0);
  }

  private durationFromMs(totalMs: number): string {
    return formatDurationMilliseconds(totalMs);
  }

  private numberValue(value: any): string {
    return Number(value || 0).toLocaleString();
  }

}
