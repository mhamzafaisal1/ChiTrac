import { Injectable } from '@angular/core';
import type { NamedProductionLayout, ProductionLayoutActivation, ProductionLayoutLibrary, ProductionLayoutReference, ProductionLayoutScope } from './production-layout.models';
import type { Dashboard, LayoutByDashboard, LayoutActivation, LayoutLibrary, LayoutReference, LayoutScope, NamedLayout, DailyDashboardLayout, TableDashboardLayout } from './dashboard-layout.models';
import { SpfLayout } from '../efficiency-screens/experimental-spf/spf-stations';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { BehaviorSubject, combineLatest, Observable, of, Subject, switchMap } from 'rxjs';
import { tap, map, distinctUntilChanged, finalize, shareReplay, takeUntil } from 'rxjs/operators';
import { TimeFormat, formatDisplayTime } from '../utils/time-format';
import { ReportLayoutId } from '../reports/report-columns';

export interface AppSettings {
  mobileDashboardLayouts?: Partial<LayoutByDashboard>;
  dailyDashboardLayouts?: Record<string, Omit<NamedLayout<DailyDashboardLayout>, 'scope'>>;
  machineDashboardLayouts?: Record<string, Omit<NamedLayout<TableDashboardLayout>, 'scope'>>;
  operatorDashboardLayouts?: Record<string, Omit<NamedLayout<TableDashboardLayout>, 'scope'>>;
  productionScreenLayouts?: Record<string, Omit<NamedProductionLayout, 'scope'>>;
  enableApiTokenCheck: boolean;
  showErrorModals: boolean;
  defaultTheme: 'light' | 'dark';
  systemName: string;
  httpsEnabled: boolean;
  dashboardTimeframe?: 'current' | 'shift' | null;
  machinePphDisplayMode?: MachinePphDisplayMode;
  percentBreakpoints?: PercentBreakpoints;
  oePercentBreakpoints?: PercentBreakpoints;
  dashboardLayouts?: DashboardLayoutPreferences;
}

export interface PercentBreakpoints {
  poor: number;
  okay: number;
  good: number;
}

export interface ThemeResponse {
  theme: 'light' | 'dark';
  source: 'user' | 'default';
}

export interface DashboardLayoutPreferences {
  experimentalSpf?: SpfLayout;
  summaryDashboard?: {
    summaryCardOrder?: string[];
    summaryCardVisibility?: Record<string, boolean>;
  };
  machineDashboard?: {
    summaryCardOrder?: string[];
    summaryCardVisibility?: Record<string, boolean>;
    tableColumnVisibility?: Record<string, boolean>;
    tableColumnOrder?: string[];
  };
  operatorDashboard?: {
    summaryCardOrder?: string[];
    summaryCardVisibility?: Record<string, boolean>;
    tableColumnVisibility?: Record<string, boolean>;
    tableColumnOrder?: string[];
  };
  experimentalDailyDashboard?: {
    gridLayout?: DailyDashboardGridLayout;
    chartOrder?: string[];
    chartVisibility?: Record<string, boolean>;
  };
}

export type DailyDashboardGridLayout = '3x2' | '2x2';

export type MachinePphDisplayMode = 'perMachine' | 'perStation';

export interface UserPreferences {
  defaultMobileDashboardLayouts?: Partial<Record<Dashboard, LayoutReference | null>>;
  systemMobileLayouts?: Partial<LayoutByDashboard>;
  dailyDashboardLayouts?: Record<string, Omit<NamedLayout<DailyDashboardLayout>, 'scope'>>;
  machineDashboardLayouts?: Record<string, Omit<NamedLayout<TableDashboardLayout>, 'scope'>>;
  operatorDashboardLayouts?: Record<string, Omit<NamedLayout<TableDashboardLayout>, 'scope'>>;
  defaultDailyDashboardLayout?: LayoutReference | null;
  defaultMachineDashboardLayout?: LayoutReference | null;
  defaultOperatorDashboardLayout?: LayoutReference | null;
  productionScreenLayouts?: Record<string, Omit<NamedProductionLayout, 'scope'>>;
  defaultProductionScreenLayout?: ProductionLayoutReference | null;
  reportLayouts?: Partial<Record<ReportLayoutId, { columnOrder: string[] }>>;
  timeFormat?: TimeFormat;
  userId?: string;
  theme?: 'light' | 'dark';
  defaultTheme?: 'light' | 'dark';
  dashboardLayouts?: DashboardLayoutPreferences;
  timestamps?: {
    create: string | Date;
    active: string | Date;
    update: string | Date;
  };
}

