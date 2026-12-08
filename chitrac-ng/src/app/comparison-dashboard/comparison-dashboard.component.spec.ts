import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Observable, of, Subject } from 'rxjs';
import { TimeframeSelection } from '../components/timeframe-picker/timeframe-picker.component';
import { ConfigurationService } from '../configuration.service';
import { MachineService } from '../services/machine.service';
import { OperatorService } from '../services/operator.service';
import { ShiftService } from '../services/shift.service';
import { ComparisonDashboardComponent } from './comparison-dashboard.component';

describe('Comparison Dashboard', () => {
  const primary: TimeframeSelection = { start: new Date('2026-12-01T06:00:00Z'), end: new Date('2026-12-02T06:00:00Z'), shiftId: null };
  const secondary: TimeframeSelection = { start: new Date('2026-12-02T06:00:00Z'), end: new Date('2026-12-03T06:00:00Z'), shiftId: 'shift-2' };
  const configs = [1, 2, 3, 4, 5, 6].map(id => ({ id, name: 'Target ' + id, active: true }));
  let fixture: ComponentFixture<ComparisonDashboardComponent>;
  let page: ComparisonDashboardComponent;
  let getMachines: jasmine.Spy;
  let getOperators: jasmine.Spy;

  function summary(id: number, efficiency: number, totalCount: number) {
    return {
      machine: { serial: id },
      operator: { id },
      metrics: {
        performance: { availability: { percentage: 90 }, efficiency: { percentage: efficiency },
          throughput: { percentage: 92 }, oee: { value: 0.84 } },
        runtime: { total: 3_600_000 },
        output: { totalCount }
      }
    };
  }

  function choose(type: 'machines' | 'operators', ids: number[]) {
    page.selectEntityType(type);
    ids.forEach((id, index) => {
      if (index >= page.selections.length) page.addSelection();
      page.selections[index].id = id;
    });
    page.next();
    page.activePicker = 'primary';
    page.confirmPicker(primary);
  }

  beforeEach(() => {
    getMachines = jasmine.createSpy('getMachinesSummary');
    getOperators = jasmine.createSpy('getOperatorSummary');
    TestBed.configureTestingModule({
      imports: [ComparisonDashboardComponent],
      providers: [
        provideNoopAnimations(),
        { provide: ConfigurationService, useValue: {
          getMachineConfigs: () => of(configs), getOperatorConfigs: () => of(configs)
        } },
        { provide: MachineService, useValue: { getMachinesSummary: getMachines } },
        { provide: OperatorService, useValue: { getOperatorSummary: getOperators } },
        { provide: ShiftService, useValue: { getActiveShifts: () => of({ shifts: [] }) } }
      ]
    });
    fixture = TestBed.createComponent(ComparisonDashboardComponent);
    page = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('starts with two target rows and caps additions at five while keeping navigation in the header', () => {
    page.selectEntityType('machines');
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.selection-row button'));
    const next = host.querySelectorAll<HTMLButtonElement>('.panel-toolbar button')[1];
    expect(host.querySelectorAll('.selection-row mat-select').length).toBe(2);
    expect(buttons().length).toBe(1);
    expect(buttons()[0].textContent).toContain('Add');
    expect(next.disabled).toBeTrue();

    for (let index = 0; index < 3; index++) {
      buttons().at(-1)!.click();
      fixture.detectChanges();
    }
    expect(host.querySelectorAll('.selection-row').length).toBe(5);
    expect(buttons().at(-1)!.disabled).toBeTrue();
    expect(host.querySelectorAll('[aria-label^="Remove selection"]').length).toBe(3);
    page.addSelection();
    expect(page.selections.length).toBe(5);

    page.selections.forEach((selection, index) => { selection.id = index + 1; });
    buttons()[0].click();
    fixture.detectChanges();
    expect(page.selectedIds).toEqual([1, 3, 4, 5]);
    expect(next.disabled).toBeFalse();
    next.click();
    expect(page.step).toBe('chooseTimeframes');
    page.back();
    expect(page.selectedIds).toEqual([1, 3, 4, 5]);
    page.removeSelection(1);
    page.removeSelection(1);
    page.removeSelection(1);
    expect(page.selectedIds).toEqual([1, 5]);
  });

  it('makes one summary request for five machines and renders ordered cards and independent chart scales', () => {
    let subscriptions = 0;
    getMachines.and.returnValue(new Observable(subscriber => {
      subscriptions++;
      subscriber.next([summary(1, 108.34, 65), summary(2, 61.09, 250), summary(3, 93, 125),
        summary(4, 97, 0), summary(5, 90, 80)]);
      subscriber.complete();
    }));

    choose('machines', [2, 1, 5, 3, 4]);
    page.next();
    fixture.detectChanges();

    expect(getMachines).toHaveBeenCalledOnceWith(primary.start.toISOString(), primary.end.toISOString(), null);
    expect(subscriptions).toBe(1);
    const data = page.polarChartData!;
    expect(data.percentMax).toBe(110);
    expect(data.axes.map(axis => axis.max)).toEqual([250, 110, 110, 110, 110]);
    expect(data.series.map(series => series.values['totalCount'])).toEqual([250, 65, 80, 125, 0]);
    expect(data.series[1].values['efficiency']).toBe(108.34);
    expect(page.resultColumns[0].rows[1].delta).toBeUndefined();
    expect(page.resultColumns[1].rows[1].delta?.display).toBe('+47.25 pp');

    const host: HTMLElement = fixture.nativeElement;
    expect(Array.from(host.querySelectorAll('.comparison-column h2')).map(node => node.textContent)).toEqual(
      ['Target 2 (2)', 'Target 1 (1)', 'Target 5 (5)', 'Target 3 (3)', 'Target 4 (4)']
    );
    expect(new Set(Array.from(host.querySelectorAll<HTMLElement>('.legend-swatch')).map(node => node.style.background)).size).toBe(5);
    expect(host.querySelector('.comparison-reference')?.textContent).toContain('Baseline');
    const rings = host.querySelectorAll('.polar-chart-level-label');
    expect(rings[rings.length - 1].textContent).toBe('110%');

    const point = (series: number, axis: number) =>
      host.querySelectorAll('.polar-chart-point-' + series)[axis] as SVGCircleElement;
    const radius = (node: SVGCircleElement) => Math.hypot(Number(node.getAttribute('cx')), Number(node.getAttribute('cy')));
    expect(radius(point(1, 2)) / radius(point(0, 0))).toBeCloseTo(108.34 / 110);
    expect(radius(point(1, 0)) / radius(point(0, 0))).toBeCloseTo(65 / 250);
    point(0, 0).dispatchEvent(new MouseEvent('mouseenter'));
    expect(host.querySelector('.polar-chart-tooltip')?.textContent).toContain('Total Count: 250');

    const grid = host.querySelector<HTMLElement>('.comparison-columns')!;
    grid.style.width = '1500px';
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ').length).toBe(5);
    grid.style.width = '330px';
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ').length).toBe(1);
  });

  it('compares distinct operators in one timeframe and shows a card when a target has no data', () => {
    getOperators.and.returnValue(of([summary(1, 100, 0), summary(3, 75, 0)]));
    choose('operators', [1, 2, 3]);
    page.next();
    fixture.detectChanges();

    expect(getOperators).toHaveBeenCalledTimes(1);
    expect(getMachines).not.toHaveBeenCalled();
    expect(page.polarChartData?.percentMax).toBe(100);
    expect(page.polarChartData?.axes[0].max).toBe(1);
    expect(page.polarChartData?.series.length).toBe(2);
    expect(page.resultColumns[1].rawData).toBeNull();
    expect(page.resultColumns[2].rows[1].delta?.display).toBe('-25.00 pp');
    expect(fixture.nativeElement.textContent).toContain('No data for this timeframe.');
  });

  it('permits the same target in exactly two rows and compares both timeframes', () => {
    getMachines.and.returnValues(of([summary(1, 70, 120)]), of([summary(1, 80, 150)]));
    choose('machines', [1, 1]);
    expect(page.isSameEntityComparison()).toBeTrue();
    expect(page.canContinueFromTimeframes()).toBeFalse();
    page.back();
    page.addSelection();
    page.selections[2].id = 2;
    expect(page.canContinueFromEntities()).toBeFalse();
    page.removeSelection(2);
    page.next();
    page.activePicker = 'primary';
    page.confirmPicker(primary);
    page.activePicker = 'secondary';
    page.confirmPicker(secondary);
    page.next();

    expect(getMachines.calls.allArgs()).toEqual([
      [primary.start.toISOString(), primary.end.toISOString(), null],
      [secondary.start.toISOString(), secondary.end.toISOString(), secondary.shiftId]
    ]);
    expect(page.resultColumns.map(column => column.rows[1].delta?.display)).toEqual(['-10.00 pp', '+10.00 pp']);
    const [first, second] = page.polarChartData!.series;
    expect(first.name).not.toBe(second.name);
  });

  it('ignores a pending response after Back or Start Over', () => {
    const pending = new Subject<ReturnType<typeof summary>[]>();
    getMachines.and.returnValue(pending);
    choose('machines', [1, 2]);
    page.next();
    expect(page.isLoadingResults).toBeTrue();
    page.back();
    pending.next([summary(1, 90, 10)]);
    expect(page.step).toBe('chooseTimeframes');
    expect(page.resultColumns).toEqual([]);
    expect(page.isLoadingResults).toBeFalse();

    page.next();
    page.startOver();
    pending.next([summary(2, 90, 10)]);
    expect(page.step).toBe('chooseType');
    expect(page.resultColumns).toEqual([]);
    expect(page.selectedIds).toEqual([]);
  });
});
