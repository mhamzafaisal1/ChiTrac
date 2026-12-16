import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { Subject } from 'rxjs';
import { SettingsService } from '../services/settings.service';
import { TableLayoutSession } from './table-layout-session';

for (const dashboard of ['machine', 'operator'] as const) {
  describe(dashboard + ' dashboard layouts', () => {
    const base = '/api/preferences/' + dashboard + '-layouts';
    const field = dashboard === 'machine' ? 'defaultMachineDashboardLayout' : 'defaultOperatorDashboardLayout';
    const reference = { scope: 'system' as const, id: 'line' };
    const layout = {
      tableColumnOrder: ['OEE', 'Status'], tableColumnVisibility: { PPH: false },
      summaryCardOrder: ['Total Count', 'Running'], summaryCardVisibility: { Running: false }
    };
    const entry = { ...reference, layout, name: 'Line' };
    const preferences = { userId: 'alice', [field]: reference };
    let settings: SettingsService;
    let http: HttpTestingController;
    let session: TableLayoutSession;
    let destroyed: Subject<void>;
    let closed: Subject<unknown>;
    let editing: boolean;
    let apply: jasmine.Spy;
    let working: jasmine.Spy;
    let open: jasmine.Spy;
    let allowed: boolean;

    beforeEach(() => {
      TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
      settings = TestBed.inject(SettingsService);
      http = TestBed.inject(HttpTestingController);
      destroyed = new Subject();
      closed = new Subject();
      editing = false;
      allowed = true;
      apply = jasmine.createSpy();
      working = jasmine.createSpy();
      open = jasmine.createSpy().and.returnValue({ afterClosed: () => closed, close: () => closed.complete() });
      session = new TableLayoutSession(dashboard, settings,
        { getToken: () => 'test', hasPermissionLevel: (level: number) => allowed && level === 7 } as any,
        { markEditsMade() {}, setEditing: (value: boolean) => editing = value } as any,
        { open } as any, destroyed, () => editing, apply);
      session.workingPreferences().subscribe(working);
      working.calls.reset();
    });

    afterEach(() => { destroyed.next(); http.verify(); });

    function refresh() {
      settings.loadUserPreferences().subscribe();
      http.expectOne('/api/preferences/user').flush(preferences);
    }

    it('restores the explicit default and ignores late responses during edits', () => {
      refresh();
      http.expectOne(base).flush({ layouts: [entry] });
      expect(apply).toHaveBeenCalledOnceWith(layout);
      refresh();
      editing = true;
      http.expectOne(base).flush({ layouts: [entry] });
      expect(apply).toHaveBeenCalledTimes(1);
      expect(working).not.toHaveBeenCalled();
    });

    it('falls back to working preferences for a missing default or network failure', () => {
      refresh();
      http.expectOne(base).flush({ layouts: [] });
      refresh();
      http.expectOne(base).flush({}, { status: 503, statusText: 'Offline' });
      expect(working).toHaveBeenCalledTimes(2);
      expect(apply).not.toHaveBeenCalled();
    });

    it('protects drafts, applies a temporary selection and keeps it across settings refreshes', () => {
      refresh();
      http.expectOne(base).flush({ layouts: [] });
      editing = true;
      session.begin();
      session.markChanged();
      session.open();
      expect(open.calls.mostRecent().args[1].data).toEqual({ dashboard, hasUnsavedChanges: true });
      settings.loadLayout(dashboard, reference).subscribe();
      const request = http.expectOne(base + '/load');
      expect(request.request.body).toEqual({ ...reference, setAsDefault: false });
      request.flush({ layout: entry, preferences });
      closed.next({ layout: entry, preferences });
      refresh();
      expect(editing).toBeFalse();
      expect(apply).toHaveBeenCalledOnceWith(layout);
      expect(working).toHaveBeenCalledTimes(1);
    });

    it('creates a complete shared snapshot and sends an explicit default choice', () => {
      editing = true;
      session.open(layout);
      expect(open.calls.mostRecent().args[1].data).toEqual({ dashboard, layout, systemAllowed: true });
      settings.createLayout(dashboard, 'system', 'Line', layout, true).subscribe();
      const request = http.expectOne(base + '/system');
      expect(request.request.body).toEqual({ layout, name: 'Line', setAsDefault: true });
      request.flush({ layout: entry, preferences });
      closed.next({ layout: entry, preferences });
      expect(apply).toHaveBeenCalledOnceWith(layout);
      expect(editing).toBeFalse();
    });

    it('keeps restricted users on the working layout', () => {
      allowed = false;
      refresh();
      editing = true;
      session.open(layout);
      expect(open).not.toHaveBeenCalled();
      expect(working).toHaveBeenCalledWith(preferences);
    });
  });
}
