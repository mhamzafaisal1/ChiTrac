import { Component } from '@angular/core';
import { Location } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { HomeComponent } from './home.component';
import { ConfigurationService } from '../configuration.service';
import { ShiftService } from '../services/shift.service';
import { User, UserService } from '../user.service';
import { NavigationActionsService } from '../services/navigation-actions.service';
import { ProductionScreenLayoutsService } from '../services/production-screen-layouts.service';
import { UserLoginComponent } from '../user-login/user-login.component';
import { PasswordResetComponent } from '../password-reset/password-reset.component';
import { routes } from '../app.routes';

@Component({standalone:true,template:''}) class ReturnTarget {}

describe('Home login gate and DMC menu grid', () => {
  let users: BehaviorSubject<User | null>, library: BehaviorSubject<any>;
  let completed: Subject<void>, closed: Subject<void>, dialog: any, ref: any;
  const admin: User = {username:'admin',permissions:{level:0}};
  beforeEach(() => {
    users = new BehaviorSubject<User | null>(null);
    library = new BehaviorSubject({systemLayouts:[{scope:'system',id:'a'.repeat(64),name:'Line A'}],userLayouts:[{scope:'user',id:'a'.repeat(64),name:'Line A'}],loading:false,error:''});
    completed=new Subject(); closed=new Subject();
    ref={componentInstance:{closeModal:completed},close:jasmine.createSpy('close').and.callFake(()=>closed.next()),afterClosed:()=>closed};
    dialog={open:jasmine.createSpy('open').and.returnValue(ref)};
    TestBed.configureTestingModule({imports:[HomeComponent],providers:[provideNoopAnimations(),provideRouter([
      {path:'ng/home',component:HomeComponent},
      routes.find(route=>route.path==='ng/login')!,routes.find(route=>route.path==='ng/reset-password')!,
      {path:'ng/return-target',component:ReturnTarget},
      {path:'ng/production-screen',component:ReturnTarget},
    ]),
      {provide:UserService,useValue:{user:users,hasPermissionLevel:(level:number,user:User|null)=>typeof user?.permissions?.level==='number' && user.permissions.level<=level}},
      {provide:ProductionScreenLayoutsService,useValue:{state$:library,refresh:jasmine.createSpy('refresh'),ensureFresh:jasmine.createSpy('ensureFresh')}},
      {provide:MatDialog,useValue:dialog},
    ]});
  });
  const labels=(h:RouterTestingHarness)=>Array.from(h.routeNativeElement!.querySelectorAll('.tile-label')).map(node=>node.textContent!.trim());
  async function press(h:RouterTestingHarness,name:string) {
    const label=Array.from(h.routeNativeElement!.querySelectorAll('.tile-label')).find(node=>node.textContent!.trim()===name)!;
    (label.closest('a,button') as HTMLElement).click(); await h.fixture.whenStable(); h.detectChanges();
  }

  it('shows exactly one Login button and no navigation links for anonymous visitors, including submenu URLs',async()=>{
    const h=await RouterTestingHarness.create('/ng/home?menu=reports');
    expect(labels(h)).toEqual(['Login']);expect(h.routeNativeElement!.querySelectorAll('button').length).toBe(1);
    expect(h.routeNativeElement!.querySelectorAll('a').length).toBe(0);
    await press(h,'Login');await press(h,'Login');expect(dialog.open).toHaveBeenCalledTimes(1);
    expect(dialog.open.calls.mostRecent().args[0]).toBe(UserLoginComponent);
  });

  it('removes Main Menu from Home and lets the existing shortcuts fill its slot',async()=>{
    users.next(admin);const h=await RouterTestingHarness.create('/ng/home');
    expect(labels(h)).toEqual(['Daily Dashboard','Machine Dashboard','Operator Dashboard','Comparison Dashboard','Machine Report','Operator Report','Settings','Log Out']);
    expect(h.routeNativeElement!.querySelector('h1')).toBeNull();
    expect(h.routeNativeElement!.querySelector('a[href="/ng/daily-dashboard"]')).not.toBeNull();
  });

  it('puts Main Menu first in submenus and returns up exactly one level without a separate heading',async()=>{
    users.next(admin);const h=await RouterTestingHarness.create('/ng/home?menu=main');
    expect(labels(h)).toEqual(['Home','Dashboards','Production Screens','Reports','Settings','Log Out']);
    await press(h,'Dashboards');expect(labels(h)).toEqual(['Main Menu','Daily','Machine','Operator','Item','Summary','Comparison','Action Center','Downtime Pareto','Shift Handoff','Visual Ops','Cascade (MQTT)']);
    expect(h.routeNativeElement!.querySelector('h1')).toBeNull();
    expect(h.routeNativeElement!.querySelector('a[href="/ng/daily-dashboard"]')).not.toBeNull();
    expect(labels(h)[0]).toBe('Main Menu');
    await press(h,'Main Menu');expect(TestBed.inject(Router).url).toBe('/ng/home?menu=main');
    await press(h,'Reports');expect(labels(h)[0]).toBe('Main Menu');expect(labels(h)).toContain('Comparison Report');expect(labels(h)).toContain('Shift Comparison Report');expect(labels(h)).not.toContain('Shift Machine Report');
  });

  it('opens identically named layouts by scope without exposing their references in the URL',async()=>{
    users.next(admin);const h=await RouterTestingHarness.create('/ng/home?menu=productionScreens');
    expect(labels(h)).toEqual(['Main Menu','Production Screen','Line A','Line A']);
    expect(h.routeNativeElement!.querySelector('a[href="/ng/production-screen"]')).not.toBeNull();
    const location = TestBed.inject(Location);
    for (const [group, scope] of [['System layouts', 'system'], ['Your layouts', 'user']]) {
      const button = h.routeNativeElement!.querySelector<HTMLButtonElement>(`nav[aria-label="${group}"] button`)!;
      button.click();
      await h.fixture.whenStable();
      expect(location.path()).toBe('/ng/production-screen');
      expect(location.getState()).toEqual(jasmine.objectContaining({
        productionLayout: jasmine.objectContaining({ scope, id: 'a'.repeat(64) }),
      }));
      await h.navigateByUrl('/ng/home?menu=productionScreens');
    }
  });

  it('hides permission-restricted entries and immediately hides all navigation after logout',async()=>{
    users.next({username:'viewer',permissions:{level:8}});const h=await RouterTestingHarness.create('/ng/home');
    expect(labels(h)).not.toContain('Settings');
    await h.navigateByUrl('/ng/home?menu=main');expect(labels(h)).not.toContain('Settings');
    users.next(null);h.detectChanges();expect(labels(h)).toEqual(['Login']);
  });

  it('keeps the signed-in logout action in the shared user menu',async()=>{
    users.next(admin);const h=await RouterTestingHarness.create('/ng/home');
    const actions:string[]=[];const sub=TestBed.inject(NavigationActionsService).requests$.subscribe(value=>actions.push(value));
    await press(h,'Log Out');expect(actions).toEqual(['authentication']);sub.unsubscribe();
  });

  it('redirects old login links to Home and restores a local protected destination after successful login',async()=>{
    const h=await RouterTestingHarness.create('/ng/login?returnUrl=%2Fng%2Freturn-target');
    expect(TestBed.inject(Router).url).toContain('/ng/home');expect(dialog.open).toHaveBeenCalledTimes(1);
    users.next(admin);completed.next();await h.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/ng/return-target');expect(ref.close).toHaveBeenCalled();
  });

  it('never follows an external login return URL',async()=>{
    const h=await RouterTestingHarness.create('/ng/home?returnUrl=https%3A%2F%2Fexample.test');
    await press(h,'Login');users.next(admin);completed.next();await h.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/ng/home');
  });

  it('handles existing password-reset links in a Home dialog with the original token',async()=>{
    const h=await RouterTestingHarness.create('/ng/reset-password?token=test-reset-token');
    expect(TestBed.inject(Router).url).toContain('/ng/home?resetPassword=1');
    expect(dialog.open.calls.mostRecent().args[0]).toBe(PasswordResetComponent);
    const injector=dialog.open.calls.mostRecent().args[1].injector;
    expect(injector.get(ActivatedRoute).snapshot.queryParamMap.get('token')).toBe('test-reset-token');
    expect(labels(h)).toEqual(['Login']);
  });

  it('keeps Home as the only public component route and preserves the guarded not-found page',()=>{
    const publicPages=routes.filter(route=>route.redirectTo===undefined && !route.canActivate?.length);
    expect(publicPages.map(route=>route.path)).toEqual(['ng/home']);
    expect(routes.find(route=>route.path==='')?.redirectTo).toBe('ng/home');
    const fallback=routes.find(route=>route.path==='**');
    expect(fallback?.redirectTo).toBeUndefined();
    expect(fallback?.loadComponent).toBeDefined();
    expect(fallback?.canActivate?.length).toBeGreaterThan(0);
  });

  it('promotes the guarded Daily Dashboard and redirects both former URLs',()=>{
    const daily = routes.find(route=>route.path==='ng/daily-dashboard');
    expect(daily?.loadComponent).toBeDefined();
    expect(daily?.canActivate?.length).toBeGreaterThan(0);
    for (const path of ['ng/daily-analytics-split','ng/experimental/daily-dashboard']) {
      const legacy = routes.find(route=>route.path===path);
      expect(legacy?.redirectTo).toBe('ng/daily-dashboard');
      expect(legacy?.pathMatch).toBe('full');
      expect(legacy?.loadComponent).toBeUndefined();
    }
  });
});


