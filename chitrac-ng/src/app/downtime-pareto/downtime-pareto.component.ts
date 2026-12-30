import { CommonModule } from '@angular/common';
import { Component, Input, OnChanges, OnDestroy, OnInit, SimpleChanges, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { of, Subject, Subscription } from 'rxjs';
import { catchError, delay, takeUntil, tap } from 'rxjs/operators';
import { PageLoadStateComponent } from '../components/page-load-state/page-load-state.component';
import { DashboardTimeframeService } from '../services/dashboard-timeframe.service';
import { DailyDashboardService } from '../services/daily-dashboard.service';
import { DateTimeService } from '../services/date-time.service';
import { FaultService } from '../services/fault.service';
import { PollingService } from '../services/polling-service.service';
import { DashboardCacheScope, WebsocketService } from '../services/websocket.service';

import { ThemeService } from '../services/theme.service';
export type DowntimeCategory = 'fault' | 'paused' | 'offline';

const DOWNTIME_CATEGORIES: { key: DowntimeCategory; label: string }[] = [
  { key: 'fault', label: 'Faults' },
  { key: 'paused', label: 'Paused' },
  { key: 'offline', label: 'Offline' },
];
// Faults and paused are what Rob defined as downtime for this view; offline is
// available but off by default so idle overnight/weekend time does not swamp it.
const DEFAULT_CATEGORIES: DowntimeCategory[] = ['fault', 'paused'];
const CATEGORY_STORAGE_KEY = 'chitrac.downtimePareto.categories';

interface Contribution {
  key: string;
  machine: string;
  count: number;
  seconds: number;
}

interface Ranked {
  duration: string;
  share: number;
  cumulative: number;
}

interface Cause extends Contribution {
  category: DowntimeCategory;
  fault: string;
  machines: (Contribution & Ranked)[];
}

type ParetoRow = Cause & Ranked;

@Component({
  selector: 'app-downtime-pareto',
  standalone: true,
  imports: [CommonModule, MatButtonModule, MatIconModule, PageLoadStateComponent],
  templateUrl: './downtime-pareto.component.html',
  styleUrl: './downtime-pareto.component.scss',
})
export class DowntimeParetoComponent implements OnInit, OnChanges, OnDestroy {
  private readonly theme = inject(ThemeService);
  @Input() startTime = '';
  @Input() endTime = '';
  @Input() serial: string | number | null = null;
  @Input() machineSerial: string | number | null = null;
  @Input() isModal = false;
  @Input() mode: 'standalone' | 'dashboard' = 'standalone';
  @Input() preloadedData: any | null = null;
  @Input() cacheScope: DashboardCacheScope | null = null;
  @Input() shiftId: string | null = null;

  isLoading = false;
  loadError: string | null = null;
  isDarkTheme = false;
  rows: ParetoRow[] = [];
  totalDuration = 0;
  totalCount = 0;
  readonly categoryOptions = DOWNTIME_CATEGORIES;
  enabledCategories = new Set<DowntimeCategory>(this.loadCategoryPreference());
  categoryTotals: Record<DowntimeCategory, number> = { fault: 0, paused: 0, offline: 0 };
  private sourceRows: Cause[] = [];
  readonly expanded = new Set<string>();
  private request?: Subscription;
  private themeSubscription?: Subscription;
  private destroy$ = new Subject<void>();
  private pollingSubscription: Subscription | null = null;
  private cacheSubscription: Subscription | null = null;
  private readonly pollingIntervalMs = 60000;

  constructor(
    private dailyDashboardService: DailyDashboardService,
    private faultService: FaultService,
    private dateTimeService: DateTimeService,
    private dashboardTimeframeService: DashboardTimeframeService,
    private pollingService: PollingService,
    private websocketService: WebsocketService
  ) {}

  ngOnInit(): void {
    this.detectTheme();
    this.themeSubscription = this.theme.isDark$.subscribe(() => this.detectTheme());

    if (this.isDashboardMode()) {
      this.loadModalData();
      this.subscribeToDashboardCache();
      return;
    }

    this.subscribeToTimeframePicker();
    this.initializeTimeframe();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.isDashboardMode()) return;
    if (
      changes['preloadedData'] ||
      changes['startTime'] ||
      changes['endTime'] ||
      changes['serial'] ||
      changes['machineSerial'] ||
      changes['cacheScope'] ||
      changes['shiftId']
    ) {
      this.loadModalData();
      this.subscribeToDashboardCache();
    }
  }

  ngOnDestroy(): void {
    this.themeSubscription?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
    this.stopPolling();
    this.stopCacheSubscription();
  }

  fetchData(): void {
    this.request?.unsubscribe();
    if (!this.startTime || !this.endTime) {
      this.isLoading = false;
      this.loadError = 'Could not determine the downtime timeframe.';
      return;
    }
    this.loadError = null;
    this.isLoading = true;
    this.request = this.loadParetoData().pipe(takeUntil(this.destroy$)).subscribe({
      next: (response) => {
        this.processRows(response?.summaries || []);
        this.isLoading = false;
      },
      error: () => {
        this.clearRows();
        this.loadError = 'Could not load downtime data.';
        this.isLoading = false;
      },
    });
  }

  refreshData(): void {
    if (this.isDashboardMode()) {
      this.loadModalData();
      return;
    }

    if (this.dateTimeService.getLiveMode()) this.updateLiveEndTime();
    this.fetchData();
  }

  get showPageHeader(): boolean {
    return !this.isDashboardMode();
  }

  private loadModalData(): void {
    this.request?.unsubscribe();
    this.isLoading = false;
    const summaries = this.extractSummaries(this.preloadedData);
    if (summaries) {
      this.processRows(summaries);
      return;
    }

    if (this.cacheScope) {
      this.clearRows();
      return;
    }

    const machineSerial = this.getMachineSerial();
    if (!this.startTime || !this.endTime || machineSerial === null) {
      this.clearRows();
      return;
    }

    this.fetchData();
  }

  private subscribeToDashboardCache(): void {
    if (!this.isDashboardMode()) return;

    this.stopCacheSubscription();
    const machineSerial = this.getMachineSerial();
    if (machineSerial === null || !this.cacheScope) return;

    this.websocketService.connect();
    this.cacheSubscription = this.websocketService.machineDashboardData$(this.cacheScope, this.shiftId)
      .pipe(takeUntil(this.destroy$))
      .subscribe((machineRows) => {
        const machineRow = (machineRows || []).find(
          (row) => Number(row?.machine?.serial) === machineSerial
        );
        const summaries = this.extractSummaries(machineRow);
        if (!summaries) return;

        this.processRows(summaries);
        this.isLoading = false;
      });
  }

  private stopCacheSubscription(): void {
    this.cacheSubscription?.unsubscribe();
    this.cacheSubscription = null;
  }

  private extractSummaries(source: any): any[] | null {
    if (Array.isArray(source)) return source;
    if (Array.isArray(source?.downtimePareto?.summaries)) return source.downtimePareto.summaries;
    // Older payloads (pre paused/offline) only carried fault summaries.
    if (Array.isArray(source?.downtimePareto?.faultSummaries)) return source.downtimePareto.faultSummaries;
    if (Array.isArray(source?.faultData?.faultSummaries)) return source.faultData.faultSummaries;
    if (Array.isArray(source?.faultSummaries)) return source.faultSummaries;
    if (Array.isArray(source?.summaries)) return source.summaries;
    return null;
  }

  private processRows(summaries: any[]): void {
    const causes = new Map<string, { row: Omit<Cause, 'machines'>; machines: Map<string, Contribution> }>();
    const embedded = this.isDashboardMode();
    // Older responses carry individual fault events instead of per-machine totals.
    const contributions = summaries.flatMap(summary => {
      if (!Array.isArray(summary.faults) || !summary.faults.length) return [summary];
      return summary.faults.map((event: any) => ({
        category: summary.category, code: summary.code, name: summary.name,
        machineName: event.machineName ?? summary.machineName,
        machineSerial: event.machineSerial ?? summary.machineSerial,
        count: 1, totalDurationSeconds: event.durationSeconds
      }));
    });
    for (const summary of contributions) {
      const seconds = Number(summary.totalDurationSeconds || 0);
      const count = Number(summary.count || 0);
      if (!(seconds > 0 || count > 0)) continue;
      const category = this.categoryOf(summary);
      const name = String(summary.name || (category === 'fault' ? 'Fault' : this.categoryLabel(category))).trim();
      const code = String(summary.code ?? '').trim();
      const fault = category === 'fault' && code ? name + ' (' + code + ')' : name;
      // Match the fault report's code/name identity. Pause and offline labels vary by machine.
      const key = category === 'fault'
        ? JSON.stringify([category, code, name.toLowerCase().replace(/\s+/g, ' ')])
        : category;
      const serial = summary.machineSerial ?? this.serial ?? this.machineSerial;
      const machine = (summary.machineName || (serial == null ? 'Unknown machine' : 'Machine'))
        + (serial == null ? '' : ' · Serial ' + serial);
      const machineKey = serial == null ? 'name:' + machine : String(serial);
      let group = causes.get(key);
      if (!group) {
        group = {
          row: {
            key, category, fault: embedded || category === 'fault' ? fault : this.categoryLabel(category),
            machine: embedded ? machine : '', seconds: 0, count: 0
          },
          machines: new Map()
        };
        causes.set(key, group);
      }
      const { row, machines } = group;
      row.seconds += seconds;
      row.count += count;
      if (embedded) continue;
      const detail = machines.get(machineKey) ?? { key: machineKey, machine, seconds: 0, count: 0 };
      detail.seconds += seconds;
      detail.count += count;
      machines.set(machineKey, detail);
    }

    this.sourceRows = Array.from(causes.values(), ({ row, machines }) => ({
      ...row, machines: this.rank([...machines.values()], row.seconds)
    }));

    this.categoryTotals = { fault: 0, paused: 0, offline: 0 };
    for (const row of this.sourceRows) this.categoryTotals[row.category] += row.seconds;
    this.applyCategoryFilter();
  }

  isCategoryEnabled(category: DowntimeCategory): boolean {
    return this.enabledCategories.has(category);
  }

  toggleCategory(category: DowntimeCategory): void {
    const next = new Set(this.enabledCategories);
    if (next.has(category)) next.delete(category);
    else next.add(category);
    this.enabledCategories = next;
    this.saveCategoryPreference();
    this.applyCategoryFilter();
  }

  categoryLabel(category: DowntimeCategory): string {
    return DOWNTIME_CATEGORIES.find((option) => option.key === category)?.label ?? category;
  }

  private categoryOf(summary: any): DowntimeCategory {
    if (summary?.category === 'paused' || summary?.category === 'offline' || summary?.category === 'fault') {
      return summary.category;
    }
    const code = summary?.code;
    if (code === 0 || code === '0') return 'paused';
    if (code === -1 || code === '-1') return 'offline';
    return 'fault';
  }

  private applyCategoryFilter(): void {
    const visible = this.sourceRows.filter(row => this.enabledCategories.has(row.category));
    this.totalDuration = visible.reduce((sum, row) => sum + row.seconds, 0);
    this.totalCount = visible.reduce((sum, row) => sum + row.count, 0);
    this.rows = this.rank(visible, this.totalDuration);
    for (const key of this.expanded) {
      if (!this.rows.some(row => row.key === key)) this.expanded.delete(key);
    }
  }

  private rank<T extends Contribution>(rows: T[], total: number): (T & Ranked)[] {
    rows.sort((a, b) => b.seconds - a.seconds || b.count - a.count || a.key.localeCompare(b.key, undefined, { numeric: true }));
    let running = 0;
    return rows.map(row => {
      running += row.seconds;
      return {
        ...row,
        duration: this.formatDuration(row.seconds),
        share: total ? Math.round(row.seconds / total * 100) : 0,
        cumulative: total ? Math.round(running / total * 100) : 0
      };
    });
  }

  toggleCause(key: string): void {
    if (!this.expanded.delete(key)) this.expanded.add(key);
  }

  private detectTheme(): void {
    this.isDarkTheme = this.theme.isDark;
  }

  private subscribeToTimeframePicker(): void {
    this.dateTimeService.confirmTrigger$
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => {
        this.stopPolling();
        this.syncTimeframeFromService();
        if (this.dateTimeService.getLiveMode()) {
          this.updateLiveEndTime();
          this.setupPolling();
        }
        this.fetchData();
      });
  }

  initializeTimeframe(): void {
    this.isLoading = true;
    this.loadError = null;
    if (this.dateTimeService.getConfirmed()) {
      this.syncTimeframeFromService();
      if (this.dateTimeService.getLiveMode()) {
        this.updateLiveEndTime();
        this.setupPolling();
      }
      this.fetchData();
      return;
    }

    this.dashboardTimeframeService.applyDefault()
      .pipe(takeUntil(this.destroy$))
      .subscribe((selection) => {
        this.syncTimeframeFromService();
        this.dateTimeService.setLiveMode(selection.mode === 'current');
        if (selection.mode === 'current') {
          this.updateLiveEndTime();
          this.setupPolling();
        }
        this.fetchData();
      });
  }

  private syncTimeframeFromService(): void {
    this.expanded.clear();
    this.startTime = this.dateTimeService.getStartTime();
    this.endTime = this.dateTimeService.getEndTime();
  }

  private setupPolling(): void {
    this.stopPolling();
    this.pollingSubscription = this.pollingService.poll(
      () => {
        this.updateLiveEndTime();
        return this.loadParetoData().pipe(
          tap((response) => {
            this.processRows(response?.summaries || []);
            this.loadError = null;
          }),
          catchError((error) => {
            console.error('[DowntimePareto] Poll failed', error);
            return of(null);
          }),
          delay(0)
        );
      },
      this.pollingIntervalMs,
      this.destroy$,
      false,
      false
    ).subscribe();
  }

  private stopPolling(): void {
    this.pollingSubscription?.unsubscribe();
    this.pollingSubscription = null;
  }

  private isDashboardMode(): boolean {
    return this.isModal || this.mode === 'dashboard';
  }

  private getMachineSerial(): number | null {
    const value = this.machineSerial ?? this.serial;
    if (value == null || value === '') return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }

  private updateLiveEndTime(): void {
    this.endTime = new Date().toISOString();
    this.dateTimeService.setEndTime(this.endTime);
  }

  private loadParetoData() {
    return this.dailyDashboardService.getDowntimeSummary(
      new Date(this.startTime).toISOString(),
      new Date(this.endTime).toISOString(),
      this.isDashboardMode() ? this.getMachineSerial() : null,
      { productionOnly: true, shiftId: this.isDashboardMode() ? this.shiftId : this.dateTimeService.getShiftId() || null }
    );
  }

  private loadCategoryPreference(): DowntimeCategory[] {
    try {
      const stored = JSON.parse(localStorage.getItem(CATEGORY_STORAGE_KEY) || 'null');
      if (Array.isArray(stored)) {
        return stored.filter((key: string) => DOWNTIME_CATEGORIES.some((option) => option.key === key));
      }
    } catch {
      // Storage unavailable or malformed: fall back to the defaults.
    }
    return [...DEFAULT_CATEGORIES];
  }

  private saveCategoryPreference(): void {
    try {
      localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify([...this.enabledCategories]));
    } catch {
      // Not persisting is acceptable; the toggle still applies to this view.
    }
  }

  private clearRows(): void {
    this.expanded.clear();
    this.sourceRows = [];
    this.categoryTotals = { fault: 0, paused: 0, offline: 0 };
    this.rows = [];
    this.totalDuration = 0;
    this.totalCount = 0;
  }

  formatDuration(seconds: number): string {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours) return `${hours}h ${minutes}m`;
    if (minutes) return `${minutes}m ${secs}s`;
    return `${secs}s`;
  }
}
