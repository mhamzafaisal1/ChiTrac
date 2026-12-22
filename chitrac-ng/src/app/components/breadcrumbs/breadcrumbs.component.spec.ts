import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { routes } from '../../app.routes';
import { resolveNavigation } from '../../services/navigation-menu';
import { UserService } from '../../user.service';
import { BreadcrumbsComponent } from './breadcrumbs.component';

@Component({ template: '' })
class PageStub {}

describe('Breadcrumb navigation', () => {
  let fixture: ComponentFixture<BreadcrumbsComponent>;
  let user: BehaviorSubject<any>;
  let router: Router;

  beforeEach(() => {
    user = new BehaviorSubject({ username: 'admin', level: 0 });
    TestBed.configureTestingModule({
      imports: [BreadcrumbsComponent],
      providers: [
        provideRouter(routes.map(({ path, data, redirectTo, pathMatch }) => redirectTo !== undefined
          ? { path, redirectTo, pathMatch } : { path, data, component: PageStub })),
        { provide: UserService, useValue: {
          user, hasPermissionLevel: (level: number) => user.value.level <= level
        } }
      ]
    });
    router = TestBed.inject(Router);
    fixture = TestBed.createComponent(BreadcrumbsComponent);
    fixture.detectChanges();
  });

  async function visit(url: string) {
    await router.navigateByUrl(url);
    fixture.detectChanges();
    return fixture.componentInstance.items().map(item => item.label);
  }

  function links(): string[] {
    return Array.from(fixture.nativeElement.querySelectorAll('a'), (a: HTMLAnchorElement) => a.getAttribute('href')!);
  }

  it('displays Home once and updates when just the menu query changes', async () => {
    for (const url of ['/ng/home', '/ng/home?menu=main', '/ng/home?menu=invalid']) {
      expect(await visit(url)).toEqual(['Home']);
      expect(links()).toEqual([]);
    }
    expect(await visit('/ng/home?menu=reports')).toEqual(['Home', 'Reports']);
    expect(links()).toEqual(['/ng/home']);
    expect(await visit('/ng/home?menu=dashboards')).toEqual(['Home', 'Dashboards']);
    expect(await visit('/ng/home?menu=experimental')).toEqual(['Home', 'Dashboards', 'Experimental']);
    expect(await visit('/ng/home?menu=settings')).toEqual(['Home', 'Settings']);
    user.next(null);
    fixture.detectChanges();
    expect(links()).toEqual([]);
    expect(fixture.componentInstance.items().length).toBe(1);
  });

  it('uses canonical parents for shortcuts, bookmarks, aliases and redirects', async () => {
    expect(await visit('/ng/reports/operator-report?shift=2#summary')).toEqual(['Home', 'Reports', 'Operator Report']);
    expect(links()).toEqual(['/ng/home', '/ng/home?menu=reports']);
    expect(fixture.nativeElement.querySelector('[aria-current="page"]').textContent).toBe('Operator Report');
    expect(fixture.nativeElement.querySelectorAll('.separator[aria-hidden="true"]').length).toBe(2);
    expect(await visit('/ng/machineAnalytics')).toEqual(['Home', 'Dashboards', 'Machine']);
    expect(await visit('/ng/daily-analytics-split')).toEqual(['Home', 'Dashboards', 'Daily']);
    expect(await visit('/ng/cascade-status')).toEqual(['Home', 'Dashboards', 'Cascade (MQTT)']);
    expect(links()).toEqual(['/ng/home', '/ng/home?menu=dashboards']);
    expect(await visit('/ng/unknown')).toEqual(['Home', 'Page Not Found']);
  });

  it('links the nested user form to the accessible settings and users pages', async () => {
    expect(await visit('/ng/settings/root/users/register')).toEqual(['Home', 'Settings', 'Users', 'Register User']);
    expect(links()).toEqual(['/ng/home', '/ng/settings', '/ng/settings/root/users']);
    user.next({ username: 'restricted', level: 7 });
    fixture.detectChanges();
    expect(links()).toEqual(['/ng/home', '/ng/settings']);
  });

  it('keeps the selection menu and hides all active and retired displays', async () => {
    expect(await visit('/ng/home?menu=productionScreens')).toEqual(['Home', 'Production Screens']);
    for (const route of routes.filter(r => r.data?.['previousScreen'] || ['ng/production-screen', 'ng/experimental/spf'].includes(r.path!))) {
      expect(await visit('/' + route.path!.replace(':line', '2'))).withContext(route.path!).toEqual([]);
      expect(fixture.nativeElement.querySelector('nav')).toBeNull();
    }
  });

  it('covers every non-redirect route in the application catalogue', () => {
    for (const route of routes.filter(r => r.redirectTo === undefined && !r.data?.['productionScreen'])) {
      const location = resolveNavigation({ routeConfig: route, data: route.data ?? {}, queryParamMap: convertToParamMap({}) } as ActivatedRouteSnapshot);
      expect(!!location.entry || !!location.child || location.menu !== 'main' || route.path === 'ng/home')
        .withContext(route.path!).toBeTrue();
    }
  });
});