export interface PromoteDashboardLayoutsResponse {
  preferences: AppSettings;
  promotedMobileLayouts?: Dashboard[];
  promotedLayouts: Array<keyof DashboardLayoutPreferences>;
}

@Injectable({
  providedIn: 'root'
})
export class SettingsService {
  private readonly layoutRequestsCancelled = new Subject<void>();
  private readonly productionLayoutChanges = new Subject<void>();
  readonly productionLayoutsChanged$ = this.productionLayoutChanges.asObservable();
  private settingsRequest$: Observable<AppSettings> | null = null;
  private settingsSubject = new BehaviorSubject<AppSettings | null>(null);
  public settings$ = this.settingsSubject.asObservable();

  private currentThemeSubject = new BehaviorSubject<'light' | 'dark'>('light');
  public currentTheme$ = this.currentThemeSubject.asObservable();
  private userPreferencesSubject = new BehaviorSubject<UserPreferences | null>(null);
  public userPreferences$ = this.userPreferencesSubject.asObservable();
  // undefined means startup is pending. null is a resolved session with no preferences.
  private readonly systemReady = new BehaviorSubject(false);
  private readonly sessionReady = new BehaviorSubject(false);
  readonly dashboardPreferences$ = combineLatest([this.systemReady, this.sessionReady]).pipe(
    map(([system, session]) => system && session),
    distinctUntilChanged(),
    switchMap(ready => ready ? this.userPreferences$ : of(undefined))
  );

  public timeFormat$ = this.userPreferences$.pipe(
    map(preferences => preferences?.timeFormat === '24h' ? '24h' as const : '12h' as const),
    distinctUntilChanged()
  );
  private rawUserPreferences: UserPreferences | null = null;
  private readonly preferenceRequestOptions = {
    headers: new HttpHeaders({ 'X-Skip-Error-Modal': 'true' })
  };

  constructor(private http: HttpClient) {}

  getTimeFormat(): TimeFormat {
    return this.userPreferencesSubject.value?.timeFormat === '24h' ? '24h' : '12h';
  }

  formatTime(value: string | Date | number | null | undefined, options: Intl.DateTimeFormatOptions = {}): string {
    return formatDisplayTime(value, this.getTimeFormat(), options);
  }

  saveTimeFormat(timeFormat: TimeFormat): Observable<UserPreferences> {
    return this.http.put<UserPreferences>('/api/preferences/user', { timeFormat }, this.preferenceRequestOptions).pipe(
      tap(preferences => this.acceptUserPreferences(preferences))
    );
  }

  /**
   * Load application settings from the server
   */
  loadSettings(): Observable<AppSettings> {
    if (this.settingsRequest$) return this.settingsRequest$;
    this.settingsRequest$ = this.http.get<AppSettings>('/api/utilities/settings').pipe(
      tap(settings => {
        this.settingsSubject.next(settings);
        try { localStorage.setItem('chitrac-system-name', settings.systemName); } catch {}
        this.publishEffectiveUserPreferences();
      }),
      tap({
        next: () => this.systemReady.next(true),
        error: () => this.systemReady.next(true)
      }),
      finalize(() => this.settingsRequest$ = null),
      shareReplay({ bufferSize: 1, refCount: false })
    );
    return this.settingsRequest$;
  }

  getSystemPreferences(): Observable<AppSettings> {
    return this.http.get<AppSettings>('/api/preferences/system');
  }

