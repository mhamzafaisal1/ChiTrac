import { Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { ConfigurationService } from '../configuration.service';
import { ComparisonReportComponent } from './comparison-report/comparison-report.component';
import { ShiftComparisonReportComponent } from './shift-comparison-report/shift-comparison-report.component';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { TimeframePickerComponent } from '../components/timeframe-picker/timeframe-picker.component';
import { ReportsService } from '../services/reports.service';
import { DailyDashboardService } from '../services/daily-dashboard.service';
import { PercentBreakpointService } from '../services/percent-breakpoint.service';
import { ShiftService } from '../services/shift.service';
import { MachineReportComponent } from './machine-report/machine-report.component';
import { OperatorReportComponent } from './operator-report/operator-report.component';
import { ItemReportComponent } from './item-report/item-report.component';
import { FaultReportComponent } from './fault-report/fault-report.component';

const exportReports = [MachineReportComponent, OperatorReportComponent, ItemReportComponent, FaultReportComponent];

for (const type of [...exportReports, ShiftComparisonReportComponent, ComparisonReportComponent]) {
  describe(`${type.name} report controls`, () => {
    let fixture: any;
    let component: any;

    beforeEach(() => {
      TestBed.configureTestingModule({
        imports: [type],
        providers: [
          provideNoopAnimations(),
          provideHttpClient(),
          { provide: ConfigurationService, useValue: {
            getMachineConfigs: () => of([]), getOperatorConfigs: () => of([])
          } },
          { provide: ReportsService, useValue: {} },
          { provide: DailyDashboardService, useValue: {} },
          { provide: PercentBreakpointService, useValue: { getColorClass: () => '' } },
          { provide: ShiftService, useValue: { getActiveShifts: () => of({ shifts: [] }) } },
        ],
      });
      fixture = TestBed.createComponent(type as Type<any>);
      component = fixture.componentInstance;
      fixture.detectChanges();
    });

    afterEach(() => fixture.destroy());

    it('keeps report controls mounted across phone rotation and allows portrait tablets', () => {
      const display = { width: 360, height: 780 };
      spyOnProperty(window, 'screen').and.returnValue(display as Screen);
      const match = window.matchMedia.bind(window);
      spyOn(window, 'matchMedia').and.callFake(query => query === '(orientation: portrait)'
        ? { matches: display.height > display.width } as MediaQueryList : match(query));
      const root: HTMLElement = fixture.nativeElement;
      const control = root.querySelector('button')!;
      expect(control).toBeTruthy();
      for (const [width, height, blocked] of [[360, 780, true], [780, 360, false],
        [390, 844, true], [600, 1024, false], [1280, 800, false]] as const) {
        Object.assign(display, { width, height });
        window.dispatchEvent(new Event('resize'));
        fixture.detectChanges();
        expect(!!root.querySelector('.rotation-hint')).toBe(blocked);
        expect(root.querySelector<HTMLElement>('.report-content')!.hidden).toBe(blocked);
        expect(root.querySelector('button')).toBe(control);
      }
    });

    if (type === ComparisonReportComponent) return;

    it('shortens phone headers and restores full labels on larger screens', fakeAsync(() => {
      const display = { width: 780, height: 360 };
      spyOnProperty(window, 'screen').and.returnValue(display as Screen);
      const root: HTMLElement = fixture.nativeElement;
      root.style.width = '1200px';
      const summary = { Machine: 'SPF1', Operator: 'Alex', 'Item Name': 'Sheet', Standard: 100, Fault: 'Jam' };
      if (type === ShiftComparisonReportComponent) {
        component.firstRows = [summary];
        component.secondRows = [summary];
      } else if (type === ItemReportComponent) {
        component.rows = [summary];
      } else {
        component.reportGroups = [{ key: 'one', summary, details: [] }];
      }
      const refresh = () => {
        window.dispatchEvent(new Event('resize'));
        fixture.detectChanges();
        tick(150);
        fixture.detectChanges();
      };
      refresh();
      if (type === FaultReportComponent) {
        expect(root.querySelectorAll('.sort-header span')[2].textContent).toBe('Duration');
      } else {
        const tables = root.querySelectorAll('base-table');
        expect(tables.length).toBe(type === ShiftComparisonReportComponent ? 2 : 1);
        tables.forEach(table => {
          const labels = Array.from(table.querySelectorAll('.landscape-label'), el => el.textContent);
          expect(labels).toEqual(jasmine.arrayContaining(['Std', 'Count', 'Eff%']));
        });
      }
      display.height = 600;
      refresh();
      expect(root.querySelector('.landscape-label')).toBeNull();
      expect(root.textContent).toContain(type === FaultReportComponent ? 'Total Duration' : 'Standard');
    }));

    it('covers the viewport and blocks input only while busy', () => {
      const root: HTMLElement = fixture.nativeElement;
      const content = root.querySelector<HTMLElement>('.report-content')!;
      const states = [['isLoading', 'Fetching data...']];
      if (type !== ShiftComparisonReportComponent) {
        states.push(['isDownloading', 'Downloading PDF...'], ['isDownloadingCsv', 'Downloading CSV...']);
      }
      if (type === MachineReportComponent) states.push(['isEmailing', 'Sending email...']);
      for (const [flag, label] of states) {
        component[flag] = true;
        fixture.detectChanges();
        const overlay = root.querySelector<HTMLElement>('.modal-loading-overlay')!;
        expect(overlay.textContent?.trim()).toBe(label);
        expect(getComputedStyle(overlay).position).toBe('fixed');
        expect(content.inert).toBeTrue();
        component[flag] = false;
        fixture.detectChanges();
        expect(content.inert).toBeFalse();
        expect(root.querySelector('app-full-screen-loader')).toBeNull();
      }
    });

    if (type === ShiftComparisonReportComponent) return;

    if (type === MachineReportComponent) {
      it('covers a scrolled 780 × 360 viewport and restores compact results after rotation', fakeAsync(() => {
        // Resize Karma's browser frame so CSS media queries and layout run at the ticket dimensions.
        const frame = window.frameElement as HTMLElement;
        if (!frame) { pending('Requires the Karma browser frame'); return; }
        const oldStyle = frame.style.cssText;
        const page = document.documentElement;
        const scrollbar = page.style.scrollbarWidth;
        const root: HTMLElement = fixture.nativeElement;
        spyOnProperty(window, 'screen').and.returnValue({ width: 780, height: 360 } as Screen);
        const resize = (width: number, height: number) => {
          frame.style.width = width + 'px';
          frame.style.height = height + 'px';
          frame.getBoundingClientRect();
          window.dispatchEvent(new Event('resize'));
          fixture.detectChanges();
        };
        try {
          // Mobile scrollbars overlay the page instead of reserving desktop scrollbar space.
          page.style.scrollbarWidth = 'none';
          root.style.minHeight = '1200px';
          component.isLoading = true;
          resize(780, 360);
          expect([window.innerWidth, window.innerHeight]).toEqual([780, 360]);
          window.scrollTo(0, 140);
          expect(window.scrollY).toBeGreaterThan(0);
          for (const theme of ['light-theme', 'dark-theme']) {
            root.classList.add(theme);
            const overlay = root.querySelector('.modal-loading-overlay')!.getBoundingClientRect();
            expect([overlay.left, overlay.top, overlay.width, overlay.height]).toEqual([0, 0, 780, 360]);
            const panel = root.querySelector('.loading-content-modal')!.getBoundingClientRect();
            expect(panel.x + panel.width / 2).toBeCloseTo(390, 0);
            expect(panel.y + panel.height / 2).toBeCloseTo(180, 0);
            root.classList.remove(theme);
          }
          resize(360, 780);
          expect(root.querySelector('.rotation-hint')).toBeTruthy();
          expect(root.querySelector('app-full-screen-loader')).toBeNull();
          component.isLoading = false;
          component.reportGroups = [{ key: 'one', summary: { Machine: 'SPF1', Standard: 120 }, details: [] }];
          fixture.detectChanges();
          resize(780, 360);
          tick(150);
          fixture.detectChanges();
          const short = Array.from(root.querySelectorAll('.landscape-label'))
            .filter(el => getComputedStyle(el).display !== 'none').map(el => el.textContent?.trim());
          expect(short).toEqual(jasmine.arrayContaining(['Run', 'Count', 'Std', 'Eff%']));
          expect(component.summaryColumns).toContain('Standard');
          expect(root.querySelector('.rotation-hint')).toBeNull();
        } finally {
          window.scrollTo(0, 0);
          page.style.scrollbarWidth = scrollbar;
          frame.style.cssText = oldStyle;
        }
      }));
    }

    it('uses Generate Report as the only generation action and preserves export actions', () => {
      const buttons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
      expect(buttons.some(button => button.textContent?.includes('Fetch Data'))).toBeFalse();
      const action = fixture.nativeElement.querySelector('.picker-actions button') as HTMLButtonElement;
      expect(action.textContent).toContain('Generate Report');
      const fetch = spyOn(component, type === FaultReportComponent ? 'fetchFaultReport' : 'fetchAnalyticsData');
      action.click();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fixture.nativeElement.textContent).toContain('Download CSV');
      expect(fixture.nativeElement.textContent).toContain('PDF');
      if (type === MachineReportComponent) expect(fixture.nativeElement.textContent).toContain('Email PDF');
      component.isLoading = true;
      fixture.detectChanges();
      expect(action.disabled).toBeTrue();
      action.click();
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    if (type === MachineReportComponent || type === OperatorReportComponent) {
      it('shows the single item name, keeps multiple-item counts and hides empty badges', fakeAsync(() => {
        fixture.nativeElement.style.width = '1200px';
        const badge = (items: any[]) => {
          component.reportGroups = [{ key: 'one', summary: { Machine: 'SPF1', Operator: 'Operator' }, details: items }];
          fixture.detectChanges();
          tick(100);
          fixture.detectChanges();
          return fixture.nativeElement.querySelector('.summary-label .count, .group-label .count') as HTMLElement | null;
        };
        expect(badge([{ Item: 'Bath Towel' }])?.textContent?.trim()).toBe('Bath Towel');
        expect(badge([{ Item: 'Bath Towel' }, { Item: 'Hand Towel' }])?.textContent?.trim()).toBe('2 items');
        expect(badge([])).toBeNull();
        const longName = 'Extra Large Hospitality Bath Towel With Extended Item Description';
        expect(badge([{ Item: longName }])?.textContent?.trim()).toBe(longName);
        expect(badge([{ Item: '' }])?.textContent?.trim()).toBe('Unknown Item');
      }));
    }
  });
}

describe('Shared timeframe action label', () => {
  it('defaults to Confirm for comparison and other non-report callers', () => {
    TestBed.configureTestingModule({
      imports: [TimeframePickerComponent],
      providers: [provideNoopAnimations(), { provide: ShiftService, useValue: {} }],
    });
    const fixture = TestBed.createComponent(TimeframePickerComponent);
    fixture.componentRef.setInput('shifts', []);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.picker-actions button').textContent).toContain('Confirm');
    fixture.destroy();
  });
});
