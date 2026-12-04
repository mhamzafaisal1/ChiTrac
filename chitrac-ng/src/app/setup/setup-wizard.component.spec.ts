import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { SetupWizardComponent } from './setup-wizard.component';

const template = { id: 42, name: 'Washer', active: true };

function response(status: number, payload: object): Promise<Response> {
  return Promise.resolve({ status, ok: status < 300, json: () => Promise.resolve(payload) } as Response);
}

describe('SetupWizardComponent', () => {
  let fixture: ComponentFixture<SetupWizardComponent>;
  let fetchSpy: jasmine.Spy;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [SetupWizardComponent],
      providers: [{ provide: MatDialog, useValue: {} }],
    });
    fixture = TestBed.createComponent(SetupWizardComponent);
    fetchSpy = spyOn(window, 'fetch');
  });

  function root(): HTMLElement { return fixture.nativeElement as HTMLElement; }

  function open(): void {
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
  }

  function click(label: string): void {
    const button = Array.from(root().querySelectorAll('button')).find(row => row.textContent.trim() === label);
    expect(button?.disabled).toBeFalse();
    button?.click();
    tick();
    fixture.detectChanges();
  }

  it('keeps step defaults in memory across Back and writes only the confirmed draft', fakeAsync(() => {
    fetchSpy.and.callFake((url: string) => url.endsWith('/open')
      ? response(200, { templates: { machine: [template] }, roles: ['Root'], configured: ['item', 'operator', 'shift', 'user'], pending: false })
      : response(202, { state: 'restarting' }));
    const accepted = jasmine.createSpy('accepted');
    fixture.componentInstance.accepted.subscribe(accepted);

    open();
    expect(root().querySelector('h1')?.textContent).toContain('Machines');
    click('Load defaults');
    expect(root().textContent).toContain('Washer');
    click('Next');
    expect(root().textContent).toContain('already has items configured');
    click('Back');
    expect(root().textContent).toContain('Washer');
    for (let index = 0; index < 4; index++) click('Next');
    click('Review');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    click('Save and restart');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [url, init] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(url).toBe('/api/init/wizard/apply');
    expect(JSON.parse(String(init.body)).draft.machine).toEqual([template]);
    expect(accepted).toHaveBeenCalledOnceWith('restarting');
    tick(20);
  }));

  it('shows safe default-user markers and uses the usual limits for custom passwords', fakeAsync(() => {
    const user = { username: 'root', role: 'Root', active: true, usesDefaultPassword: true };
    fetchSpy.and.callFake(() => response(200, {
      templates: { user: [user] }, roles: ['Root'], configured: ['machine', 'item', 'operator', 'shift'], pending: false,
    }));
    open();
    for (let index = 0; index < 4; index++) click('Next');
    click('Load defaults');
    expect(root().textContent).toContain('Uses default password');
    const edit = root().querySelector<HTMLButtonElement>('[aria-label="Edit root"]')!;
    edit.click();
    fixture.detectChanges();
    tick();
    expect(root().querySelector('input[name="password"]')).toBeNull();
    root().querySelector<HTMLInputElement>('input[name="usesDefaultPassword"]')!.click();
    fixture.detectChanges();
    const password = root().querySelector<HTMLInputElement>('input[name="password"]')!;
    expect(password.minLength).toBe(6);
    expect(password.maxLength).toBe(64);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    tick(20);
  }));

  it('opens a confirmed plan in Review and retries it without a new draft', fakeAsync(() => {
    fetchSpy.and.callFake((url: string) => url.endsWith('/open')
      ? response(200, { configured: ['item', 'operator', 'shift'], planCounts: { machine: 1, user: 3 }, templates: {}, roles: ['Root'], pending: true })
      : response(202, { state: 'restarting' }));
    open();
    expect(root().querySelector('h1')?.textContent).toContain('Review configuration');
    expect(root().textContent).toContain('3 confirmed');
    click('Retry save and restart');
    const [, init] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ resume: true });
  }));
});