  loadUserPreferences(newSession = false): Observable<UserPreferences> {
    if (newSession) {
      this.sessionReady.next(false);
      this.rawUserPreferences = null;
    }
    return this.http.get<UserPreferences>('/api/preferences/user', this.preferenceRequestOptions).pipe(
      tap(preferences => {
        this.rawUserPreferences = preferences;
        this.publishEffectiveUserPreferences();
        if (preferences.theme) {
          this.currentThemeSubject.next(preferences.theme);
        }
        this.sessionReady.next(true);
      }),
      tap({ error: () => {
        if (newSession) {
          this.publishEffectiveUserPreferences();
          this.sessionReady.next(true);
        }
      } })
    );
  }

  clearUserPreferences(): void {
    this.layoutRequestsCancelled.next();
    localStorage.removeItem('chitrac-machine-dashboard-summary-card-order');
    localStorage.removeItem('chitrac-machine-dashboard-summary-card-visibility');
    localStorage.removeItem('chitrac-operator-dashboard-summary-card-order');
    localStorage.removeItem('chitrac-operator-dashboard-summary-card-visibility');
    localStorage.removeItem('chitrac-summary-dashboard-summary-card-order');
    localStorage.removeItem('chitrac-summary-dashboard-summary-card-visibility');
    this.rawUserPreferences = null;
    this.publishEffectiveUserPreferences();
    this.sessionReady.next(true);
  }

  saveDashboardTimeframe(dashboardTimeframe: 'current' | 'shift'): Observable<AppSettings> {
    return this.http.put<AppSettings>('/api/preferences/system', { dashboardTimeframe }).pipe(
      tap(() => {
        const current = this.settingsSubject.value;
        if (current) {
          this.settingsSubject.next({ ...current, dashboardTimeframe });
        }
      })
    );
  }

  savePercentBreakpoints(percentBreakpoints: PercentBreakpoints): Observable<AppSettings> {
    return this.http.put<AppSettings>('/api/preferences/system', { percentBreakpoints }).pipe(
      tap(() => {
        const current = this.settingsSubject.value;
        if (current) {
          this.settingsSubject.next({ ...current, percentBreakpoints });
        }
      })
    );
  }

  saveOePercentBreakpoints(oePercentBreakpoints: PercentBreakpoints): Observable<AppSettings> {
    return this.http.put<AppSettings>('/api/preferences/system', { oePercentBreakpoints }).pipe(
      tap(() => {
        const current = this.settingsSubject.value;
        if (current) {
          this.settingsSubject.next({ ...current, oePercentBreakpoints });
        }
      })
    );
  }

  promoteCurrentUserDashboardLayouts(): Observable<PromoteDashboardLayoutsResponse> {
    return this.http.post<PromoteDashboardLayoutsResponse>(
      '/api/preferences/system/dashboard-layouts/from-current-user',
      {},
      this.preferenceRequestOptions
    ).pipe(
      tap(response => {
        const current = this.settingsSubject.value;
        if (current) {
          this.settingsSubject.next({
            ...current,
            mobileDashboardLayouts: response.preferences.mobileDashboardLayouts,
            dashboardLayouts: response.preferences.dashboardLayouts
          });
          this.publishEffectiveUserPreferences();
        }
      })
    );
  }

  /**
   * Get current settings (sync)
   */
  getSettings(): AppSettings | null {
    return this.settingsSubject.value;
  }

  /**
   * Get user's theme preference from server
   */
  getUserTheme(): Observable<ThemeResponse> {
    return this.http.get<ThemeResponse>('/api/preferences/user/theme', this.preferenceRequestOptions).pipe(
      tap(response => {
        this.currentThemeSubject.next(response.theme);
      })
    );
  }

  /**
   * Save user's theme preference to server
   */
  saveUserTheme(theme: 'light' | 'dark'): Observable<any> {
    return this.http.put('/api/preferences/user/theme', { theme }, this.preferenceRequestOptions).pipe(
      tap(() => {
        this.currentThemeSubject.next(theme);
        const current = this.userPreferencesSubject.value || {};
        this.userPreferencesSubject.next({ ...current, theme, defaultTheme: theme });
      })
    );
  }

