import { FullScreenLoaderComponent } from '../components/full-screen-loader/full-screen-loader.component';
import { dashboardDefault, isDashboardPhone } from '../services/dashboard-default';
import { CdkDragDrop, DragDropModule } from '@angular/cdk/drag-drop';
import { A11yModule } from '@angular/cdk/a11y';
import { CommonModule } from '@angular/common';
import { AfterViewInit, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { BehaviorSubject, EMPTY, finalize, Observable, of, Subject, switchMap, tap } from 'rxjs';
import { ModalWrapperComponent } from '../components/modal-wrapper-component/modal-wrapper-component.component';
import { DAILY_CHART_COMPONENTS, DailyChartDetailComponent, DailyChartDetailState } from '../components/daily-chart-detail/daily-chart-detail.component';
import { map, pairwise, distinctUntilChanged, takeUntil } from 'rxjs/operators';
import { openLayoutSaveConfirmDialog } from '../components/layout-save-confirm/layout-save-confirm.component';
import {
  SummaryCardVisibilityDialogComponent,
  SummaryCardVisibilityDialogResult,
  SummaryCardVisibilityOption
} from '../components/summary-card-visibility-dialog/summary-card-visibility-dialog.component';
import { ChartTileComponent } from '../components/chart-tile/chart-tile.component';
import { TimelineZoomControlsComponent } from '../components/timeline-zoom-controls/timeline-zoom-controls.component';
import { DailyCountBarChartComponent, DailyCountDisplayOptions, DEFAULT_DAILY_COUNT_DISPLAY_OPTIONS } from '../charts/daily-count-bar-chart/daily-count-bar-chart.component';
import { DailyCountByItemChartComponent } from '../charts/daily-count-by-item-chart/daily-count-by-item-chart.component';
import { DailyMachineOeeBarChartComponent } from '../charts/daily-machine-oee-bar-chart/daily-machine-oee-bar-chart.component';
import { DailyMachineStackedBarChartComponent } from '../charts/daily-machine-stacked-bar-chart/daily-machine-stacked-bar-chart.component';
import { EfficiencyByMachineGroupBarChartComponent } from '../charts/efficiency-by-machine-group-bar-chart/efficiency-by-machine-group-bar-chart.component';
import { MachineTimelineChartComponent } from '../charts/machine-timeline-chart/machine-timeline-chart.component';
import { RankedOperatorBarChartComponent } from '../charts/ranked-operator-bar-chart/ranked-operator-bar-chart.component';
import { DashboardTimeframeService } from '../services/dashboard-timeframe.service';
import { DateTimeService } from '../services/date-time.service';
import { LayoutEditService } from '../services/layout-edit.service';
import { DailyDashboardGridLayout, SettingsService } from '../services/settings.service';
import { DashboardCacheScope, WebsocketConnectionStatus, WebsocketService } from '../services/websocket.service';
import { UserService } from '../user.service';
import { DailyDashboardLayout, LayoutActivation } from '../services/dashboard-layout.models';
import { CreateDashboardLayoutDialogComponent, LoadDashboardLayoutDialogComponent } from '../components/dashboard-layout-dialogs.component';

import { ThemeService } from '../services/theme.service';
interface DailyChartTile {
  id: string;
  title: string;
  icon: string;
}

interface DailyDashboardLayoutSnapshot {
  gridLayout: DailyDashboardGridLayout;
  chartOrder: string[];
  chartVisibility: Record<string, boolean>;
}

@Component({
  selector: 'app-daily-dashboard',
  host: { '[class.phone]': 'phone' },
  standalone: true,
  imports: [
    CommonModule,
    FullScreenLoaderComponent,
    A11yModule,
    DragDropModule,
    MatButtonModule,
    MatIconModule,
    MatSlideToggleModule,
    ChartTileComponent,
    TimelineZoomControlsComponent,
    DailyMachineStackedBarChartComponent,
    MachineTimelineChartComponent,
    DailyMachineOeeBarChartComponent,
    DailyCountByItemChartComponent,
    DailyCountBarChartComponent,
    RankedOperatorBarChartComponent,
    EfficiencyByMachineGroupBarChartComponent
  ],
  templateUrl: './daily-dashboard.component.html',
  styleUrl: './daily-dashboard.component.scss'
})
export class DailyDashboardComponent implements OnInit, OnDestroy, AfterViewInit {
  readonly phone = isDashboardPhone();
  private readonly theme = inject(ThemeService);
  @ViewChild('chartsGrid') chartsGrid!: ElementRef<HTMLElement>;
  @ViewChild(DailyCountByItemChartComponent) itemChart!: DailyCountByItemChartComponent;

  isDarkTheme = false;
  layoutReady = false;
  layoutEditing = false;
  readonly yesterdayChartIds = ['machine-oee', 'item-totals', 'top-operators', 'machine-group-efficiency'];
  yesterdayVisibility: Record<string, boolean> = {};

  setYesterdayVisibility(chartId: string, enabled: boolean): void {
    this.yesterdayVisibility = { ...this.yesterdayVisibility, [chartId]: enabled };
    this.updateChartDetail();
  }
  dailyCountDisplayOptions: DailyCountDisplayOptions = { ...DEFAULT_DAILY_COUNT_DISPLAY_OPTIONS };
  chartWidth = 600;
  chartHeight = 450;
  preloadedData: any = null;
  cacheSubtitle = 'Today';
  cacheUpdatedAt: string | null = null;
  readonly useTileTitles = true;
  // Retain the persisted layout key so promotion does not reset existing preferences.
  readonly layoutContextId = 'experimentalDailyDashboard';
  gridLayout: DailyDashboardGridLayout = '3x2';
  get maxVisibleCharts(): number { return this.gridLayout === '2x2' ? 4 : 6; }
  private readonly defaultChartOrder = [
    'machine-status',
    'machine-timeline',
    'machine-oee',
    'item-totals',
    'machine-group-efficiency',
    'top-operators',
    'daily-counts'
  ];

  chartTiles: DailyChartTile[] = [
    { id: 'machine-status', title: 'Machine Run/Pause/Fault Time', icon: 'bar_chart' },
    { id: 'machine-timeline', title: 'Machine Timeline', icon: 'view_timeline' },
    { id: 'machine-oee', title: 'Machine OEE', icon: 'insights' },
    { id: 'item-totals', title: 'Item Totals by Type', icon: 'stacked_bar_chart' },
    { id: 'machine-group-efficiency', title: 'Efficiency % by Machine Group', icon: 'groups' },
    { id: 'top-operators', title: 'Top Operator Efficiency', icon: 'leaderboard' },
    { id: 'daily-counts', title: 'Daily Plantwide Count Totals', icon: 'calendar_view_day' }
  ];
  chartVisibility: Record<string, boolean> = {};

  private websocketStatus: WebsocketConnectionStatus = 'disconnected';
  private resizeObserver?: ResizeObserver;
  private resizeFrame: number | null = null;
  private destroy$ = new Subject<void>();
  private layoutSnapshot: DailyDashboardLayoutSnapshot | null = null;
  private layoutChosenThisVisit = false;
  private namedLayoutDialog?: MatDialogRef<any>;
  private layoutSaveDialog?: MatDialogRef<any>;
  private chartLayoutDialog?: MatDialogRef<SummaryCardVisibilityDialogComponent>;
  private chartDetailRef?: MatDialogRef<ModalWrapperComponent>;
  private chartDetailState?: BehaviorSubject<DailyChartDetailState>;
  private expandedTile?: DailyChartTile;

  constructor(
    private websocketService: WebsocketService,
    private dateTimeService: DateTimeService,
    private dashboardTimeframeService: DashboardTimeframeService,
    private layoutEditService: LayoutEditService,
    private settingsService: SettingsService,
    private userService: UserService,
    private dialog: MatDialog,
    private ngZone: NgZone
  ) {}

  ngOnInit(): void {
    this.detectTheme();
    // Follow light/dark switches while the page is open (previously read once).
    this.theme.isDark$.pipe(takeUntil(this.destroy$)).subscribe(() => this.detectTheme());
    this.applyDefaultChartVisibility();
    this.subscribeToLayoutEditing();
    this.subscribeToUserPreferences();
    this.userService.user?.pipe(
      map(user => user?.username || null), distinctUntilChanged(), pairwise(), takeUntil(this.destroy$)
    ).subscribe(() => {
      this.namedLayoutDialog?.close();
      this.layoutSaveDialog?.close();
      this.chartLayoutDialog?.close();
      this.layoutChosenThisVisit = false;
      this.resetLayoutToDefault();
      this.layoutSnapshot = null;
      this.layoutEditService.setEditing(false);
    });
    this.websocketService.ensureConnected();

    if (!this.dateTimeService.getConfirmed()) {
      this.dashboardTimeframeService.applyDefault()
        .pipe(takeUntil(this.destroy$))
        .subscribe(() => this.applyWebsocketCache());
    }

    this.websocketService.status$
      .pipe(takeUntil(this.destroy$))
      .subscribe((status) => {
        this.websocketStatus = status;
        if (status === 'connected') {
          this.applyWebsocketCache();
        } else if (status === 'disconnected' || status === 'error') {
          this.preloadedData = null;
          this.updateChartDetail();
        }
      });

    this.websocketService.dashboardCache$
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => this.applyWebsocketCache());
  }

  ngAfterViewInit(): void {
    this.setupChartResizeObserver();
    this.scheduleChartDimensionUpdate();
  }

  ngOnDestroy(): void {
    this.namedLayoutDialog?.close();
    this.layoutSaveDialog?.close();
    this.chartLayoutDialog?.close();
    this.chartDetailRef?.close();
    this.chartDetailState?.complete();
    this.layoutEditService.unregister(this.layoutContextId);
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
    if (this.resizeFrame !== null) {
      cancelAnimationFrame(this.resizeFrame);
    }
    this.destroy$.next();
    this.destroy$.complete();
  }

  onChartDrop(event: CdkDragDrop<DailyChartTile[]>): void {
    if (!this.layoutEditing || event.previousIndex === event.currentIndex) return;
    const visibleTiles = this.visibleChartTiles;
    const movedTile = visibleTiles[event.previousIndex];
    const targetTile = visibleTiles[event.currentIndex];
    if (!movedTile || !targetTile) return;

    const withoutMoved = this.chartTiles.filter((tile) => tile.id !== movedTile.id);
    const targetIndex = withoutMoved.findIndex((tile) => tile.id === targetTile.id);
    const insertIndex = event.currentIndex > event.previousIndex ? targetIndex + 1 : targetIndex;
    withoutMoved.splice(insertIndex, 0, movedTile);
    this.chartTiles = withoutMoved;
    this.layoutEditService.markEditsMade();
    this.scheduleChartDimensionUpdate();
  }

  get canExpandCharts(): boolean {
    return !this.phone && !this.layoutEditing;
  }

  openChartDetail(tile: DailyChartTile, event?: Event): void {
    if (!this.canExpandCharts || this.chartDetailRef || !DAILY_CHART_COMPONENTS[tile.id]) return;
    event?.preventDefault();
    this.expandedTile = tile;
    const state = new BehaviorSubject(this.getChartDetailState(tile));
    this.chartDetailState = state;
    const ref = this.dialog.open(ModalWrapperComponent, {
      width: '90vw',
      height: '85vh',
      maxWidth: '95vw',
      maxHeight: '90vh',
      panelClass: ['performance-chart-dialog', 'daily-chart-detail-dialog'],
      ariaLabel: tile.title,
      data: {
        component: DailyChartDetailComponent,
        componentInputs: { chartId: tile.id, title: tile.title, icon: tile.icon, state$: state },
      },
    });
    this.chartDetailRef = ref;
    ref.afterClosed().pipe(takeUntil(this.destroy$)).subscribe(() => {
      state.complete();
      this.chartDetailRef = undefined;
      this.chartDetailState = undefined;
      this.expandedTile = undefined;
    });
  }

  setDailyCountOption(option: keyof DailyCountDisplayOptions, enabled: boolean): void {
    this.dailyCountDisplayOptions = { ...this.dailyCountDisplayOptions, [option]: enabled };
    this.updateChartDetail();
  }

  private getChartDetailState(tile: DailyChartTile): DailyChartDetailState {
    return {
      data: this.preloadedData?.[DAILY_CHART_COMPONENTS[tile.id].dataKey] ?? null,
      subtitle: this.chartSubtitle(tile),
      subtitleStrong: this.chartSubtitleStrong(tile),
      updatedAt: this.cacheUpdatedAt,
      ...(this.yesterdayChartIds.includes(tile.id) ? { showYesterday: this.yesterdayVisibility[tile.id] !== false } : {}),
      ...(tile.id === 'daily-counts' ? { dailyCountDisplayOptions: this.dailyCountDisplayOptions } : {}),
    };
  }

  private updateChartDetail(): void {
    if (this.expandedTile) this.chartDetailState?.next(this.getChartDetailState(this.expandedTile));
  }

  get visibleChartTiles(): DailyChartTile[] {
    return this.chartTiles.filter((tile) => this.isChartVisible(tile.id)).slice(0, this.maxVisibleCharts);
  }

  chartSubtitle(tile: DailyChartTile): string {
    if (tile.id === 'machine-timeline') {
      return this.preloadedData?.machineTimeline?.meta?.subtitle || this.cacheSubtitle;
    }
    return tile.id === 'daily-counts' ? 'Last 28 Days' : this.cacheSubtitle;
  }

  chartSubtitleStrong(tile: DailyChartTile): boolean {
    return tile.id === 'machine-timeline' &&
      this.preloadedData?.machineTimeline?.meta?.displayDateMode === 'yesterday';
  }

  trackTile(index: number, tile: DailyChartTile): string {
    return tile.id;
  }

  openChartVisibilityDialog(): void {
    if (this.namedLayoutDialog || this.chartLayoutDialog || this.layoutSaveDialog) return;
    const dialogRef = this.dialog.open(SummaryCardVisibilityDialogComponent, {
      width: '800px',
      maxWidth: '94vw',
      autoFocus: false,
      data: {
        title: 'Edit Layout',
        phoneLayout: this.phone,
        description: 'Drag charts to reorder or move between Shown and Hidden, or use the arrows. Show exactly the number required by the layout.',
        showLabel: 'Shown',
        hideLabel: 'Hidden',
        emptyShownText: 'No charts shown',
        emptyHiddenText: 'No charts hidden',
        compactCards: true,
        dragDropEnabled: true,
        exactVisible: this.maxVisibleCharts,
        layout: this.gridLayout,
        layoutOptions: [
          { id: '3x2', label: '3 × 2 — 6 charts', exactVisible: 6 },
          { id: '2x2', label: '2 × 2 — 4 charts', exactVisible: 4 },
        ],
        cards: this.getChartVisibilityOptions(),
        visibility: this.getChartVisibilityForDialog(),
      },
    });

    this.chartLayoutDialog = dialogRef;
    dialogRef.afterClosed()
      .pipe(takeUntil(this.destroy$))
      .subscribe((result: SummaryCardVisibilityDialogResult | undefined) => {
        this.chartLayoutDialog = undefined;
        if (!result) return;
        const gridLayout = result.layout === '2x2' ? '2x2' : '3x2';
        const requiredCount = gridLayout === '2x2' ? 4 : 6;
        if (this.chartTiles.filter(tile => result.visibility[tile.id] !== false).length !== requiredCount) return;
        this.layoutEditService.markEditsMade();
        this.gridLayout = gridLayout;
        this.chartVisibility = this.cleanChartVisibility(result.visibility);
        this.applyChartOrder(result.order);
        this.scheduleChartDimensionUpdate();
      });
  }

  private subscribeToLayoutEditing(): void {
    this.layoutEditService.bindSession({
      id: this.layoutContextId,
      destroyed: this.destroy$,
      isEditing: () => this.layoutEditing,
      setEditing: editing => this.layoutEditing = editing,
      onEnter: () => {
        this.layoutSnapshot = {
            gridLayout: this.gridLayout,
            chartOrder: [...this.getChartOrder()],
            chartVisibility: { ...this.chartVisibility },
          };
      },
      onExit: () => this.layoutSnapshot = null,
      confirm: () => this.confirmAndSaveLayout(),
      discard: () => this.revertLayoutChanges(),
    });
  }

  private subscribeToUserPreferences(): void {
    this.settingsService.timeFormat$.pipe(takeUntil(this.destroy$)).subscribe(() => this.applyWebsocketCache());
    this.settingsService.dashboardPreferences$
      .pipe(
        switchMap(preferences => {
          if (preferences === undefined) {
            this.layoutReady = false;
            this.layoutEditService.unregister(this.layoutContextId);
            return EMPTY;
          }
          // Edits and temporary selections belong to this dashboard instance only.
          if (this.layoutEditing || this.layoutChosenThisVisit) return EMPTY;
          const working = preferences?.dashboardLayouts?.experimentalDailyDashboard;
          return dashboardDefault('daily', preferences, this.settingsService, this.canSaveNamedLayout).pipe(
            map(layout => layout ?? working)
          );
        }),
        takeUntil(this.destroy$)
      )
      .subscribe(dashboardLayout => {
        if (this.layoutEditing || this.layoutChosenThisVisit) return;
        if (!this.layoutReady) {
          this.layoutReady = true;
          this.layoutEditService.register(this.layoutContextId, 'Daily Dashboard');
        }
        if (!dashboardLayout) {
          this.resetLayoutToDefault();
          return;
        }

        const chartOrder = dashboardLayout.chartOrder;
        const chartVisibility = dashboardLayout.chartVisibility;
        this.gridLayout = dashboardLayout.gridLayout === '2x2' ? '2x2' : '3x2';
        if (Array.isArray(chartOrder) && chartOrder.length) {
          this.applyChartOrder(chartOrder);
        } else {
          this.applyChartOrder(this.defaultChartOrder);
        }
        this.chartVisibility = chartVisibility
          ? this.cleanChartVisibility(chartVisibility)
          : this.getDefaultChartVisibility();
        this.scheduleChartDimensionUpdate();
      });
  }

  private resetLayoutToDefault(): void {
    this.gridLayout = '3x2';
    this.applyChartOrder(this.defaultChartOrder);
    this.chartVisibility = this.getDefaultChartVisibility();
    this.scheduleChartDimensionUpdate();
  }

  private confirmAndSaveLayout(): Observable<unknown> | undefined {
    if (this.namedLayoutDialog || this.chartLayoutDialog || this.layoutSaveDialog) return undefined;
    const dialogRef = openLayoutSaveConfirmDialog(this.dialog, () => this.saveLayout(), this.destroy$);
    if (!dialogRef) return undefined;
    this.layoutSaveDialog = dialogRef;
    return dialogRef.afterClosed().pipe(finalize(() => this.layoutSaveDialog = undefined));
  }

  private saveLayout(): Observable<unknown> {
    const chartOrder = this.getChartOrder();

    if (!this.userService.getToken()) {
      this.settingsService.setDailyDashboardChartOrder(chartOrder, this.chartVisibility, this.gridLayout);
      this.layoutEditService.setEditing(false);
      this.layoutSnapshot = null;
      return of(null);
    }

    return this.settingsService.saveDailyDashboardChartOrder(chartOrder, this.chartVisibility, this.gridLayout).pipe(
      tap(() => {
        this.layoutChosenThisVisit = true;
        this.layoutSnapshot = null;
        this.layoutEditService.setEditing(false);
      })
    );
  }

  get canSaveNamedLayout(): boolean {
    return Boolean(this.userService.getToken()) && this.userService.hasPermissionLevel(7);
  }

  openCreateLayout(): void {
    if (!this.layoutEditing || !this.canSaveNamedLayout || this.namedLayoutDialog || this.chartLayoutDialog || this.layoutSaveDialog) return;
    this.openNamedLayoutDialog(this.dialog.open(CreateDashboardLayoutDialogComponent, {
      width: '520px', maxWidth: '94vw', autoFocus: false,
      data: { layout: this.copyDailyLayout(), systemAllowed: this.userService.hasPermissionLevel(7) }
    }));
  }

  openLoadLayout(): void {
    if (!this.layoutEditing || !this.canSaveNamedLayout || this.namedLayoutDialog || this.chartLayoutDialog || this.layoutSaveDialog) return;
    this.openNamedLayoutDialog(this.dialog.open(LoadDashboardLayoutDialogComponent, {
      width: '520px', maxWidth: '94vw', autoFocus: false,
      data: { hasUnsavedChanges: this.hasUnsavedLayoutChanges() }
    }));
  }

  private openNamedLayoutDialog(ref: MatDialogRef<any>): void {
    this.namedLayoutDialog = ref;
    ref.afterClosed().pipe(takeUntil(this.destroy$)).subscribe((result: LayoutActivation<DailyDashboardLayout> | undefined) => {
      this.namedLayoutDialog = undefined;
      if (!result) return;
      const layout = result.layout.layout;
      this.layoutChosenThisVisit = true;
      this.gridLayout = layout.gridLayout === '2x2' ? '2x2' : '3x2';
      this.chartVisibility = { ...(layout.chartVisibility || {}) };
      this.applyChartOrder(layout.chartOrder || this.defaultChartOrder);
      this.layoutSnapshot = null;
      this.layoutEditService.setEditing(false);
    });
  }

  private copyDailyLayout(): DailyDashboardLayout {
    return { gridLayout: this.gridLayout, chartOrder: this.getChartOrder(), chartVisibility: this.getChartVisibilityForDialog() };
  }

  private hasUnsavedLayoutChanges(): boolean {
    if (!this.layoutSnapshot) return false;
    const current = this.copyDailyLayout();
    return current.gridLayout !== this.layoutSnapshot.gridLayout ||
      JSON.stringify(current.chartOrder) !== JSON.stringify(this.layoutSnapshot.chartOrder) ||
      current.chartOrder.some(id => current.chartVisibility[id] !== (this.layoutSnapshot!.chartVisibility[id] !== false));
  }

  private revertLayoutChanges(): void {
    if (!this.layoutSnapshot) {
      this.layoutEditService.setEditing(false);
      return;
    }

    const chartOrder = [...this.layoutSnapshot.chartOrder];
    this.gridLayout = this.layoutSnapshot.gridLayout;
    this.chartVisibility = this.cleanChartVisibility(this.layoutSnapshot.chartVisibility);
    this.applyChartOrder(chartOrder);
    this.layoutSnapshot = null;
    this.layoutEditService.setEditing(false);
  }

  private applyChartOrder(chartOrder: string[]): void {
    chartOrder = [...new Set(chartOrder)];
    const byId = new Map(this.chartTiles.map((tile) => [tile.id, tile]));
    const ordered = chartOrder
      .map((id) => byId.get(id))
      .filter((tile): tile is DailyChartTile => Boolean(tile));
    const additions = this.chartTiles.filter((tile) => !chartOrder.includes(tile.id));
    this.chartTiles = [...ordered, ...additions];
    this.chartVisibility = this.cleanChartVisibility(this.chartVisibility);
    this.scheduleChartDimensionUpdate();
  }

  private getChartOrder(): string[] {
    return this.chartTiles.map((tile) => tile.id);
  }

  private getChartVisibilityOptions(): SummaryCardVisibilityOption[] {
    return this.chartTiles.map((tile) => ({
      id: tile.id,
      label: tile.title,
      icon: tile.icon,
    }));
  }

  private getChartVisibilityForDialog(): Record<string, boolean> {
    return this.chartTiles.reduce((acc, tile) => {
      acc[tile.id] = this.isChartVisible(tile.id);
      return acc;
    }, {} as Record<string, boolean>);
  }

  private cleanChartVisibility(visibility: Record<string, boolean> = {}): Record<string, boolean> {
    const cleaned = this.chartTiles.reduce((acc, tile) => {
      if (typeof visibility[tile.id] === 'boolean') {
        acc[tile.id] = visibility[tile.id];
      } else if (typeof visibility[tile.title] === 'boolean') {
        acc[tile.id] = visibility[tile.title];
      }
      return acc;
    }, {} as Record<string, boolean>);

    let visibleCount = 0;
    for (const tile of this.chartTiles) {
      const visible = cleaned[tile.id] !== false;
      if (visible && visibleCount >= this.maxVisibleCharts) {
        cleaned[tile.id] = false;
        continue;
      }
      if (visible) visibleCount += 1;
    }

    // Repair older/partial preferences so the selected grid always has a full set.
    for (const tile of this.chartTiles) {
      if (visibleCount >= this.maxVisibleCharts) break;
      if (cleaned[tile.id] === false) {
        cleaned[tile.id] = true;
        visibleCount += 1;
      }
    }

    Object.keys(cleaned).forEach((id) => {
      if (!this.chartTiles.some((tile) => tile.id === id)) {
        delete cleaned[id];
      }
    });

    return cleaned;
  }

  private isChartVisible(id: string): boolean {
    return this.chartVisibility[id] !== false;
  }

  private applyDefaultChartVisibility(): void {
    this.chartVisibility = this.getDefaultChartVisibility();
  }

  private getDefaultChartVisibility(): Record<string, boolean> {
    return this.cleanChartVisibility({ 'machine-timeline': false });
  }

  private detectTheme(): void {
    this.isDarkTheme = this.theme.isDark;
  }

  private setupChartResizeObserver(): void {
    if (!this.chartsGrid?.nativeElement || typeof ResizeObserver === 'undefined') {
      return;
    }

    this.ngZone.runOutsideAngular(() => {
      this.resizeObserver = new ResizeObserver(() => this.scheduleChartDimensionUpdate());
      this.resizeObserver.observe(this.chartsGrid.nativeElement);

      this.chartsGrid.nativeElement
        .querySelectorAll('.chart-shell')
        .forEach((tile) => this.resizeObserver?.observe(tile));
    });
  }

  private scheduleChartDimensionUpdate(): void {
    if (this.resizeFrame !== null) {
      cancelAnimationFrame(this.resizeFrame);
    }

    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = null;
      this.ngZone.run(() => this.updateChartDimensionsFromTile());
    });
  }

  private updateChartDimensionsFromTile(): void {
    const tile = this.chartsGrid?.nativeElement.querySelector('.chart-shell');
    if (!tile) return;

    const chartContent = tile.querySelector('.chart-content') as HTMLElement | null;
    const { width, height } = (chartContent || tile).getBoundingClientRect();
    const nextWidth = Math.floor(width);
    const nextHeight = Math.floor(height);

    if (nextWidth <= 0 || nextHeight <= 0) return;
    if (nextWidth === this.chartWidth && nextHeight === this.chartHeight) return;

    this.chartWidth = nextWidth;
    this.chartHeight = nextHeight;

    if (this.itemChart) {
      this.itemChart.setAvailableSize(this.chartWidth, this.chartHeight);
    }
  }

  private applyWebsocketCache(): void {
    if (this.websocketStatus !== 'connected') return;

    const scope = this.getDashboardCacheScope();
    const shiftId = this.dateTimeService.getShiftId();
    const cache = this.websocketService.getDashboardCacheSnapshot();
    const dailyAnalytics = cache.dashboard?.dailyAnalytics;
    const envelope = scope === 'currentShift' && shiftId
      ? dailyAnalytics?.shifts?.find((shift) => shift?.meta?.shiftId === shiftId)
      : dailyAnalytics?.today;

    this.preloadedData = envelope?.data || null;
    this.cacheSubtitle = this.buildCacheSubtitle(envelope, scope);
    this.cacheUpdatedAt = this.formatUpdatedAt(envelope?.updatedAt);
    this.updateChartDetail();
  }

  private getDashboardCacheScope(): DashboardCacheScope {
    return this.dateTimeService.getShiftId() ? 'currentShift' : 'today';
  }

  private buildCacheSubtitle(envelope: any, scope: DashboardCacheScope): string {
    const mode = envelope?.meta?.mode;
    const shiftName = envelope?.meta?.shift?.name;
    if (scope === 'currentShift') {
      return shiftName ? `${shiftName} Shift` : 'Current Shift';
    }
    if (mode === 'today') return 'Today';
    return 'Daily Analytics';
  }

  private formatUpdatedAt(updatedAt: string | Date | null | undefined): string | null {
    if (!updatedAt) return null;
    const date = new Date(updatedAt);
    if (Number.isNaN(date.getTime())) return null;
    return `Updated ${this.settingsService.formatTime(date, {
      hour: 'numeric',
      minute: '2-digit'
    })}`;
  }
}
