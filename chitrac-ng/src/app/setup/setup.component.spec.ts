import { provideHttpClient } from '@angular/common/http';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed, discardPeriodicTasks, fakeAsync, flush, tick } from '@angular/core/testing';
import { INITIAL_SETUP_MODE, SETUP_RETRY_INTERVAL_MS, SetupComponent } from './setup.component';

const RETRY_MS = 100;

function reply(status: number, body: unknown): Promise<Response> {
  return Promise.resolve({ status, ok: status >= 200 && status < 300, json: () => Promise.resolve(body) } as Response);
}
const normal = () => reply(404, { code: 'INIT_MODE_UNAVAILABLE' });
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
type FetchResult = () => Promise<Response>;

describe('SetupComponent', () => {
  let fetchSpy: jasmine.Spy;
  let display: { width: number; height: number };

  function create(initialMode: 'setup' | 'unavailable' | 'restarting') {
    TestBed.configureTestingModule({
      imports: [SetupComponent],
      providers: [
        provideHttpClient(), provideNoopAnimations(), provideRouter([]),
        { provide: INITIAL_SETUP_MODE, useValue: initialMode },
        { provide: SETUP_RETRY_INTERVAL_MS, useValue: RETRY_MS }
      ]
    });
    const fixture: ComponentFixture<SetupComponent> = TestBed.createComponent(SetupComponent);
    const reload = spyOn(fixture.componentInstance as any, 'reload');
    fixture.detectChanges();
    return { fixture, reload, text: () => (fixture.nativeElement as HTMLElement).textContent ?? '' };
  }

  /** Answers each fetch call in order; responses are created only when fetch is called. */
  function respondInOrder(...results: FetchResult[]): void {
    const queue = [...results];
    fetchSpy.and.callFake(() => {
      const next = queue.length > 1 ? queue.shift()! : queue[0];
      return next();
    });
  }

  beforeEach(() => {
    display = { width: 1280, height: 800 };
    spyOnProperty(window, 'screen').and.returnValue(display as Screen);
    fetchSpy = spyOn(window, 'fetch');
  });

  it('blocks both setup paths on phones in either orientation and allows a 600px tablet', () => {
    Object.assign(display, { width: 390, height: 844 });
    const { fixture, text } = create('setup');
    for (const [width, height] of [[390, 844], [844, 390], [1024, 599]]) {
      Object.assign(display, { width, height });
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(text()).toContain('Please use a tablet or computer to set up ChiTrac.');
      expect(fixture.nativeElement.querySelector('.home-tile, app-setup-wizard')).toBeNull();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    display.height = 600;
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.home-tile').length).toBe(2);
  });

  it('keeps recovery visible on a phone and blocks setup when the server returns', fakeAsync(() => {
    display.width = 390;
    respondInOrder(() => reply(200, { state: 'setup' }));
    const { fixture, text } = create('unavailable');
    expect(text()).toContain('Checking again automatically');
    tick(RETRY_MS);
    fixture.detectChanges();
    expect(text()).toContain('Setup mode is unavailable on mobile phones');
    expect(fixture.nativeElement.querySelector('.home-tile')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  }));

  function openWizard(configured: string[]) {
    respondInOrder(() => reply(200, {
      configured, roles: ['Root'], templates: {}, existing: {}, pending: false
    }));
    const { fixture } = create('setup');
    const host: HTMLElement = fixture.nativeElement;
    host.style.maxHeight = '400px';
    const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
    const click = (selector: string) => {
      button(selector).click();
      fixture.detectChanges();
      tick(20);
      fixture.detectChanges();
    };
    click('.home-tile');
    return { host, button, click };
  }

  const back = '.step-navigation button:first-child';
  const next = '.step-navigation button:last-child';

  it('allows scrolling to the bottom of every setup step on short screens', fakeAsync(() => {
    const { host, click } = openWizard(['machine', 'item', 'operator', 'shift', 'user']);
    for (const step of ['Machines', 'Items', 'Operators', 'Shifts', 'Users', 'Review']) {
      expect(host.querySelector('[aria-current="step"]')?.textContent).toContain(step);
      host.scrollTop = host.scrollHeight;
      expect(host.scrollTop).withContext(step).toBeGreaterThan(0);
      expect(host.scrollTop + host.clientHeight).withContext(step).toBeCloseTo(host.scrollHeight, 0);
      if (step !== 'Review') click(next);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  }));

  it('scrolls to the shift actions and protects unsaved changes when going Back', fakeAsync(() => {
    const { host, button, click } = openWizard(['machine', 'item', 'operator']);
    const add = '.shift-actions button:nth-child(2)';
    for (let i = 0; i < 3; i++) click(next);
    click(add);
    expect(getComputedStyle(host).overflowY).toBe('auto');
    host.scrollTop = host.scrollHeight;
    expect(host.scrollTop).toBeGreaterThan(0);
    const save = button('.form-actions-row button:last-child').getBoundingClientRect();
    expect(save.bottom).toBeLessThanOrEqual(host.getBoundingClientRect().bottom + 1);
    expect(save.top).toBeGreaterThanOrEqual(host.getBoundingClientRect().top);
    expect(button(back).disabled).toBeFalse();
    expect(button(next).disabled).toBeTrue();

    const confirm = spyOn(window, 'confirm').and.returnValues(false, true);
    const input = host.querySelector<HTMLInputElement>('app-shift-crud input')!;
    input.value = 'Early';
    input.dispatchEvent(new Event('input'));
    click(back);
    expect(confirm).toHaveBeenCalledWith('Discard unsaved shift changes?');
    expect(host.querySelector<HTMLInputElement>('app-shift-crud input')?.value).toBe('Early');
    click(back);
    expect(host.querySelector('operator-grid')).not.toBeNull();
    expect(button(next).disabled).toBeFalse();
    click(next);
    click(add);
    click(back);
    expect(host.querySelector('operator-grid')).not.toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  }));

  it('preserves an open wizard but prevents interaction on a smaller screen', fakeAsync(() => {
    respondInOrder(() => reply(200, {
      configured: [], roles: ['Root'], templates: {}, existing: {}, pending: false
    }));
    const { fixture } = create('setup');
    fixture.nativeElement.querySelector('.home-tile').click();
    fixture.detectChanges();
    tick();
    const wizard = fixture.nativeElement.querySelector('app-setup-wizard') as HTMLElement;
    display.width = 390;
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(wizard.inert).toBeTrue();
    expect(wizard.style.display).toBe('none');
    display.width = 768;
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-setup-wizard')).toBe(wizard);
    expect(wizard.inert).toBeFalse();
    expect(wizard.style.display).toBe('');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  }));

  it('keeps checking an unreachable server and opens ChiTrac once it answers', fakeAsync(() => {
    respondInOrder(offline, offline, normal);
    const { reload, text } = create('unavailable');
    expect(text()).toContain('Checking again automatically');

    tick(RETRY_MS * 2);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();

    tick(RETRY_MS);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledTimes(1);
  }));

  it('shows the setup page when a retry finds the server in setup mode', fakeAsync(() => {
    respondInOrder(offline, () => reply(200, { state: 'setup' }));
    const { fixture, reload, text } = create('unavailable');

    tick(RETRY_MS * 2);
    fixture.detectChanges();
    expect(reload).not.toHaveBeenCalled();
    expect(text()).toContain('needs to be initialized');
    const tiles = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.home-tile'));
    expect(tiles.map(tile => tile.querySelector('.tile-label')?.textContent)).toEqual(['Configure Manually', 'Load Defaults']);
    expect(tiles.every(tile => !tile.disabled)).toBeTrue();
    expect(text()).not.toContain('Login');

    tick(RETRY_MS * 5);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  }));

  it('stops checking after the page is closed', fakeAsync(() => {
    fetchSpy.and.callFake(offline);
    const { fixture } = create('unavailable');
    tick(RETRY_MS * 2);
    fixture.destroy();
    const calls = fetchSpy.calls.count();
    tick(RETRY_MS * 5);
    expect(fetchSpy.calls.count()).toBe(calls);
  }));

  it('opens the wizard after loading defaults when a site user is still needed', fakeAsync(() => {
    respondInOrder(() => reply(200, { state: 'setup' }), () => reply(200, {
      configured: ['machine', 'item', 'operator', 'shift'], roles: ['Root', 'User'],
      templates: {}, existing: {}, pending: false,
    }));
    const { fixture, reload } = create('setup');
    (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.home-tile')[1].click();
    tick();
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
    expect(fetchSpy.calls.mostRecent().args[0]).toBe('/api/init/wizard/open');
    expect(fixture.nativeElement.querySelector('app-setup-wizard')).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
  }));

  it('loads defaults, waits through the restart and opens ChiTrac', fakeAsync(() => {
    respondInOrder(() => reply(202, { state: 'restarting' }), offline, normal);
    const { fixture, reload, text } = create('setup');

    (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.home-tile')[1].click();
    tick();
    fixture.detectChanges();
    expect(text()).toContain('Waiting for ChiTrac to restart');
    const [url, options] = fetchSpy.calls.first().args as [string, RequestInit];
    expect(url).toBe('/api/init/defaults');
    expect(options.method).toBe('POST');

    tick(2000);
    expect(reload).toHaveBeenCalledTimes(1);
    flush();
  }));

  it('falls back to automatic retries when the restart takes too long', fakeAsync(() => {
    fetchSpy.and.callFake(offline);
    const { fixture, reload, text } = create('restarting');

    tick(61000);
    fixture.detectChanges();
    expect(text()).toContain('taking longer than expected');
    expect(text()).toContain('Checking again automatically');

    fetchSpy.and.callFake(normal);
    tick(RETRY_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    discardPeriodicTasks();
  }));

  it('Check now opens ChiTrac right away when the server is back', fakeAsync(() => {
    respondInOrder(normal);
    const { fixture, reload } = create('unavailable');

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.setup-status button')!.click();
    tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    fixture.destroy();
    flush();
  }));

  it('Check now keeps the retry screen when the server is still down', fakeAsync(() => {
    respondInOrder(offline);
    const { fixture, reload, text } = create('unavailable');

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.setup-status button')!.click();
    tick();
    fixture.detectChanges();
    expect(reload).not.toHaveBeenCalled();
    expect(text()).toContain('still unreachable');
    expect(text()).toContain('Checking again automatically');

    respondInOrder(normal);
    tick(RETRY_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    fixture.destroy();
    flush();
  }));
});