describe('Comparison report routes', () => {
  it('opens the calendar and the original two-shift report at their own URLs', async () => {
    const reportRoutes = ['/ng/reports/comparison-report', '/ng/reports/shift-comparison-report'];
    TestBed.configureTestingModule({
      providers: [
        provideRouter(reportRoutes.map(path => routes.find(route => route.path === path.slice(1))!)),
        provideHttpClient(),
        provideNoopAnimations(),
        { provide: ConfigurationService, useValue: { getMachineConfigs: () => of([]), getOperatorConfigs: () => of([]) } },
        { provide: UserService, useValue: { getCurrentUser: () => of({ username: 'test-user' }) } },
        { provide: ShiftService, useValue: { getActiveShifts: () => of({ shifts: [] }) } }
      ]
    });

    const browser = await RouterTestingHarness.create(reportRoutes[0]);
    expect(browser.routeNativeElement?.querySelector('h1')?.textContent).toBe('Comparison Report');
    expect(browser.routeNativeElement?.textContent).toContain('Run report');

    await browser.navigateByUrl(reportRoutes[1]);
    expect(browser.routeNativeElement?.textContent).toContain('First Shift');
    expect(browser.routeNativeElement?.textContent).toContain('Second Shift');
    expect(browser.routeNativeElement?.textContent).toContain('Fetch Data');
  });
});

describe('Retired Machine Shift Report', () => {
  it('redirects bookmarked URLs to Machine Report without dropping query parameters', async () => {
    const legacy = routes.find(route => route.path === 'ng/reports/shift-machine-report')!;
    expect(legacy.loadComponent).toBeUndefined(); expect(legacy.data?.['preload']).not.toBeTrue();
    TestBed.configureTestingModule({ providers: [provideRouter([legacy,{ path: 'ng/reports/machine-report', component: ReturnTarget }])] });
    await RouterTestingHarness.create('/ng/reports/shift-machine-report?shiftId=morning#summary');
    expect(TestBed.inject(Router).url).toBe('/ng/reports/machine-report?shiftId=morning#summary');
  });
});
