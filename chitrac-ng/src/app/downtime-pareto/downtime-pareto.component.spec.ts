import { TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { of, Subject, EMPTY } from 'rxjs';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { DowntimeParetoComponent } from './downtime-pareto.component';
import { DailyDashboardService } from '../services/daily-dashboard.service';
import { FaultService } from '../services/fault.service';
import { DateTimeService } from '../services/date-time.service';
import { DashboardTimeframeService } from '../services/dashboard-timeframe.service';
import { PollingService } from '../services/polling-service.service';
import { WebsocketService } from '../services/websocket.service';
import { ThemeService } from '../services/theme.service';

describe('Downtime Pareto categories', () => {
  const STORAGE_KEY = 'chitrac.downtimePareto.categories';
  const summaries: any[] = [
    { category: 'fault', code: 2110, name: 'LR Estop', count: 2, totalDurationSeconds: 600 },
    { category: 'paused', code: 0, name: 'Paused', count: 3, totalDurationSeconds: 900 },
    { category: 'offline', code: -1, name: 'Offline', count: 1, totalDurationSeconds: 1800 },
  ];

  function create(
    getDowntimeSummary = jasmine.createSpy('getDowntimeSummary'),
    connect = jasmine.createSpy('connect')
  ): DowntimeParetoComponent {
    TestBed.configureTestingModule({
      imports: [DowntimeParetoComponent],
      providers: [
        { provide: DailyDashboardService, useValue: { getDowntimeSummary } },
        { provide: FaultService, useValue: {} },
        { provide: DateTimeService, useValue: {} },
        { provide: DashboardTimeframeService, useValue: {} },
        { provide: PollingService, useValue: {} },
        { provide: WebsocketService, useValue: { connect } },
        { provide: ThemeService, useValue: { isDark: false } },
      ],
    });
    // No detectChanges: ngOnInit (data loading) is not needed for these checks.
    return TestBed.createComponent(DowntimeParetoComponent).componentInstance;
  }

  beforeEach(() => localStorage.removeItem(STORAGE_KEY));
  afterEach(() => localStorage.removeItem(STORAGE_KEY));

  it('loads historical modal data for the selected shift without subscribing to the live cache', () => {
    const getDowntimeSummary = jasmine.createSpy('getDowntimeSummary').and.returnValue(of({ summaries }));
    const connect = jasmine.createSpy('connect');
    const component = create(getDowntimeSummary, connect);
    component.mode = 'dashboard';
    component.machineSerial = 90001;
    component.startTime = '2026-11-19T14:00:00.000Z';
    component.endTime = '2026-11-19T16:00:00.000Z';
    component.shiftId = 'selected-shift';

    component.ngOnChanges({ shiftId: new SimpleChange(null, component.shiftId, true) });

    expect(getDowntimeSummary).toHaveBeenCalledOnceWith(
      component.startTime,
      component.endTime,
      90001,
      { productionOnly: true, shiftId: 'selected-shift' }
    );
    expect(connect).not.toHaveBeenCalled();
    expect(component.categoryTotals.paused).toBe(900);
  });

  it('shows faults and paused by default, offline hidden', () => {
    const component = create();
    (component as any).processRows(summaries);
    expect(component.rows.map((row: any) => row.category)).toEqual(['paused', 'fault']);
    expect(component.totalDuration).toBe(1500);
    expect(component.categoryTotals.offline).toBe(1800);
  });

  it('labels faults with their code and paused/offline by name', () => {
    const component = create();
    component.toggleCategory('offline');
    (component as any).processRows(summaries);
    expect(component.rows.map((row: any) => row.fault)).toEqual(['Offline', 'Paused', 'LR Estop (2110)']);
  });

  it('toggling recomputes totals and remembers the choice', () => {
    const component = create();
    (component as any).processRows(summaries);
    component.toggleCategory('paused');
    expect(component.rows.length).toBe(1);
    expect(component.totalDuration).toBe(600);
    expect(component.rows[0].share).toBeCloseTo(100);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')).toEqual(['fault']);
    expect((component as any).loadCategoryPreference()).toEqual(['fault']);
  });

  it('treats older summaries without a category as faults', () => {
    const component = create();
    (component as any).processRows([{ code: 2115, name: 'Doors', count: 1, totalDurationSeconds: 60 }]);
    expect(component.rows[0].category).toBe('fault');
  });

  it('keeps legacy faults with a null code when Paused is disabled', () => {
    const component = create();
    (component as any).processRows([
      { code: null, name: 'Legacy fault', count: 1, totalDurationSeconds: 60 },
      { code: '0', name: 'Paused', count: 1, totalDurationSeconds: 120 },
    ]);
    component.toggleCategory('paused');
    expect(component.rows.map(row => row.fault)).toEqual(['Legacy fault']);
    expect(component.totalDuration).toBe(60);
  });

  it('groups repeated statuses by cause and serial, ranking children against their own cause', () => {
    const component = create();
    const data = [
      { name: 'Paused', code: 0, machineSerial: 1, machineName: 'Line', count: 1, totalDurationSeconds: 20 },
      { name: 'System_Paused', code: '0', machineSerial: 1, machineName: 'Line', count: 2, totalDurationSeconds: 40 },
      { name: 'Paused', code: 0, machineSerial: 2, machineName: 'Line', count: 1, totalDurationSeconds: 30 },
      { name: 'Jam', code: 111, machineSerial: 1, count: 1, totalDurationSeconds: 40 },
      { name: ' JAM ', code: '111', machineSerial: 2, count: 1, totalDurationSeconds: 20 },
      { name: 'Other', code: 111, machineSerial: 1, count: 1, totalDurationSeconds: 30 },
      { name: 'Offline', code: -1, machineSerial: 2, count: 1, totalDurationSeconds: 10 },
      { name: 'Disconnected', code: -1, machineSerial: 1, count: 2, totalDurationSeconds: 10 }
    ];
    (component as any).processRows(data);
    expect(component.totalDuration).toBe(180);
    expect(component.totalCount).toBe(7);
    expect(component.rows.map(row => row.seconds)).toEqual([90, 60, 30]);
    expect(component.rows.map(row => row.cumulative)).toEqual([50, 83, 100]);
    const paused = component.rows[0];
    expect(paused.share).toBe(50);
    expect(paused.machines.map(row => [row.key, row.count, row.seconds, row.share, row.cumulative]))
      .toEqual([['1', 3, 60, 67, 67], ['2', 1, 30, 33, 100]]);
    component.toggleCause(paused.key);
    (component as any).processRows([...data].reverse());
    expect(component.expanded.has(paused.key)).toBeTrue();
    component.toggleCategory('offline');
    expect(component.totalDuration).toBe(200);
    expect(component.rows.at(-1)?.machines.length).toBe(2);
    component.toggleCategory('paused');
    expect(component.expanded.size).toBe(0);
    expect(component.totalCount).toBe(6);
    expect(component.rows.at(-1)?.cumulative).toBe(100);
    (component as any).processRows([]);
    expect(component.rows).toEqual([]);
    expect(component.totalCount).toBe(0);
  });

  it('keeps embedded machine rows flat', () => {
    const component = create();
    component.mode = 'dashboard';
    component.machineSerial = 123;
    (component as any).processRows(summaries);
    expect(component.rows[0].machines).toEqual([]);
    expect(component.rows[0].machine).toContain('123');
  });
});

describe('Standalone Downtime Pareto requests', () => {
  it('clips Today, refresh, polling and picker requests and expands without another request', () => {
    const confirm = new Subject<void>();
    let shiftId = '';
    let poll!: () => any;
    TestBed.configureTestingModule({
      imports: [DowntimeParetoComponent],
      providers: [
        provideHttpClient(), provideHttpClientTesting(),
        { provide: ThemeService, useValue: { isDark: false, isDark$: of(false) } },
        { provide: FaultService, useValue: {} },
        { provide: DashboardTimeframeService, useValue: {} },
        { provide: WebsocketService, useValue: {} },
        { provide: PollingService, useValue: { poll: (fn: () => any) => { poll = fn; return EMPTY; } } },
        { provide: DateTimeService, useValue: {
          confirmTrigger$: confirm, getConfirmed: () => true, getLiveMode: () => true,
          getShiftId: () => shiftId, setEndTime() {},
          getStartTime: () => '2026-12-15T06:00:00Z', getEndTime: () => '2026-12-15T18:00:00Z'
        } }
      ]
    });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(DowntimeParetoComponent);
    const component = fixture.componentInstance;
    component.enabledCategories = new Set(['paused']);
    const request = () => {
      const req = http.expectOne(r => r.url === '/api/downtime/analytics/summary');
      expect(req.request.params.get('productionOnly')).toBe('true');
      expect(req.request.params.get('shiftId')).toBe(shiftId || null);
      expect(req.request.params.has('serial')).toBeFalse();
      return req;
    };
    const data = { summaries: [1, 2].map(machineSerial => ({
      machineSerial, name: 'System_Paused', code: 0, count: 1, totalDurationSeconds: 120
    })) };
    fixture.detectChanges();
    const expectLoading = () => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('app-full-screen-loader')?.textContent).toContain('Loading page');
      expect(fixture.nativeElement.querySelector('.empty-state')).toBeNull();
      expect(fixture.nativeElement.querySelector('.summary-strip')).toBeNull();
    };
    expectLoading();
    request().flush(data);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-full-screen-loader')).toBeNull();
    const button = fixture.nativeElement.querySelector('button.cause');
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(fixture.nativeElement.querySelectorAll('.machine').length).toBe(2);
    http.verify();
    component.refreshData();
    expectLoading();
    request().flush(data);
    poll().subscribe();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-full-screen-loader')).toBeNull();
    expect(fixture.nativeElement.querySelector('button.cause')).toBeTruthy();
    request().flush(data);
    expect(component.expanded.size).toBe(1);
    component.refreshData();
    const obsolete = request();
    shiftId = 'selected-shift';
    confirm.next();
    expect(obsolete.cancelled).toBeTrue();
    expect(component.expanded.size).toBe(0);
    expectLoading();
    request().flush(data);
    poll().subscribe();
    request().flush(data);
    component.refreshData();
    request().flush(null, { status: 500, statusText: 'Server error' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.empty-state')).toBeNull();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeTruthy();
    fixture.nativeElement.querySelector('[role="alert"] button').click();
    expectLoading();
    request().flush({ summaries: [] });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.empty-state').textContent).toContain('No downtime found');
    expect(fixture.nativeElement.querySelector('app-full-screen-loader')).toBeNull();
    http.verify();
  });
});
