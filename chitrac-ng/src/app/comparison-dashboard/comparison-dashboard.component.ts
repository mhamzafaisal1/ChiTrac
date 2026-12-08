import { CommonModule } from '@angular/common';
import { WizardProgressComponent } from '../components/wizard-progress/wizard-progress.component';
import { TimeframePickerComponent, TimeframeSelection, TimeframePickerMode } from '../components/timeframe-picker/timeframe-picker.component';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { forkJoin, map, Subscription } from 'rxjs';

import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';

import { ConfigurationService } from '../configuration.service';
import { MachineConfig } from '../shared/models/machine.model';
import { OperatorConfig } from '../shared/models/operator.model';
import { MachineService } from '../services/machine.service';
import { OperatorService } from '../services/operator.service';
import { PolarChartComponent, PolarChartData } from '../charts/polar-chart/polar-chart.component';
import { ShiftListItem, ShiftService } from '../services/shift.service';
import { formatDurationMilliseconds, formatDurationParts } from '../shared/utils/duration-format';

type ComparisonEntityType = 'machines' | 'operators';
type WizardStep = 'chooseType' | 'chooseEntities' | 'chooseTimeframes' | 'results';
type TimeframeKey = 'primary' | 'secondary';
type PickerMode = TimeframePickerMode;

interface ComparisonOption {
  id: number;
  label: string;
  raw: MachineConfig | OperatorConfig;
}

interface ComparisonSelection {
  id: number | null;
}

interface ComparisonPolarChartData extends PolarChartData {
  percentMax: number;
}

interface ComparisonTimeframe {
  start: Date;
  end: Date;
  shiftId: string | null;
  mode?: PickerMode;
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

interface ComparisonColumn {
  title: string;
  subtitle: string;
  rows: MetricRow[];
  rawData: any | null;
}

interface WizardSnapshot {
  step: WizardStep;
  entityType: ComparisonEntityType | null;
  selections: ComparisonSelection[];
  primaryTimeframe: ComparisonTimeframe | null;
  secondaryTimeframe: ComparisonTimeframe | null;
  activePicker: TimeframeKey | null;
  resultColumns: ComparisonColumn[];
  polarChartData: ComparisonPolarChartData | null;
  errorMessage: string | null;
}

@Component({
  selector: 'app-comparison-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    TimeframePickerComponent,
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    PolarChartComponent,
    WizardProgressComponent
  ],
  templateUrl: './comparison-dashboard.component.html',
  styleUrls: ['./comparison-dashboard.component.scss']
})
export class ComparisonDashboardComponent implements OnInit, OnDestroy {
  readonly wizardSteps: readonly { key: WizardStep; label: string }[] = [
    { key: 'chooseType', label: 'Type' },
    { key: 'chooseEntities', label: 'Selections' },
    { key: 'chooseTimeframes', label: 'Timeframe' },
    { key: 'results', label: 'Results' }
  ];
  readonly progressSteps = this.wizardSteps.map(({ label }) => label);
  step: WizardStep = 'chooseType';

  get progressIndex(): number {
    return this.wizardSteps.findIndex(({ key }) => key === this.step);
  }
  entityType: ComparisonEntityType | null = null;
  options: ComparisonOption[] = [];
  machines: ComparisonOption[] = [];
  operators: ComparisonOption[] = [];

  readonly minComparisons = 2;
  readonly maxComparisons = 5;
  selections = this.initialSelections();
  primaryTimeframe: ComparisonTimeframe | null = null;
  secondaryTimeframe: ComparisonTimeframe | null = null;
  activePicker: TimeframeKey | null = null;
  pickerStart: Date = this.startOfToday();
  pickerEnd: Date = new Date();
  pickerShiftId: string | null = null;
  pickerMode: PickerMode = 'custom';
  shifts: ShiftListItem[] = [];
  shiftsLoadError: string | null = null;
  resultColumns: ComparisonColumn[] = [];
  polarChartData: ComparisonPolarChartData | null = null;
  historyStack: WizardSnapshot[] = [];
  isLoadingOptions = false;
  isLoadingResults = false;
  errorMessage: string | null = null;
  private comparisonRequest?: Subscription;

