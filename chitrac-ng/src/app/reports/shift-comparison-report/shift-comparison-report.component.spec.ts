import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';

import { ConfigurationService } from '../../configuration.service';
import { ShiftComparisonDayComponent, ShiftComparisonReportComponent } from './shift-comparison-report.component';

describe('Shift comparison calendar', () => {
  const url = '/api/reports/analytics/shift-comparison';
  const options = [{ id: 1, label: 'Machine One (1)' }, { id: 2, label: 'Machine Two (2)' }];
  const row = (id: number, value: number) => ({
    id,
    metrics: {
      performance: Object.fromEntries(['availability', 'efficiency', 'throughput', 'oee']
        .map(key => [key, { value, percentage: (value * 100).toFixed(2) }])),
      runtime: { total: 3600000 },
      output: { totalCount: 100 }
    }
  });
  const period = {
    start: '2026-10-31T00:00:00-05:00',
    end: '2026-11-01T00:00:00-05:00',
    rows: [row(1, 0.6), row(2, 0.8)]
  };
  const shift = { ...period, rows: [row(2, 1.2)] };
  const day = { date: '2026-10-31', allDay: period, shifts: [{ id: 'evening', name: 'Evening', period: shift }] };
  const response = {
    timezone: 'America/Chicago',
    days: [day, { date: '2026-11-01', allDay: { ...period, rows: [] }, shifts: [] }]
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideNoopAnimations(),
        { provide: ConfigurationService, useValue: {
          getMachineConfigs: () => of([{ id: 1, name: 'Machine One' }, { id: 2, name: 'Machine Two' }]),
          getOperatorConfigs: () => of([])
        } },
        { provide: MAT_DIALOG_DATA, useValue: { day, options, entityType: 'machines', timezone: response.timezone } }
      ]
    });
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('loads both months and day details with one report request', () => {
    const fixture = TestBed.createComponent(ShiftComparisonReportComponent);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    page.selectedIds = [1, 2];
    page.startDate = new Date(2026, 9, 31);
    page.endDate = new Date(2026, 10, 1);
    page.runReport();

    const http = TestBed.inject(HttpTestingController);
    const req = http.expectOne(url);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      entityType: 'machines', ids: [1, 2], startDate: '2026-10-31', endDate: '2026-11-01'
    });
    req.flush(response);
    fixture.detectChanges();
    const calendar = fixture.nativeElement.querySelector('.calendar-grid') as HTMLElement;
    expect(Array.from(calendar.querySelectorAll('.weekday')).map(item => item.textContent?.trim()))
      .toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    const ranks = calendar.querySelectorAll('.day .rank');
    expect(ranks[0].textContent).toContain('Machine Two');
    expect(ranks[0].querySelector('.gap')).toBeNull();
    expect(ranks[1].textContent).toContain('−25.00%');
    const dialog = fixture.debugElement.injector.get(MatDialog);
    (calendar.querySelector('.day') as HTMLButtonElement).click();
    expect(dialog.openDialogs.length).toBe(1);
    dialog.openDialogs[0].componentInstance.selectScope('shift');
    expect(dialog.openDialogs[0].componentInstance.results.chart.percentMax).toBe(120);
    dialog.closeAll();

    page.navigateMonth(1);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-header h2').textContent).toContain('November 2026');
    expect(calendar.querySelector('.day')?.textContent).toContain('No data');
    http.expectNone(url);
  });

  it('uses the loaded shift metrics and keeps missing selections visible', () => {
    const fixture = TestBed.createComponent(ShiftComparisonDayComponent);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    expect(page.results.chart?.series.length).toBe(2);
    page.selectScope('shift');
    fixture.detectChanges();
    expect(page.results.chart?.percentMax).toBe(120);
    expect(page.results.chart?.series.length).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('No data for this timeframe.');
    TestBed.inject(HttpTestingController).expectNone(url);
  });

  it('validates inclusive ranges and shows request errors', () => {
    const fixture = TestBed.createComponent(ShiftComparisonReportComponent);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.selectedIds = [1, 2];
    page.startDate = new Date(2026, 0, 1);
    page.endDate = new Date(2026, 0, 1);
    expect(page.canRun).toBeFalse();
    page.endDate = new Date(2026, 3, 1);
    expect(page.dateCount).toBe(91);
    expect(page.canRun).toBeFalse();
    page.endDate = new Date(2026, 2, 31);
    expect(page.canRun).toBeTrue();
    page.runReport();
    TestBed.inject(HttpTestingController).expectOne(url).flush({}, { status: 500, statusText: 'Server Error' });
    expect(page.report).toBeNull();
    expect(page.reportError).toContain('Try again');
  });
});
