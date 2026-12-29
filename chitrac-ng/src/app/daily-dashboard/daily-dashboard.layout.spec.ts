import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { DailyDashboardComponent } from './daily-dashboard.component';
import { SummaryCardVisibilityDialogComponent } from '../components/summary-card-visibility-dialog/summary-card-visibility-dialog.component';
import { LayoutEditService } from '../services/layout-edit.service';

describe('Daily chart layout picker', () => {
  let fixture: any;
  let component: SummaryCardVisibilityDialogComponent;
  let close: jasmine.Spy;
  let data: any;

  beforeEach(() => {
    close = jasmine.createSpy('close');
    data = {
      cards: Array.from({ length: 7 }, (_, i) => ({ id: `chart-${i}`, label: `Chart ${i}` })),
      visibility: { 'chart-6': false },
      layout: '3x2',
      dragDropEnabled: true,
      layoutOptions: [
        { id: '3x2', label: '3 × 2 — 6 charts', exactVisible: 6 },
        { id: '2x2', label: '2 × 2 — 4 charts', exactVisible: 4 },
      ],
    };
    TestBed.configureTestingModule({
      imports: [SummaryCardVisibilityDialogComponent],
      providers: [provideNoopAnimations(), { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close } }],
    });
    fixture = TestBed.createComponent(SummaryCardVisibilityDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  function choose(layout: string): void {
    fixture.nativeElement.querySelector(`input[value="${layout}"]`).click();
    fixture.detectChanges();
  }

  function hideOne(): void {
    component.selectShow(component.showCards[component.showCards.length - 1]);
    component.hideSelected();
    fixture.detectChanges();
  }

  it('keeps the phone choices side by side and the chart lists stacked in a short dialog', () => {
    expect(fixture.nativeElement.querySelector('.phone-layout')).toBeNull();
    data.phoneLayout = true;
    data.compactCards = true;
    data.visibility = { 'chart-5': false, 'chart-6': false };
    fixture.destroy();
    fixture = TestBed.createComponent(SummaryCardVisibilityDialogComponent);
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('.visibility-dialog');
    dialog.style.width = '300px';
    dialog.style.height = '288px';
    const [first, second] = dialog.querySelectorAll('.layout-options label');
    expect(getComputedStyle(dialog.querySelector('legend')).float).toBe('none');
    expect(first.offsetTop).toBe(second.offsetTop);
    expect(second.offsetLeft).toBeGreaterThan(first.offsetLeft);
    const [shown, hidden] = dialog.querySelectorAll('.list-panel');
    for (const panel of [shown, hidden]) {
      const list = panel.querySelector('.card-drop-list');
      const secondCard = list.querySelectorAll('.infobox-row')[1];
      expect(secondCard.getBoundingClientRect().bottom).toBeLessThanOrEqual(list.getBoundingClientRect().bottom);
    }
    expect(hidden.offsetTop).toBeGreaterThan(shown.offsetTop + shown.clientHeight);
    const content = dialog.querySelector('mat-dialog-content');
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);
    expect(getComputedStyle(content).overflowY).toBe('auto');
    expect(content.scrollWidth).toBeLessThanOrEqual(content.clientWidth);
  });

  it('requires the user to select exactly four after switching from six, without silently hiding charts', () => {
    choose('2x2');
    expect(component.showCards.length).toBe(6);
    expect(fixture.nativeElement.textContent).toContain('Exactly 4 required');
    const apply = fixture.nativeElement.querySelector('mat-dialog-actions button:last-child');
    expect(apply.disabled).toBeTrue();
    component.save();
    expect(close).not.toHaveBeenCalled();
    hideOne();
    expect(apply.disabled).toBeTrue();
    hideOne();
    expect(apply.disabled).toBeFalse();
    component.selectHide(component.hideCards[0]);
    component.showSelected();
    expect(component.showCards.length).toBe(4);
    apply.click();
    expect(close.calls.mostRecent().args[0].layout).toBe('2x2');
  });

  it('requires exactly six when returning to 3x2 and rejects too few charts', () => {
    choose('2x2'); hideOne(); hideOne();
    choose('3x2');
    expect(component.canApply).toBeFalse();
    component.save();
    expect(close).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) {
      component.selectHide(component.hideCards[0]);
      component.showSelected();
    }
    fixture.detectChanges();
    expect(component.canApply).toBeTrue();
    component.save();
    expect(close.calls.mostRecent().args[0].layout).toBe('3x2');
  });

  it('drags charts within Shown and between lists while enforcing the exact count', () => {
    expect(component.dragDropEnabled).toBeTrue();
    const shown = { data: component.showCards }, hidden = { data: component.hideCards };
    const drop = (from: any, to: any, previousIndex: number, currentIndex: number) =>
      component.drop({ previousContainer: from, container: to, previousIndex, currentIndex } as any, to === shown);
    drop(shown, shown, 0, 2);
    expect(component.showCards.map(card => card.id)).toEqual(['chart-1', 'chart-2', 'chart-0', 'chart-3', 'chart-4', 'chart-5']);
    drop(shown, hidden, 2, 1);
    expect(component.canApply).toBeFalse();
    drop(hidden, shown, 0, 1);
    expect(component.canApply).toBeTrue();
    drop(hidden, shown, 0, 0); // A full layout must not accept another chart.
    expect(component.showCards.length).toBe(6);
    component.save();
    const result = close.calls.mostRecent().args[0];
    expect(result.order).toEqual(['chart-1', 'chart-6', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-0']);
    expect(result.visibility['chart-0']).toBeFalse();
    expect(result.visibility['chart-6']).toBeTrue();
    expect(data.cards.map((card: any) => card.id)).toEqual(Array.from({ length: 7 }, (_, i) => `chart-${i}`));
    expect(data.visibility).toEqual({ 'chart-6': false });
  });

  it('rejects fewer than four and cancels without mutating the supplied layout or selection', () => {
    choose('2x2'); hideOne(); hideOne(); hideOne();
    expect(component.canApply).toBeFalse();
    component.save();
    expect(close).not.toHaveBeenCalled();
    component.cancel();
    expect(close).toHaveBeenCalledWith();
    expect(data.layout).toBe('3x2');
    expect(data.visibility).toEqual({ 'chart-6': false });
  });
});

describe('Daily dashboard layout state', () => {
  let dashboard: DailyDashboardComponent;
  let preferences: BehaviorSubject<any>;
  let editor: LayoutEditService;
  let settings: any;
  let closed: Subject<any>;
  let dialog: any;
  let user: any;

  beforeEach(() => {
    preferences = new BehaviorSubject<any>(null);
    closed = new Subject();
    user = { getToken: () => 'test-token', hasPermissionLevel: () => true, user: new BehaviorSubject({ username: 'alice' }) };
    editor = new LayoutEditService(user);
    settings = {
      timeFormat$: of('12h'), dashboardPreferences$: preferences,
      setDailyDashboardChartOrder: jasmine.createSpy('set'),
      saveDailyDashboardChartOrder: jasmine.createSpy('save').and.returnValue(of({})),
    };
    dialog = { openDialogs: [], open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => closed, close: jasmine.createSpy('close') }) };
    dashboard = TestBed.runInInjectionContext(() => new DailyDashboardComponent(
      { ensureConnected() {}, status$: of('disconnected'), dashboardCache$: of({}) } as any,
      { getConfirmed: () => true } as any, {} as any, editor, settings, user, dialog, {} as any,
    ));
    spyOn(dashboard as any, 'scheduleChartDimensionUpdate');
    dashboard.ngOnInit();
  });
  afterEach(() => dashboard.ngOnDestroy());

  function visibility(count: number): Record<string, boolean> {
    return Object.fromEntries(dashboard.chartTiles.map((tile, index) => [tile.id, index < count]));
  }

  it('keeps the grid pending until the saved layout resolves', () => {
    const pending = new Subject<any>();
    const ref = { scope: 'user', id: 'small' };
    settings.getLayouts = () => pending;
    preferences.next(undefined);
    expect(dashboard.layoutReady).toBeFalse();
    preferences.next({ defaultDailyDashboardLayout: ref });
    expect(dashboard.layoutReady).toBeFalse();
    pending.next({ layouts: [{ ...ref, layout: { gridLayout: '2x2', chartVisibility: visibility(4) } }] });
    expect(dashboard.layoutReady).toBeTrue();
    expect(dashboard.visibleChartTiles.length).toBe(4);
  });

  it('defaults legacy layouts to 3x2 and restores 2x2 with exactly four charts', () => {
    expect(dashboard.gridLayout).toBe('3x2');
    expect(dashboard.visibleChartTiles.length).toBe(6);
    preferences.next({ dashboardLayouts: { experimentalDailyDashboard: { gridLayout: '2x2', chartVisibility: visibility(4) } } });
    expect(dashboard.gridLayout).toBe('2x2');
    expect(dashboard.visibleChartTiles.length).toBe(4);
    preferences.next({ dashboardLayouts: { experimentalDailyDashboard: { chartVisibility: visibility(6) } } });
    expect(dashboard.gridLayout).toBe('3x2');
    expect(dashboard.visibleChartTiles.length).toBe(6);
  });

  it('applies a valid selection, preserves its grid while reordering, and restores the full snapshot on discard', () => {
    const original = dashboard.visibleChartTiles.map(tile => tile.id);
    editor.toggle();
    dashboard.openChartVisibilityDialog();
    expect(dialog.open.calls.mostRecent().args[1].data.layout).toBe('3x2');
    closed.next({ layout: '2x2', visibility: visibility(4), order: [] });
    expect(dashboard.visibleChartTiles.length).toBe(4);
    expect(dashboard.gridLayout).toBe('2x2');
    dashboard.onChartDrop({ previousIndex: 0, currentIndex: 2 } as any);
    expect(settings.setDailyDashboardChartOrder).not.toHaveBeenCalled();
    (dashboard as any).revertLayoutChanges();
    expect(dashboard.gridLayout).toBe('3x2');
    expect(dashboard.visibleChartTiles.map(tile => tile.id)).toEqual(original);
    expect(dashboard.layoutEditing).toBeFalse();
  });

  it('applies and saves modal drag order with visibility, and restores both on discard', () => {
    const original = dashboard.chartTiles.map(tile => tile.id);
    const order = [...original].reverse();
    const selected = Object.fromEntries(order.map((id, index) => [id, index < 4]));
    editor.toggle();
    dashboard.openChartVisibilityDialog();
    expect(dialog.open.calls.mostRecent().args[1].data.dragDropEnabled).toBeTrue();
    closed.next({ layout: '2x2', visibility: selected, order });
    expect(dashboard.visibleChartTiles.map(tile => tile.id)).toEqual(order.slice(0, 4));
    expect(settings.setDailyDashboardChartOrder).not.toHaveBeenCalled();
    (dashboard as any).saveLayout().subscribe();
    expect(settings.saveDailyDashboardChartOrder.calls.mostRecent().args).toEqual([order, selected, '2x2']);
    editor.toggle();
    dashboard.openChartVisibilityDialog();
    closed.next({ layout: '2x2', visibility: selected, order: original });
    (dashboard as any).revertLayoutChanges();
    expect(dashboard.chartTiles.map(tile => tile.id)).toEqual(order);
    expect(dashboard.visibleChartTiles.map(tile => tile.id)).toEqual(order.slice(0, 4));
  });

  it('does not apply invalid chart counts or a cancelled dialog', () => {
    dashboard.openChartVisibilityDialog();
    closed.next({ layout: '2x2', visibility: visibility(5), order: [] });
    closed.next(undefined);
    expect(dashboard.gridLayout).toBe('3x2');
    expect(settings.setDailyDashboardChartOrder).not.toHaveBeenCalled();
  });

  it('saves the grid and visibility together and retains the draft if saving fails', () => {
    editor.toggle();
    dashboard.openChartVisibilityDialog();
    closed.next({ layout: '2x2', visibility: visibility(4), order: [] });
    settings.saveDailyDashboardChartOrder.and.returnValue(throwError(() => new Error('offline')));
    (dashboard as any).saveLayout().subscribe({ error() {} });
    expect(dashboard.gridLayout).toBe('2x2');
    expect(dashboard.layoutEditing).toBeTrue();
    expect(settings.saveDailyDashboardChartOrder.calls.mostRecent().args[2]).toBe('2x2');
    settings.saveDailyDashboardChartOrder.and.returnValue(of({}));
    (dashboard as any).saveLayout().subscribe();
    expect(dashboard.layoutEditing).toBeFalse();
  });

  it('repairs partial saved visibility and restores defaults on logout', () => {
    preferences.next({ dashboardLayouts: { experimentalDailyDashboard: { gridLayout: '2x2', chartVisibility: visibility(1) } } });
    expect(dashboard.visibleChartTiles.length).toBe(4);
    preferences.next(null);
    expect(dashboard.gridLayout).toBe('3x2');
    expect(dashboard.visibleChartTiles.length).toBe(6);
  });

  it('creates named layouts from the full current snapshot and restores the activated layout', () => {
    editor.toggle();
    dashboard.openCreateLayout();
    const data = dialog.open.calls.mostRecent().args[1].data;
    expect(data.layout.chartOrder.length).toBe(7);
    expect(Object.values(data.layout.chartVisibility).filter(Boolean).length).toBe(6);
    expect(data.systemAllowed).toBeTrue();
    const order = [...data.layout.chartOrder].reverse();
    const chartVisibility = Object.fromEntries(order.map((id: string, i: number) => [id, i < 4]));
    closed.next({ layout: { layout: { gridLayout: '2x2', chartOrder: order, chartVisibility } }, preferences: {} });
    expect(dashboard.visibleChartTiles.map(tile => tile.id)).toEqual(order.slice(0, 4));
    expect(dashboard.gridLayout).toBe('2x2');
    expect(dashboard.layoutEditing).toBeFalse();
  });

  it('restores the named default by scope and keeps a temporary selection local to the visit', () => {
    const working = { gridLayout: '3x2', chartVisibility: visibility(6) };
    const named = { gridLayout: '2x2', chartVisibility: visibility(4) };
    const saved = { defaultDailyDashboardLayout: { scope: 'system', id: 'a' },
      dashboardLayouts: { experimentalDailyDashboard: working } };
    settings.getLayouts = jasmine.createSpy().and.returnValue(of({ layouts: [
      { scope: 'user', id: 'a', layout: working }, { scope: 'system', id: 'a', layout: named }
    ] }));
    preferences.next(saved);
    expect(dashboard.gridLayout).toBe('2x2');
    editor.toggle();
    dashboard.openLoadLayout();
    closed.next({ layout: { layout: working }, preferences: saved });
    preferences.next({ ...saved, theme: 'dark' });
    expect(dashboard.gridLayout).toBe('3x2');
    expect(settings.getLayouts).toHaveBeenCalledTimes(1);
    user.user.next(null);
    user.user.next({ username: 'alice' });
    preferences.next(saved);
    expect(dashboard.gridLayout).toBe('2x2');
  });

  it('uses personal then system mobile defaults before normal Daily layouts', () => {
    const screen = { width: 390, height: 844 };
    spyOnProperty(window, 'screen').and.returnValue(screen as Screen);
    const mobile = { scope: 'user', id: 'phone' };
    const regular = { scope: 'system', id: 'desktop' };
    const small = { gridLayout: '2x2', chartVisibility: visibility(4) };
    const large = { gridLayout: '3x2', chartVisibility: visibility(6) };
    settings.getLayouts = jasmine.createSpy().and.returnValue(of({ layouts: [
      { ...mobile, layout: small }, { ...regular, layout: large }
    ] }));
    const defaults = { defaultDailyDashboardLayout: regular, defaultMobileDashboardLayouts: { daily: mobile } };
    preferences.next({ ...defaults, systemMobileLayouts: { daily: large } });
    expect(dashboard.gridLayout).toBe('2x2');
    screen.width = 1024;
    preferences.next({ ...defaults, systemMobileLayouts: { daily: small } });
    expect(dashboard.gridLayout).toBe('3x2');
    screen.width = 390;
    preferences.next({ defaultDailyDashboardLayout: regular, systemMobileLayouts: { daily: small } });
    expect(dashboard.gridLayout).toBe('2x2');
    preferences.next({ defaultDailyDashboardLayout: regular });
    expect(dashboard.gridLayout).toBe('3x2');
  });

  it('ignores a delayed default lookup after a new layout has been selected', () => {
    const pending = new Subject<any>();
    settings.getLayouts = () => pending;
    const ref = { scope: 'system', id: 'a' };
    preferences.next({ defaultDailyDashboardLayout: ref });
    editor.toggle();
    dashboard.openLoadLayout();
    closed.next({ layout: { layout: { gridLayout: '2x2', chartVisibility: visibility(4) } } });
    pending.next({ layouts: [{ ...ref, layout: { gridLayout: '3x2', chartVisibility: visibility(6) } }] });
    expect(dashboard.gridLayout).toBe('2x2');
  });

  it('falls back to the saved working layout when a named default is unavailable', () => {
    settings.getLayouts = jasmine.createSpy().and.returnValue(of({ layouts: [] }));
    preferences.next({ defaultDailyDashboardLayout: { scope: 'user', id: 'gone' },
      dashboardLayouts: { experimentalDailyDashboard: { gridLayout: '2x2', chartVisibility: visibility(4) } } });
    expect(dashboard.gridLayout).toBe('2x2');
  });

  it('warns of changed layouts, prevents duplicate dialogs, and preserves drafts when cancelled', () => {
    editor.toggle();
    dashboard.onChartDrop({ previousIndex: 0, currentIndex: 1 } as any);
    const draft = dashboard.chartTiles.map(tile => tile.id);
    dashboard.openLoadLayout();
    expect(dialog.open.calls.mostRecent().args[1].data.hasUnsavedChanges).toBeTrue();
    dashboard.openLoadLayout();
    dashboard.openCreateLayout();
    expect(dialog.open).toHaveBeenCalledTimes(1);
    closed.next(undefined);
    expect(dashboard.layoutEditing).toBeTrue();
    expect(dashboard.chartTiles.map(tile => tile.id)).toEqual(draft);
  });

  it('keeps the save prompt exclusive and restores the layout through the shared discard flow', () => {
    const original = dashboard.chartTiles.map(tile => tile.id);
    editor.toggle();
    dashboard.onChartDrop({ previousIndex: 0, currentIndex: 1 } as any);
    editor.toggle();
    dashboard.openCreateLayout();
    dashboard.openLoadLayout();
    editor.toggle();
    expect(dialog.open).toHaveBeenCalledTimes(1);

    closed.next('discard');
    closed.complete();
    expect(dashboard.chartTiles.map(tile => tile.id)).toEqual(original);
    expect(dashboard.layoutEditing).toBeFalse();
  });

  it('requires permission and closes named dialogs when the account changes', () => {
    editor.toggle();
    user.hasPermissionLevel = () => false;
    dashboard.openCreateLayout();
    expect(dialog.open).not.toHaveBeenCalled();
    user.hasPermissionLevel = () => true;
    dashboard.openLoadLayout();
    const ref = dialog.open.calls.mostRecent().returnValue;
    user.user.next(null);
    expect(ref.close).toHaveBeenCalled();
    expect(dashboard.layoutEditing).toBeFalse();
  });
});
