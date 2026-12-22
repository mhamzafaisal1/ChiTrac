import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationCancel, NavigationEnd, NavigationStart, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { PageScrollDirective } from './page-scroll.directive';

@Component({
  imports: [PageScrollDirective],
  template: '<div appPageScroll style="height:100px;overflow:auto"><div style="height:900px"></div></div>',
})
class ScrollHost {}

describe('PageScrollDirective', () => {
  function setup() {
    const events = new Subject<NavigationStart | NavigationEnd | NavigationCancel>();
    TestBed.configureTestingModule({
      providers: [{ provide: Router, useValue: { events, lastSuccessfulNavigation: { id: 1 } } }],
    });
    const fixture = TestBed.createComponent(ScrollHost);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement.firstElementChild;
    page.scrollTop = 172;
    function navigate(id: number, url: string, restoredId?: number) {
      events.next(restoredId === undefined ? new NavigationStart(id, url)
        : new NavigationStart(id, url, 'popstate', { navigationId: restoredId }));
      events.next(new NavigationEnd(id, url, url));
      fixture.detectChanges();
    }
    return { page, events, navigate };
  }

  it('starts a new menu or page at the top, including repeat visits', () => {
    const { page, navigate } = setup();
    navigate(2, '/ng/home?menu=dashboards');
    expect(page.scrollTop).toBe(0);
    page.scrollTop = 337;
    navigate(3, '/ng/visual-ops');
    expect(page.scrollTop).toBe(0);
    page.scrollTop = 120;
    navigate(4, '/ng/home?menu=dashboards');
    expect(page.scrollTop).toBe(0);
  });

  it('restores each history entry on Back and Forward', () => {
    const { page, navigate } = setup();
    navigate(2, '/ng/settings');
    page.scrollTop = 250;
    navigate(3, '/ng/home', 1);
    expect(page.scrollTop).toBe(172);
    navigate(4, '/ng/settings', 2);
    expect(page.scrollTop).toBe(250);
  });

  it('leaves the current page alone when navigation is canceled', () => {
    const { page, events } = setup();
    events.next(new NavigationStart(2, '/ng/settings'));
    events.next(new NavigationCancel(2, '/ng/settings', 'guard'));
    TestBed.tick();
    expect(page.scrollTop).toBe(172);
  });
});
