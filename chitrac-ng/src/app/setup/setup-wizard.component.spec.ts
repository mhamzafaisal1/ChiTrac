import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { SetupWizardComponent } from './setup-wizard.component';

const template = { id: 10042, name: 'Washer', active: true, lanes: [1], stations: [1] };

function response(status: number, payload: object): Promise<Response> {
  return Promise.resolve({ status, ok: status < 300, json: () => Promise.resolve(payload) } as Response);
}

describe('SetupWizardComponent', () => {
  let fixture: ComponentFixture<SetupWizardComponent>;
  let fetchSpy: jasmine.Spy;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [SetupWizardComponent],
      providers: [provideHttpClient(), provideNoopAnimations(), provideRouter([])],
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

  function findButton(label: string): HTMLButtonElement | undefined {
    return Array.from(root().querySelectorAll('button')).find(row => {
      const text = row.querySelector('.mdc-button__label') ?? row;
      return text.textContent.trim() === label;
    });
  }

  function click(label: string): void {
    const button = findButton(label);
    expect(button?.disabled).toBeFalse();
    button?.click();
    tick();
    fixture.detectChanges();
  }

  it('allows direct returns through the furthest visited step while prerequisites are valid', fakeAsync(() => {
    fetchSpy.and.callFake(() => response(200, {
      templates: { machine: [template] }, configured: ['item', 'operator'], roles: [], pending: false
    }));
    open();
    click('Load Defaults');
    expect(findButton('Items')?.disabled).toBeTrue();
    for (let i = 0; i < 3; i++) click('Next');
    click('Machines');
    expect(root().textContent).toContain('Washer');
    expect(findButton('Users')?.disabled).toBeTrue();
    expect(findButton('Review')?.disabled).toBeTrue();
    const draft = fixture.componentInstance['machineDraft'];
    draft.remove(draft.read()[0]);
    fixture.detectChanges();
    expect(findButton('Shifts')?.disabled).toBeTrue();
    click('Load Defaults');
    click('Shifts');
    click('Items');
    click('Operators');
    click('Shifts');
    expect(root().querySelector('h1')?.textContent).toContain('Shifts');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    tick(20);
  }));

  it('keeps step defaults in memory across Back and writes only the confirmed draft', fakeAsync(() => {
    fetchSpy.and.callFake((url: string) => url.endsWith('/open')
      ? response(200, { templates: { machine: [template] }, roles: ['Root'], configured: ['item', 'operator', 'shift', 'user'], pending: false })
      : response(202, { state: 'restarting' }));
    const accepted = jasmine.createSpy('accepted');
    fixture.componentInstance.accepted.subscribe(accepted);

    open();
    expect(root().querySelector('h1')?.textContent).toContain('Machines');
    const toolbar = root().querySelector('.wizard-toolbar')!;
    expect(toolbar.contains(findButton('Back')!)).toBeTrue();
    expect(toolbar.contains(findButton('Next')!)).toBeTrue();
    const progress = root().querySelector('nav[aria-label="Setup progress"]')!;
    expect(toolbar.nextElementSibling?.contains(progress)).toBeTrue();
    expect(progress.querySelectorAll('li').length).toBe(6);
    expect(progress.querySelector('[aria-current="step"]')?.textContent).toContain('Machines');
    expect(findButton('Next')?.disabled).toBeTrue();
    expect(root().querySelector('.cud-buttons button')).toBe(findButton('Load Defaults'));
    click('Load Defaults');
    expect(findButton('Load Defaults')?.disabled).toBeTrue();
    expect(root().textContent).toContain('Washer');
    click('Next');
    expect(root().textContent).toContain('already has items configured');
    expect(progress.querySelector('[aria-current="step"]')?.textContent).toContain('Items');
    expect(progress.querySelector('li.complete')?.textContent).toContain('Machines');
    click('Back');
    expect(root().textContent).toContain('Washer');
    for (let index = 0; index < 4; index++) click('Next');
    click('Review');
    expect(progress.querySelector('[aria-current="step"]')?.textContent).toContain('Review');
    expect(toolbar.contains(findButton('Save and restart')!)).toBeFalse();
    expect(root().querySelector('.review-panel')?.contains(findButton('Save and restart')!)).toBeTrue();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    click('Save and restart');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [url, init] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(url).toBe('/api/init/wizard/apply');
    expect(JSON.parse(String(init.body)).draft.machine).toEqual([template]);
    expect(accepted).toHaveBeenCalledOnceWith('restarting');
    tick(20);
  }));

  it('shows populated steps read-only and starts a missing Users step blank', fakeAsync(() => {
    const user = { username: 'site-user', role: 'User', active: true, password: 'site-password' };
    fetchSpy.and.callFake((url: string) => url.endsWith('/open')
      ? response(200, {
        configured: ['machine', 'item', 'operator', 'shift'], roles: ['Root', 'User'], pending: false,
        templates: {},
        existing: {
          machine: [template],
          item: [{ id: 1, name: 'Site item', active: true }],
          operator: [{ id: 100001, name: 'Site operator', active: true }],
          shift: [{ id: 1, name: 'Site shift', active: true, activeDays: [1], breaks: [],
            startTime: { hour: 8, minute: 0 }, endTime: { hour: 16, minute: 0 } }],
        }
      })
      : response(202, { state: 'restarting' }));

    open();
    for (const name of ['Washer', 'Site item', 'Site operator', 'Site shift']) {
      expect(root().textContent).toContain(name);
      expect(findButton('Load Defaults')?.disabled).toBeTrue();
      click('Next');
    }
    expect(root().textContent).toContain('No users found.');
    expect(findButton('Review')?.disabled).toBeTrue();
    expect(findButton('Load Defaults')).toBeUndefined();
    click('New User');
    const dialog = document.querySelector('mat-dialog-container')!;
    const fill = (field: string, value: string) => {
      const input = dialog.querySelector<HTMLInputElement>('input[formcontrolname="' + field + '"]')!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    fill('username', user.username);
    fill('password', user.password);
    fill('confirmPassword', user.password);
    expect(dialog.querySelector<HTMLInputElement>('input[formcontrolname="password"]')!.maxLength).toBe(64);
    expect(dialog.querySelector('mat-select')?.textContent).toContain('User');
    dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    tick();
    fixture.detectChanges();
    click('Review');
    click('Save and restart');
    const [, init] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(JSON.parse(String(init.body)).draft).toEqual({
      machine: [], item: [], operator: [], shift: [], user: [{ ...user, email: '' }],
    });
    tick(20);
  }));

  it('opens a confirmed plan in Review and retries it without a new draft', fakeAsync(() => {
    fetchSpy.and.callFake((url: string) => url.endsWith('/open')
      ? response(200, { configured: ['item', 'operator', 'shift'], planCounts: { machine: 1, user: 3 }, templates: {}, roles: ['Root'], pending: true })
      : response(202, { state: 'restarting' }));
    open();
    expect(root().querySelector('h1')?.textContent).toContain('Review configuration');
    expect(root().textContent).toContain('3 confirmed');
    expect(findButton('Machines')?.disabled).toBeTrue();
    click('Retry save and restart');
    const [, init] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ resume: true });
  }));
});
