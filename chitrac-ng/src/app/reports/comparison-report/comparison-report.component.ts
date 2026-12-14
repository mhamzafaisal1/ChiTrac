import { ReportScreenComponent } from '../report-screen.component';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { forkJoin } from 'rxjs';

import { ConfigurationService } from '../../configuration.service';
import { ComparisonResultsComponent } from '../../comparison-dashboard/comparison-results.component';
import {
  buildComparisonResults, ComparisonEntityType, MAX_COMPARISONS, MIN_COMPARISONS
} from '../../comparison-dashboard/comparison-results.model';

interface Option {
  id: number;
  label: string;
}

interface ReportPeriod {
  start: string;
  end: string;
  rows: Array<{
    id: number;
    metrics: {
      performance: Record<'availability' | 'efficiency' | 'throughput' | 'oee',
        { value: number; percentage: string }>;
      runtime: { total: number };
      output: { totalCount: number };
    };
  }>;
}

interface ReportDay {
  date: string;
  allDay: ReportPeriod;
  shifts: Array<{ id: string; name: string; period: ReportPeriod }>;
}

interface ReportData {
  timezone: string;
  days: ReportDay[];
}

interface DayDetail {
  day: ReportDay;
  options: Option[];
  entityType: ComparisonEntityType;
  timezone: string;
}

interface CalendarCell {
  date: Date;
  day?: ReportDay;
  rankings: Array<{ option: Option; score: number | null; gap: number | null }>;
}

const DAY_MS = 86_400_000;
const MIN_DAYS = 2;
const MAX_DAYS = 90;

function dateKey(date: Date): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-');
}

function formatOption(id: number, name: string): Option {
  return { id: Number(id), label: `${name} (${id})` };
}