  constructor(
    private configurationService: ConfigurationService,
    private machineService: MachineService,
    private operatorService: OperatorService,
    private shiftService: ShiftService
  ) {}

  ngOnInit(): void {
    this.loadOptions();
    this.loadShifts();
  }

  ngOnDestroy(): void {
    this.cancelComparison();
  }

  selectEntityType(type: ComparisonEntityType): void {
    this.pushHistory();
    this.entityType = type;
    this.options = type === 'machines' ? this.machines : this.operators;
    this.selections = this.initialSelections();
    this.primaryTimeframe = null;
    this.secondaryTimeframe = null;
    this.resultColumns = [];
    this.polarChartData = null;
    this.errorMessage = null;
    this.step = 'chooseEntities';
  }

  private initialSelections(): ComparisonSelection[] {
    return Array.from({ length: this.minComparisons }, (): ComparisonSelection => ({ id: null }));
  }

  get selectedIds(): number[] {
    return this.selections.flatMap(({ id }) => id === null ? [] : [id]);
  }

  get hasDuplicateTargets(): boolean {
    const ids = this.selectedIds;
    return this.selections.length > this.minComparisons && new Set(ids).size !== ids.length;
  }

  addSelection(): void {
    if (this.selections.length < this.maxComparisons) this.selections.push({ id: null });
  }

  removeSelection(index: number): void {
    if (this.selections.length > this.minComparisons && index > 0 && index < this.selections.length) {
      this.selections.splice(index, 1);
    }
  }

  next(): void {
    if (this.step === 'chooseEntities' && this.canContinueFromEntities()) {
      this.pushHistory();
      this.primaryTimeframe = null;
      this.secondaryTimeframe = null;
      this.activePicker = null;
      this.resultColumns = [];
      this.polarChartData = null;
      this.errorMessage = null;
      this.step = 'chooseTimeframes';
      return;
    }

    if (this.step === 'chooseTimeframes' && this.canContinueFromTimeframes()) {
      this.pushHistory();
      this.buildComparison();
    }
  }

  back(): void {
    this.cancelComparison();
    const previous = this.historyStack.pop();
    if (!previous) {
      this.startOver();
      return;
    }
    this.restoreSnapshot(previous);
  }

  startOver(): void {
    this.cancelComparison();
    this.step = 'chooseType';
    this.entityType = null;
    this.options = [];
    this.selections = this.initialSelections();
    this.primaryTimeframe = null;
    this.secondaryTimeframe = null;
    this.activePicker = null;
    this.resultColumns = [];
    this.polarChartData = null;
    this.errorMessage = null;
    this.historyStack = [];
  }

  isSameEntityComparison(): boolean {
    const [first, second] = this.selections;
    return this.selections.length === 2 && first.id !== null && first.id === second.id;
  }

  canContinueFromEntities(): boolean {
    return this.selections.length >= this.minComparisons && this.selections.length <= this.maxComparisons
      && this.selectedIds.length === this.selections.length && !this.hasDuplicateTargets;
  }

  canContinueFromTimeframes(): boolean {
    if (!this.primaryTimeframe) return false;
    return !this.isSameEntityComparison() || !!this.secondaryTimeframe;
  }

  openPicker(key: TimeframeKey): void {
    this.activePicker = this.activePicker === key ? null : key;
    const current = key === 'primary' ? this.primaryTimeframe : this.secondaryTimeframe;
    this.pickerStart = current?.start ? new Date(current.start) : this.startOfToday();
    this.pickerEnd = current?.end ? new Date(current.end) : new Date();
    this.pickerShiftId = current?.shiftId || null;
    this.pickerMode = current?.mode && current.mode !== 'shift' ? current.mode : 'custom';
  }

  confirmPicker(selection: TimeframeSelection): void {
    if (!this.activePicker) return;
    if (this.activePicker === 'primary') {
      this.primaryTimeframe = selection;
    } else {
      this.secondaryTimeframe = selection;
    }
    this.activePicker = null;
  }

