import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatSelectHarness } from '@angular/material/select/testing';
import { MatSlideToggleHarness } from '@angular/material/slide-toggle/testing';
import { ConfigurationService } from '../../configuration.service';
import { loadPdfTools } from '../../shared/utils/pdf-tools';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { FaultReportComponent } from './fault-report.component';
import { DailyDashboardService } from '../../services/daily-dashboard.service';
import { ShiftService } from '../../services/shift.service';

describe('Fault report', () => {
  let fixture: any;
  let component: any;
  const fault = (machineName?: string, machineSerial?: number) => ({
    machineName, machineSerial, timestamp: '2026-10-09T08:00:00', durationSeconds: 114,
    formatted: { minutes: 1, seconds: 54 },
  });
  const show = (summary: any) => {
    component.processReportData([summary]);
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.summary-row').textContent.replace(/\s+/g, ' ').trim();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [FaultReportComponent],
      providers: [provideNoopAnimations(),
        { provide: ConfigurationService, useValue: { getMachineConfigs: () => of([
          { id: 2, name: 'Zeta' }, { id: 1, name: 'Alpha', active: false },
        ]) } },
        { provide: DailyDashboardService, useValue: {
          getFaultReportSummary: jasmine.createSpy().and.returnValue(of({ summaries: [] })),
        } },
        { provide: ShiftService, useValue: { getActiveShifts: () => of({ shifts: [] }) } }],
    });
    fixture = TestBed.createComponent(FaultReportComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });
  afterEach(async () => {
    await fixture.whenStable();
    fixture.destroy();
  });

  it('requires a machine when enabled and clears stale results when the filter changes', async () => {
    const loader = TestbedHarnessEnvironment.loader(fixture);
    const toggle = await loader.getHarness(MatSlideToggleHarness);
    const generate = fixture.nativeElement.querySelector('.picker-actions button');
    const request = TestBed.inject(DailyDashboardService).getFaultReportSummary as jasmine.Spy;
    expect(await toggle.isChecked()).toBeFalse();
    show({ code: 11, faults: [fault('Zeta', 2)] });
    await toggle.check();
    expect(component.reportGroups).toEqual([]);
    expect(generate.disabled).toBeTrue();
    const select = await loader.getHarness(MatSelectHarness);
    await select.open();
    expect(await Promise.all((await select.getOptions()).map(option => option.getText())))
      .toEqual(['Alpha (1)', 'Zeta (2)']);
    await select.clickOptions({ text: 'Alpha (1)' });
    expect(generate.disabled).toBeFalse();
    generate.click();
    fixture.detectChanges();
    expect(request.calls.mostRecent().args[3]).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('No faults found');
    await toggle.uncheck();
    expect(fixture.nativeElement.textContent).not.toContain('No faults found');
    generate.click();
    expect(request.calls.mostRecent().args[3]).toBeUndefined();
  });

  it('exports the filtered summary and details with the selected machine in the PDF heading', async () => {
    component.toggleMachineFilter(true);
    component.selectMachine(component.machines[0]);
    show({ code: 11, name: 'Jam', count: 1, faults: [fault('Alpha', 1)] });

    const tools = await loadPdfTools();
    const doc = new tools.jsPDF({ unit: 'pt' });
    spyOn(tools, 'jsPDF').and.returnValue(doc);
    const save = spyOn(doc, 'save');
    await component.downloadPdf();
    expect(save).toHaveBeenCalled();
    const pdf = doc.output();
    expect(pdf).toContain('Machine: Alpha');
    expect(pdf).toContain('Jam');
    expect(pdf).not.toContain('Zeta');

    const url = spyOn(URL, 'createObjectURL').and.returnValue('blob:csv-test');
    spyOn(HTMLAnchorElement.prototype, 'click');
    fakeAsync(() => {
      component.downloadCsv();
      tick(100);
    })();
    const csv = await (url.calls.mostRecent().args[0] as Blob).text();
    expect(csv).toContain('"Summary","Jam (Code: 11)","1"');
    expect(csv).toContain('"Alpha"');
    expect(csv).not.toContain('Zeta');
  });

  it('keeps the header, row background and divider across the scrolled duration column', () => {
    show({ code: 11, name: 'Estop/Door', count: 1, faults: [fault('SPL1')] });
    const table: HTMLElement = fixture.nativeElement.querySelector('.table-container');
    table.style.width = '328px';
    table.style.flex = 'none';
    const row = table.querySelector<HTMLButtonElement>('.summary-row')!;
    const width = table.scrollWidth;
    for (const expanded of [false, true]) {
      if (expanded) {
        row.click();
        fixture.detectChanges();
      }
      table.scrollLeft = table.scrollWidth;
      expect(table.scrollLeft).toBeGreaterThan(0);
      expect(table.scrollWidth).toBe(width);
      for (const selector of ['.summary-header', '.fault-group', '.summary-row']) {
        const element = table.querySelector<HTMLElement>(selector)!;
        expect(element.offsetWidth).withContext(selector).toBe(table.scrollWidth);
      }
    }
  });

  it('wraps long machine names inside the expanded detail column', () => {
    show({ code: 11, name: 'Jam', count: 1, faults: [fault('LongMachineIdentifier123456789')] });
    const table: HTMLElement = fixture.nativeElement.querySelector('.table-container');
    table.style.width = '328px';
    table.querySelector<HTMLButtonElement>('.summary-row')!.click();
    fixture.detectChanges();
    const machine = table.querySelector<HTMLElement>('.detail-table td:nth-child(2)')!;
    expect(machine.clientWidth).toBeGreaterThan(0);
    expect(machine.scrollWidth).toBeLessThanOrEqual(machine.clientWidth + 1);
  });

  it('identifies the code and single-occurrence machine', () => {
    const label = show({ code: 11, name: 'Estop/Door', count: 1, faults: [fault('SPL1')] });
    expect(label).toContain('Estop/Door (Code: 11)');
    expect(label).toContain('1 occurrence on SPL1');
    expect(component.reportGroups[0].summary.Fault).toBe('Estop/Door (Code: 11)');
    component.toggleGroup(component.reportGroups[0]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.detail-table').textContent).toContain('SPL1');
  });

  it('expands without persistent highlighting and retains meaningful fault-detail labels', () => {
    show({ code: 11, name: 'Estop/Door', count: 1, faults: [fault('SPL1')] });
    const summary = fixture.nativeElement.querySelector('.summary-row') as HTMLButtonElement;
    const background = getComputedStyle(summary).backgroundColor;
    for (let repeat = 0; repeat < 3; repeat++) {
      summary.click(); fixture.detectChanges();
      expect(summary.getAttribute('aria-expanded')).toBe('true');
      expect(summary.classList.contains('expanded')).toBeFalse();
      expect(getComputedStyle(summary).backgroundColor).toBe(background);
      expect(fixture.nativeElement.querySelector('.detail-table thead').textContent).toContain('Timestamp');
      summary.click(); fixture.detectChanges();
      expect(summary.getAttribute('aria-expanded')).toBe('false');
      expect(getComputedStyle(summary).backgroundColor).toBe(background);
      expect(fixture.nativeElement.querySelector('.detail-table')).toBeNull();
    }
  });

  it('keeps multiple occurrences unchanged', () => {
    const label = show({ code: '34', name: 'Jam', count: 2, faults: [fault('SPL1'), fault('SPF1')] });
    expect(label).toContain('Jam (Code: 34)');
    expect(label).toContain('2 occurrences');
    expect(label).not.toContain('occurrences on');
  });

  it('preserves zero codes and omits unavailable codes', () => {
    expect(show({ code: 0, name: 'Fault', count: 1, faults: [fault('SPL1')] })).toContain('(Code: 0)');
    expect(show({ name: 'Fault', count: 1, faults: [fault('SPL1')] })).not.toContain('(Code:');
  });

  it('uses the same missing-machine fallback as the detail row', () => {
    expect(show({ code: 11, count: 1, faults: [fault('  ', 90011)] })).toContain('1 occurrence on Machine 90011');
    expect(show({ code: 11, count: 1, faults: [fault()] })).toContain('1 occurrence on Unknown Machine');
  });

  it('does not attribute an incomplete multi-occurrence group to one machine', () => {
    expect(show({ code: 11, count: 2, faults: [fault('SPL1')] })).not.toContain('on SPL1');
  });

  it('does not show an occurrence badge without detail rows', () => {
    show({ code: 11, count: 0, faults: [] });
    expect(fixture.nativeElement.querySelector('.detail-count')).toBeNull();
  });
});