  saveMachineDashboardCardOrder(summaryCardOrder: string[]): Observable<UserPreferences> {
    const payload = {
      dashboardLayouts: {
        machineDashboard: {
          summaryCardOrder
        }
      }
    };

    return this.http.put<UserPreferences>('/api/preferences/user', payload, this.preferenceRequestOptions).pipe(
      tap(preferences => {
        this.acceptUserPreferences(preferences);
      })
    );
  }

  saveMachineDashboardLayout(
    summaryCardOrder: string[],
    tableColumnVisibility: Record<string, boolean>,
    summaryCardVisibility: Record<string, boolean> = {},
    tableColumnOrder: string[] = []
  ): Observable<UserPreferences> {
    const machineDashboard: DashboardLayoutPreferences['machineDashboard'] = {
      summaryCardOrder,
      summaryCardVisibility,
      tableColumnVisibility,
      tableColumnOrder
    };
    const payload = {
      dashboardLayouts: {
        machineDashboard
      }
    };

    return this.http.put<UserPreferences>('/api/preferences/user', payload, this.preferenceRequestOptions).pipe(
      tap(preferences => {
        this.acceptUserPreferences(preferences);
      })
    );
  }

  saveMachinePphDisplayMode(machinePphDisplayMode: MachinePphDisplayMode): Observable<AppSettings> {
    return this.http.put<AppSettings>('/api/preferences/system', { machinePphDisplayMode }).pipe(
      tap(() => {
        const current = this.settingsSubject.value;
        if (current) {
          this.settingsSubject.next({ ...current, machinePphDisplayMode });
        }
      })
    );
  }

  saveOperatorDashboardLayout(
    summaryCardOrder: string[],
    tableColumnVisibility: Record<string, boolean>,
    summaryCardVisibility: Record<string, boolean> = {},
    tableColumnOrder: string[] = []
  ): Observable<UserPreferences> {
    const payload = {
      dashboardLayouts: {
        operatorDashboard: {
          summaryCardOrder,
          summaryCardVisibility,
          tableColumnVisibility,
          tableColumnOrder
        }
      }
    };

    return this.http.put<UserPreferences>('/api/preferences/user', payload, this.preferenceRequestOptions).pipe(
      tap(preferences => {
        this.acceptUserPreferences(preferences);
      })
    );
  }

  saveSummaryDashboardLayout(
    summaryCardOrder: string[],
    summaryCardVisibility: Record<string, boolean> = {}
  ): Observable<UserPreferences> {
    const payload = {
      dashboardLayouts: {
        summaryDashboard: {
          summaryCardOrder,
          summaryCardVisibility
        }
      }
    };

    return this.http.put<UserPreferences>('/api/preferences/user', payload, this.preferenceRequestOptions).pipe(
      tap(preferences => this.acceptUserPreferences(preferences))
    );
  }

  saveDailyDashboardChartOrder(
    chartOrder: string[],
    chartVisibility: Record<string, boolean> = {},
    gridLayout: DailyDashboardGridLayout = '3x2'
  ): Observable<UserPreferences> {
    const payload = {
      dashboardLayouts: {
        experimentalDailyDashboard: {
          chartOrder,
          chartVisibility,
          gridLayout
        }
      }
    };

    return this.http.put<UserPreferences>('/api/preferences/user', payload, this.preferenceRequestOptions).pipe(
      tap(preferences => {
        this.acceptUserPreferences(preferences);
      })
    );
  }

  getProductionLayouts(): Observable<ProductionLayoutLibrary> {
    return this.http.get<ProductionLayoutLibrary>('/api/preferences/production-layouts', this.preferenceRequestOptions);
  }

  getLayouts<D extends Dashboard>(dashboard: D): Observable<LayoutLibrary<LayoutByDashboard[D]>> {
    return this.http.get<LayoutLibrary<LayoutByDashboard[D]>>('/api/preferences/' + dashboard + '-layouts', this.preferenceRequestOptions)
      .pipe(takeUntil(this.layoutRequestsCancelled));
  }