  getOptionLabel(id: number | null): string {
    if (id === null) return '';
    return this.options.find(option => option.id === id)?.label || String(id);
  }

  getPrimaryPickerLabel(): string {
    if (this.isSameEntityComparison()) {
      return this.primaryTimeframe ? this.formatTimeframe(this.primaryTimeframe) : 'Select First Timeframe';
    }
    return this.primaryTimeframe ? this.formatTimeframe(this.primaryTimeframe) : 'Select Timeframe';
  }

  getSecondaryPickerLabel(): string {
    return this.secondaryTimeframe ? this.formatTimeframe(this.secondaryTimeframe) : 'Select Second Timeframe';
  }

  getNextDisabled(): boolean {
    if (this.step === 'chooseEntities') return !this.canContinueFromEntities();
    if (this.step === 'chooseTimeframes') return !this.canContinueFromTimeframes();
    return true;
  }

  getEntityTypeLabel(): string {
    return this.entityType === 'machines' ? 'machines' : this.entityType === 'operators' ? 'operators' : 'items';
  }

  getComparisonModeLabel(): string {
    if (!this.canContinueFromEntities()) return '';
    return this.isSameEntityComparison()
      ? 'Compare one selection across two timeframes'
      : 'Compare ' + this.selections.length + ' selections across one timeframe';
  }

  private loadOptions(): void {
    this.isLoadingOptions = true;
    forkJoin({
      machines: this.configurationService.getMachineConfigs(),
      operators: this.configurationService.getOperatorConfigs()
    }).subscribe({
      next: ({ machines, operators }) => {
        this.machines = machines
          .filter(machine => machine.active !== false && machine.id !== null && machine.id !== undefined)
          .map(machine => ({
            id: Number(machine.id),
            label: `${machine.name || 'Machine'} (${machine.id})`,
            raw: machine
          }))
          .sort((a, b) => a.label.localeCompare(b.label));

        this.operators = operators
          .filter(operator => operator.active !== false && operator.id !== null && operator.id !== undefined)
          .map(operator => ({
            id: Number(operator.id),
            label: `${this.operatorName(operator)} (${operator.id})`,
            raw: operator
          }))
          .sort((a, b) => a.label.localeCompare(b.label));

        this.isLoadingOptions = false;
      },
      error: () => {
        this.errorMessage = 'Unable to load machines and operators.';
        this.isLoadingOptions = false;
      }
    });
  }

  private loadShifts(): void {
    this.shiftService.getActiveShifts().subscribe({
      next: (res) => {
        this.shifts = res.shifts || [];
        this.shiftsLoadError = null;
      },
      error: () => {
        this.shifts = [];
        this.shiftsLoadError = 'Could not load shifts';
      }
    });
  }

  private cancelComparison(): void {
    this.comparisonRequest?.unsubscribe();
    this.comparisonRequest = undefined;
    this.isLoadingResults = false;
  }

  private buildComparison(): void {
    if (!this.entityType || !this.primaryTimeframe || !this.canContinueFromEntities() || !this.canContinueFromTimeframes()) return;

    const primary = this.primaryTimeframe;
    const secondary = this.isSameEntityComparison() ? this.secondaryTimeframe : null;
    const ids = this.selectedIds;
    const firstRequest = this.fetchSummary(primary);
    const requests = secondary
      ? forkJoin([firstRequest, this.fetchSummary(secondary)])
      : firstRequest.pipe(map(rows => [rows]));

    this.step = 'results';
    this.isLoadingResults = true;
    this.errorMessage = null;

    this.comparisonRequest = requests.subscribe({
      next: ([firstRows, secondRows]) => {
        const columns = ids.map((id, index): ComparisonColumn => {
          const useSecondFrame = index === 1 && secondary !== null;
          const rawData = this.findSummaryRow(useSecondFrame ? secondRows : firstRows, id);
          return {
            title: this.getOptionLabel(id),
            subtitle: this.formatTimeframe(useSecondFrame ? secondary : primary),
            rows: rawData ? this.toMetricRows(rawData) : [],
            rawData
          };
        });
        this.resultColumns = this.applyDifferenceIndicators(columns);
        this.polarChartData = this.buildPolarChartData(columns);
        this.isLoadingResults = false;
      },
      error: () => {
        this.resultColumns = [];
        this.polarChartData = null;
        this.errorMessage = 'Unable to load comparison metrics.';
        this.isLoadingResults = false;
      }
    });
  }