@Component({
  selector: 'app-comparison-report',
  imports: [
    ReportScreenComponent,
    CommonModule, FormsModule, MatButtonModule, MatDatepickerModule, MatDialogModule,
    MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule
  ],
  providers: [provideNativeDateAdapter()],
  templateUrl: './comparison-report.component.html',
  styleUrls: ['./comparison-report.component.scss'],
})
export class ComparisonReportComponent implements OnInit {
  private readonly config = inject(ConfigurationService);
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);

  readonly minSelections = MIN_COMPARISONS;
  readonly maxSelections = MAX_COMPARISONS;
  readonly minDays = MIN_DAYS;
  readonly maxDays = MAX_DAYS;
  readonly weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  entityType: ComparisonEntityType = 'machines';
  selectedIds: number[] = [];
  startDate: Date | null = null;
  endDate: Date | null = null;
  options: Record<ComparisonEntityType, Option[]> = { machines: [], operators: [] };
  loadingOptions = true;
  optionsError = '';
  loadingReport = false;
  reportError = '';
  report: ReportData | null = null;
  reportOptions: Option[] = [];
  reportType: ComparisonEntityType = 'machines';
  cells: CalendarCell[] = [];
  month = new Date();
  private monthKeys: string[] = [];
  private monthIndex = 0;
  private daysByDate = new Map<string, ReportDay>();

  get dateCount(): number {
    if (!this.startDate || !this.endDate) return 0;
    return (Date.parse(dateKey(this.endDate)) - Date.parse(dateKey(this.startDate))) / DAY_MS + 1;
  }

  get canRun(): boolean {
    return !this.loadingOptions && !this.loadingReport && this.selectedIds.length >= MIN_COMPARISONS &&
      this.selectedIds.length <= MAX_COMPARISONS && this.dateCount >= MIN_DAYS && this.dateCount <= MAX_DAYS;
  }

  get hasPreviousMonth(): boolean {
    return this.monthIndex > 0;
  }

  get hasNextMonth(): boolean {
    return this.monthIndex + 1 < this.monthKeys.length;
  }

  ngOnInit(): void {
    this.loadOptions();
  }

  loadOptions(): void {
    this.loadingOptions = true;
    this.optionsError = '';
    forkJoin({
      machines: this.config.getMachineConfigs(),
      operators: this.config.getOperatorConfigs()
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ({ machines, operators }) => {
        this.options = {
          machines: machines.filter(machine => Number(machine.id) > 0)
            .map(machine => formatOption(machine.id, machine.name || 'Machine')),
          operators: operators.filter(operator => Number(operator.id) > 0)
            .map(operator => {
              const name = typeof operator.name === 'string'
                ? operator.name
                : [operator.name?.first, operator.name?.surname].filter(Boolean).join(' ');
              return formatOption(operator.id, name || 'Operator');
            })
        };
        Object.values(this.options).forEach(options => options.sort((a, b) => a.label.localeCompare(b.label)));
        this.loadingOptions = false;
      },
      error: () => {
        this.optionsError = 'Could not load machines and operators.';
        this.loadingOptions = false;
      }
    });
  }

  runReport(): void {
    if (!this.canRun || !this.startDate || !this.endDate) return;
    const entityType = this.entityType;
    const ids = [...this.selectedIds];
    const options = ids.map(id => this.options[entityType].find(option => option.id === id)!);
    this.loadingReport = true;
    this.reportError = '';
    this.report = null;
    this.http.post<ReportData>('/api/reports/analytics/shift-comparison', {
      entityType, ids, startDate: dateKey(this.startDate), endDate: dateKey(this.endDate)
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: report => {
        this.report = report;
        this.reportOptions = options;
        this.reportType = entityType;
        this.daysByDate = new Map(report.days.map(day => [day.date, day]));
        this.monthKeys = [...new Set(report.days.map(day => day.date.slice(0, 7)))];
        this.monthIndex = 0;
        this.updateCalendar();
        this.loadingReport = false;
      },
      error: () => {
        this.reportError = 'Could not run the comparison report. Try again.';
        this.loadingReport = false;
      }
    });
  }

  navigateMonth(offset: number): void {
    const next = this.monthIndex + offset;
    if (next < 0 || next >= this.monthKeys.length) return;
    this.monthIndex = next;
    this.updateCalendar();
  }

  openDay(day: ReportDay): void {
    if (!this.report) return;
    const data: DayDetail = {
      day, options: this.reportOptions, entityType: this.reportType, timezone: this.report.timezone
    };
    this.dialog.open(ComparisonReportDayComponent, { data, width: '94vw', maxWidth: '1400px' });
  }

  private updateCalendar(): void {
    const monthKey = this.monthKeys[this.monthIndex];
    if (!monthKey) return;
    this.month = new Date(`${monthKey}-01T00:00:00Z`);
    const year = this.month.getUTCFullYear();
    const month = this.month.getUTCMonth();
    const startOffset = this.month.getUTCDay();
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const cellCount = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    this.cells = Array.from({ length: cellCount }, (_, index) => {
      const date = new Date(Date.UTC(year, month, index - startOffset + 1));
      const day = date.getUTCMonth() === month ? this.daysByDate.get(date.toISOString().slice(0, 10)) : undefined;
      return { date, day, rankings: day ? this.rankDay(day) : [] };
    });
  }

  private rankDay(day: ReportDay): CalendarCell['rankings'] {
    const scores = new Map(day.allDay.rows.map(row => [row.id, row.metrics.performance.oee.value]));
    const ranked = this.reportOptions.map(option => ({ option, score: scores.get(option.id) ?? null }))
      .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));
    const best = ranked[0]?.score ?? 0;
    return ranked.map(({ option, score }, index) => ({
      option,
      score,
      gap: index && score != null ? (best > 0 ? (score - best) / best : 0) : null
    }));
  }
}

@Component({
  selector: 'app-comparison-report-day',
  imports: [
    CommonModule, MatButtonModule, MatButtonToggleModule, MatDialogModule, MatFormFieldModule,
    MatIconModule, MatSelectModule, ComparisonResultsComponent
  ],
  templateUrl: './comparison-report-day.component.html',
  styleUrls: ['./comparison-report.component.scss'],
})
export class ComparisonReportDayComponent {
  readonly data = inject<DayDetail>(MAT_DIALOG_DATA);
  readonly date = `${this.data.day.date}T00:00:00Z`;
  scope: 'all' | 'shift' = 'all';
  shiftId = this.data.day.shifts[0]?.id ?? '';
  results = this.buildResults(this.data.day.allDay);

  selectScope(scope: 'all' | 'shift'): void {
    this.scope = scope;
    this.updateResults();
  }

  selectShift(shiftId: string): void {
    this.shiftId = shiftId;
    this.updateResults();
  }

  private updateResults(): void {
    const day = this.data.day;
    const period = this.scope === 'all' ? day.allDay : day.shifts.find(shift => shift.id === this.shiftId)?.period;
    if (period) this.results = this.buildResults(period);
  }

  private buildResults(period: ReportPeriod) {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: this.data.timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });
    const subtitle = `${format.format(new Date(period.start))} – ${format.format(new Date(period.end))}`;
    const byId = new Map(period.rows.map(row => [row.id, row]));
    return buildComparisonResults(this.data.options.map(option => ({
      title: option.label, subtitle, rawData: byId.get(option.id) ?? null
    })), this.data.entityType);
  }
}