  createLayout<D extends Dashboard>(dashboard: D, scope: LayoutScope, name: string, layout: LayoutByDashboard[D], setAsDefault = false, mobileDefault?: 'set') {
    return this.postLayout(dashboard, scope, { name, layout, setAsDefault, ...(mobileDefault && { mobileDefault }) });
  }

  loadLayout<D extends Dashboard>(dashboard: D, reference: LayoutReference, setAsDefault = false, clearDefault = false, mobileDefault?: 'set' | 'clear') {
    return this.postLayout(dashboard, 'load', { ...reference, setAsDefault, ...(mobileDefault && { mobileDefault }), ...(clearDefault ? { clearDefault } : {}) });
  }

  private postLayout<D extends Dashboard>(dashboard: D, action: LayoutScope | 'load', body: object) {
    return this.http.post<LayoutActivation<LayoutByDashboard[D]>>(
      '/api/preferences/' + dashboard + '-layouts/' + action, body, this.preferenceRequestOptions
    ).pipe(takeUntil(this.layoutRequestsCancelled), tap(result => this.acceptUserPreferences(result.preferences)));
  }

  createProductionLayout(scope: ProductionLayoutScope, name: string, stationIds: string[]): Observable<ProductionLayoutActivation> {
    return this.http.post<ProductionLayoutActivation>('/api/preferences/production-layouts/' + scope, {name,stationIds}, this.preferenceRequestOptions)
      .pipe(tap({
        next: result => {
          this.acceptUserPreferences(result.preferences);
          this.productionLayoutChanges.next();
        },
        error: error => {
          if (error?.error?.createdLayoutRef) this.productionLayoutChanges.next();
        },
      }));
  }

  loadProductionLayout(reference: ProductionLayoutReference): Observable<ProductionLayoutActivation> {
    return this.http.post<ProductionLayoutActivation>('/api/preferences/production-layouts/load', reference, this.preferenceRequestOptions)
      .pipe(tap(result => this.acceptUserPreferences(result.preferences)));
  }

  saveExperimentalSpfLayout(layout: SpfLayout): Observable<UserPreferences> {
    return this.http.put<UserPreferences>('/api/preferences/user', {
      dashboardLayouts: { experimentalSpf: layout }
    }, this.preferenceRequestOptions).pipe(tap(preferences => this.acceptUserPreferences(preferences)));
  }

  saveReportColumnOrder(id: ReportLayoutId, columnOrder: string[]): Observable<UserPreferences> {
    return this.http.put<UserPreferences>('/api/preferences/user', {
      reportLayouts: { [id]: { columnOrder } }
    }, this.preferenceRequestOptions).pipe(tap(preferences => this.acceptUserPreferences(preferences)));
  }

  private acceptUserPreferences(preferences: UserPreferences): void {
    this.rawUserPreferences = preferences;
    this.publishEffectiveUserPreferences();
  }

  private publishEffectiveUserPreferences(): void {
    const systemLayouts = this.settingsSubject.value?.dashboardLayouts;
    const userLayouts = this.rawUserPreferences?.dashboardLayouts;
    const dashboardLayouts = this.mergeDashboardLayouts(systemLayouts, userLayouts);

    const mobile = this.settingsSubject.value?.mobileDashboardLayouts;
    const hasMobile = mobile && Object.keys(mobile).length > 0;
    if (!this.rawUserPreferences && !dashboardLayouts && !hasMobile) {
      this.userPreferencesSubject.next(null);
      return;
    }

    this.userPreferencesSubject.next({
      ...(this.rawUserPreferences || {}),
      ...(hasMobile ? { systemMobileLayouts: mobile } : {}),
      ...(dashboardLayouts ? { dashboardLayouts } : {})
    });
  }

