import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatSelectHarness } from '@angular/material/select/testing';
import { of } from 'rxjs';
import { TimeframePickerComponent } from '../components/timeframe-picker/timeframe-picker.component';
import { PercentBreakpointService } from '../services/percent-breakpoint.service';
import { ServerLogsService } from '../services/server-logs.service';
import { ShiftService } from '../services/shift.service';
import { ServerLogsInterfaceComponent } from './server-logs-interface';

describe('Server Logs timeframe', () => {
  it('uses the shared picker and resets pagination only when the draft range is applied', () => {
    const getServerLogs = jasmine.createSpy('getServerLogs').and.returnValue(of({
      logs: [],
      pagination: { total: 200, hasMore: true },
    }));
    const getActiveShifts = jasmine.createSpy('getActiveShifts');
    TestBed.configureTestingModule({
      imports: [ServerLogsInterfaceComponent],
      providers: [
        provideNoopAnimations(),
        { provide: ServerLogsService, useValue: { getServerLogs } },
        { provide: ShiftService, useValue: { getActiveShifts } },
        { provide: PercentBreakpointService, useValue: { getColorClass: () => '' } },
      ],
    });

    const fixture = TestBed.createComponent(ServerLogsInterfaceComponent);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const pickerElement = fixture.debugElement.query(By.directive(TimeframePickerComponent));
    const picker: TimeframePickerComponent = pickerElement.componentInstance;
    expect(pickerElement.nativeElement.textContent).not.toContain('Shift filter');
    expect(getActiveShifts).not.toHaveBeenCalled();

    const initial = getServerLogs.calls.mostRecent().args[0];
    expect(Date.parse(initial.end) - Date.parse(initial.start)).toBe(86_400_000);
    page.selectedLevel = 'warn';
    page.onLevelChange();
    page.loadMore();
    expect(getServerLogs.calls.mostRecent().args[0]).toEqual({ ...initial, level: 'warn', skip: page.pageSize });

    const beforeApply = getServerLogs.calls.count();
    picker.quickSelect('yesterday');
    expect(getServerLogs.calls.count()).toBe(beforeApply);
    const range = { start: picker.pickerStart!.toISOString(), end: picker.pickerEnd!.toISOString() };
    pickerElement.query(By.css('.picker-actions button')).nativeElement.click();
    expect(getServerLogs.calls.count()).toBe(beforeApply + 1);
    expect(getServerLogs.calls.mostRecent().args[0]).toEqual({ ...initial, ...range, level: 'warn', skip: 0 });
    expect(page.timeframeMode).toBe('yesterday');

    const serverLog = { _id: 'server', timestamp: new Date(), level: 'warn', message: 'Server warning', service: 'server-api' };
    getServerLogs.and.returnValue(of({ logs: [serverLog], pagination: { total: 2, hasMore: true } }));
    page.selectedService = 'server-api';
    page.fetchLogs();
    const filtered = { ...initial, ...range, level: 'warn', service: 'server-api', skip: 0 };
    expect(getServerLogs.calls.mostRecent().args[0]).toEqual(filtered);
    expect(page.rows[0].Service).toBe('server-api');

    const nextLog = { ...serverLog, _id: 'next', message: 'Another warning' };
    getServerLogs.and.returnValue(of({ logs: [nextLog], pagination: { total: 2, hasMore: false } }));
    page.loadMore();
    expect(getServerLogs.calls.mostRecent().args[0]).toEqual({ ...filtered, skip: page.pageSize });
    expect(page.rows.map(row => row._fullLog)).toEqual([serverLog, nextLog]);
  });

  it('applies the selected Filter alongside the existing criteria and keeps it on the next page', async () => {
    const getServerLogs = jasmine.createSpy('getServerLogs').and.returnValue(of({
      logs: [],
      pagination: { total: 200, hasMore: true },
    }));
    TestBed.configureTestingModule({
      imports: [ServerLogsInterfaceComponent],
      providers: [
        provideNoopAnimations(),
        { provide: ServerLogsService, useValue: { getServerLogs } },
        { provide: ShiftService, useValue: { getActiveShifts: () => of({ shifts: [] }) } },
      ],
    });
    const fixture = TestBed.createComponent(ServerLogsInterfaceComponent);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.selectedService = 'server-api';
    page.selectedLevel = 'http';
    page.loadMore();

    const loader = TestbedHarnessEnvironment.loader(fixture);
    const select = await loader.getHarness(MatSelectHarness.with({ selector: '.preset-filter mat-select' }));
    await select.clickOptions({ text: 'Errors' });
    const errors = getServerLogs.calls.mostRecent().args[0];
    expect(errors).toEqual(jasmine.objectContaining({ filter: 'errors', service: 'server-api', level: 'http', skip: 0 }));
    expect(page.currentPage).toBe(0);
    page.loadMore();
    expect(getServerLogs.calls.mostRecent().args[0]).toEqual({ ...errors, skip: page.pageSize });

    await select.clickOptions({ text: 'Tokenized Requests' });
    expect(getServerLogs.calls.mostRecent().args[0]).toEqual({ ...errors, filter: 'tokenized-requests' });
    await select.clickOptions({ text: 'All Logs' });
    expect(getServerLogs.calls.mostRecent().args[0]).toEqual({ ...errors, filter: undefined });
  });
});