  private fetchSummary(timeframe: ComparisonTimeframe) {
    const start = timeframe.start.toISOString();
    const end = timeframe.end.toISOString();
    return this.entityType === 'machines'
      ? this.machineService.getMachinesSummary(start, end, timeframe.shiftId)
      : this.operatorService.getOperatorSummary(start, end, timeframe.shiftId);
  }

  private findSummaryRow(rows: any[], id: number): any | null {
    if (!Array.isArray(rows)) return null;
    if (this.entityType === 'machines') {
      return rows.find(row => Number(row?.machine?.serial) === id) || null;
    }
    return rows.find(row => Number(row?.operator?.id) === id) || null;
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
    const sameEntity = this.isSameEntityComparison();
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

  private operatorName(operator: OperatorConfig): string {
    if (typeof operator.name === 'string') return operator.name || 'Operator';
    const name = operator.name || {};
    return [name.first, name.surname].filter(Boolean).join(' ') || 'Operator';
  }

  private formatTimeframe(timeframe: ComparisonTimeframe): string {
    const shiftLabel = this.getShiftLabel(timeframe.shiftId);
    const suffix = shiftLabel ? ` (${shiftLabel})` : '';
    return `${this.formatDate(timeframe.start)} - ${this.formatDate(timeframe.end)}${suffix}`;
  }

  private getShiftLabel(shiftId: string | null): string {
    if (!shiftId) return '';
    return this.shifts.find(shift => shift._id === shiftId)?.name || 'Shift';
  }

  private formatDate(date: Date): string {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }).format(date);
  }

  private startOfToday(): Date {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  }

  private pushHistory(): void {
    this.historyStack.push({
      step: this.step,
      entityType: this.entityType,
      selections: this.selections.map(selection => ({ ...selection })),
      primaryTimeframe: this.primaryTimeframe ? { ...this.primaryTimeframe } : null,
      secondaryTimeframe: this.secondaryTimeframe ? { ...this.secondaryTimeframe } : null,
      activePicker: this.activePicker,
      resultColumns: this.resultColumns.map(column => ({
        ...column,
        rows: column.rows.map(row => ({ ...row }))
      })),
      polarChartData: this.clonePolarChartData(this.polarChartData),
      errorMessage: this.errorMessage
    });
  }

  private restoreSnapshot(snapshot: WizardSnapshot): void {
    this.step = snapshot.step;
    this.entityType = snapshot.entityType;
    this.options = this.entityType === 'machines' ? this.machines : this.entityType === 'operators' ? this.operators : [];
    this.selections = snapshot.selections.map(selection => ({ ...selection }));
    this.primaryTimeframe = snapshot.primaryTimeframe ? { ...snapshot.primaryTimeframe } : null;
    this.secondaryTimeframe = snapshot.secondaryTimeframe ? { ...snapshot.secondaryTimeframe } : null;
    this.activePicker = snapshot.activePicker;
    this.resultColumns = snapshot.resultColumns.map(column => ({
      ...column,
      rows: column.rows.map(row => ({ ...row }))
    }));
    this.polarChartData = this.clonePolarChartData(snapshot.polarChartData);
    this.errorMessage = snapshot.errorMessage;
    this.isLoadingResults = false;
  }

  private clonePolarChartData(data: ComparisonPolarChartData | null): ComparisonPolarChartData | null {
    if (!data) return null;
    return {
      percentMax: data.percentMax,
      axes: data.axes.map(axis => ({ ...axis })),
      series: data.series.map(series => ({
        ...series,
        values: { ...series.values }
      }))
    };
  }
}