  private mergeDashboardLayouts(
    systemLayouts?: DashboardLayoutPreferences,
    userLayouts?: DashboardLayoutPreferences
  ): DashboardLayoutPreferences | undefined {
    const dashboardLayouts: DashboardLayoutPreferences = {};
    const dashboardNames: Array<keyof DashboardLayoutPreferences> = [
      'summaryDashboard',
      'machineDashboard',
      'operatorDashboard',
      'experimentalDailyDashboard',
      'experimentalSpf'
    ];

    for (const dashboardName of dashboardNames) {
      const systemLayout = systemLayouts?.[dashboardName];
      const userLayout = userLayouts?.[dashboardName];
      if (!systemLayout && !userLayout) continue;
      Object.assign(dashboardLayouts, { [dashboardName]: {
        ...(systemLayout || {}),
        ...(userLayout || {})
      } });
    }

    return Object.keys(dashboardLayouts).length ? dashboardLayouts : undefined;
  }

  setDailyDashboardChartOrder(
    chartOrder: string[],
    chartVisibility: Record<string, boolean> = {},
    gridLayout: DailyDashboardGridLayout = '3x2'
  ): void {
    const current = this.userPreferencesSubject.value || {};
    this.userPreferencesSubject.next({
      ...current,
      dashboardLayouts: {
        ...current.dashboardLayouts,
        experimentalDailyDashboard: {
          ...current.dashboardLayouts?.experimentalDailyDashboard,
          chartOrder,
          chartVisibility,
          gridLayout
        }
      }
    });
  }

  setMachineDashboardCardOrder(summaryCardOrder: string[]): void {
    const current = this.userPreferencesSubject.value || {};
    this.userPreferencesSubject.next({
      ...current,
      dashboardLayouts: {
        ...current.dashboardLayouts,
        machineDashboard: {
          ...current.dashboardLayouts?.machineDashboard,
          summaryCardOrder
        }
      }
    });
  }

  setMachineDashboardLayout(
    summaryCardOrder: string[],
    tableColumnVisibility: Record<string, boolean>,
    summaryCardVisibility: Record<string, boolean> = {},
    tableColumnOrder: string[] = []
  ): void {
    const current = this.userPreferencesSubject.value || {};
    const machineDashboard = {
      ...current.dashboardLayouts?.machineDashboard,
      summaryCardOrder,
      summaryCardVisibility,
      tableColumnVisibility,
      tableColumnOrder
    };
    this.userPreferencesSubject.next({
      ...current,
      dashboardLayouts: {
        ...current.dashboardLayouts,
        machineDashboard
      }
    });
  }

  setOperatorDashboardLayout(
    summaryCardOrder: string[],
    tableColumnVisibility: Record<string, boolean>,
    summaryCardVisibility: Record<string, boolean> = {},
    tableColumnOrder: string[] = []
  ): void {
    const current = this.userPreferencesSubject.value || {};
    this.userPreferencesSubject.next({
      ...current,
      dashboardLayouts: {
        ...current.dashboardLayouts,
        operatorDashboard: {
          ...current.dashboardLayouts?.operatorDashboard,
          summaryCardOrder,
          summaryCardVisibility,
          tableColumnVisibility,
          tableColumnOrder
        }
      }
    });
  }

  setSummaryDashboardLayout(
    summaryCardOrder: string[],
    summaryCardVisibility: Record<string, boolean> = {}
  ): void {
    const current = this.userPreferencesSubject.value || {};
    this.userPreferencesSubject.next({
      ...current,
      dashboardLayouts: {
        ...current.dashboardLayouts,
        summaryDashboard: {
          ...current.dashboardLayouts?.summaryDashboard,
          summaryCardOrder,
          summaryCardVisibility
        }
      }
    });
  }

  /**
   * Get current theme (sync)
   */
  getCurrentTheme(): 'light' | 'dark' {
    return this.currentThemeSubject.value;
  }

  /**
   * Check if error modals should be shown
   */
  shouldShowErrorModals(): boolean {
    const settings = this.settingsSubject.value;
    return settings?.showErrorModals !== false; // default to true
  }
}

