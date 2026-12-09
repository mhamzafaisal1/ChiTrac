import { isNavigationMenu, navigationEntries } from '../services/navigation-menu';
import { Component, inject, Output, Input, EventEmitter, ViewChild, HostListener, OnInit, OnDestroy, Optional } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterPreloader } from '@angular/router';

import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { ConnectedPosition, Overlay, OverlayModule } from '@angular/cdk/overlay';
import { RouterOutlet, RouterModule } from '@angular/router';

import { MatToolbarModule } from '@angular/material/toolbar';
import { MatButtonModule } from '@angular/material/button';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatListModule } from '@angular/material/list';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatMenuModule, MatMenuTrigger } from '@angular/material/menu';
import { MatDialog } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';

import { trigger, style, animate, transition, query, group } from '@angular/animations';

import { EMPTY, Observable, Subscription, combineLatest, of } from 'rxjs';
import { map, shareReplay, switchMap, catchError, startWith, distinctUntilChanged, auditTime } from 'rxjs/operators';
import { DateTimeService } from '../services/date-time.service';
import { ShiftService } from '../services/shift.service';
import { selectedTimeframeLabel } from '../utils/timeframe-label';

import { PermissionLevels, UserService } from '../user.service';
import { SettingsService } from '../services/settings.service';
import { WebsocketConnectionStatus, WebsocketService } from '../services/websocket.service';
import { LayoutEditContext, LayoutEditService } from '../services/layout-edit.service';
import { DateTimeModalComponent } from '../components/date-time-modal/date-time-modal.component';
import { UserLoginComponent } from '../user-login/user-login.component';
import { NavigationActionsService } from '../services/navigation-actions.service';
import { ProductionScreenLayoutsService } from '../services/production-screen-layouts.service';
import { ProductionLayoutReference } from '../services/production-layout.models';
import { ProductionScreenNavigationService } from '../services/production-screen-navigation.service';

const left = [
  query(':enter, :leave', style({ position: 'absolute', width: '15em' })),
  group([
    query(':enter', [style({ transform: 'translateX(-15em)' }), animate('.3s ease-out', style({ transform: 'translateX(0%)' }))]),
    query(':leave', [style({ transform: 'translateX(0%)' }), animate('.3s ease-out', style({ transform: 'translateX(15em)' }))]),
  ]),
];

const right = [
  query(':enter, :leave', style({ position: 'absolute' })),
  group([
    query(':enter', [style({ transform: 'translateX(15em)' }), animate('.3s ease-out', style({ transform: 'translateX(0%)' }))]),
    query(':leave', [style({ transform: 'translateX(0%)' }), animate('.3s ease-out', style({ transform: 'translateX(-15em)' }))]),
  ]),
];

@Component({
    selector: 'nav-main-menu',
    templateUrl: './nav-main-menu.component.html',
    styleUrl: './nav-main-menu.component.scss',
    imports: [
        CommonModule,
        RouterOutlet,
        RouterModule,
        MatToolbarModule,
        MatButtonModule,
        MatSidenavModule,
        MatListModule,
        MatIconModule,
        MatSlideToggleModule,
        MatMenuModule,
        MatTooltipModule,
        OverlayModule,
        DateTimeModalComponent,
        UserLoginComponent
    ],
    animations: [
        trigger('menuSlider', [
            transition(':increment', right),
            transition(':decrement', left),
        ]),
        trigger('menuSwap', [
            transition(':enter', [style({ transform: 'translateX(-15em)', position: 'absolute' }), animate('.3s ease-out', style({ transform: 'translateX(0%)', position: 'absolute' }))]),
            transition(':leave', [style({ transform: 'translateX(0%)', position: 'absolute' }), animate('.3s ease-out', style({ transform: 'translateX(-15em)', position: 'absolute' }))])
        ])
    ]
})
export class NavMainMenuComponent implements OnInit, OnDestroy {
  readonly productionLayouts = inject(ProductionScreenLayoutsService);
  private readonly productionNavigation = inject(ProductionScreenNavigationService);
  connectionTooltipVisible = false;
  connectionTooltipOrigin = { x: 0, y: 0 };
  readonly connectionTooltipPositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetX: 12, offsetY: 12 },
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetX: -12, offsetY: 12 },
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetX: 12, offsetY: -12 },
  ];
  readonly connectionTooltipScrollStrategy = inject(Overlay).scrollStrategies.close();
  private connectionTooltipTimer?: ReturnType<typeof setTimeout>;
  private connectionTooltipDismissed = false;

  enterConnectionTooltip(event: MouseEvent): void {
    this.connectionTooltipDismissed = false;
    this.moveConnectionTooltip(event);
  }

  moveConnectionTooltip(event: MouseEvent): void {
    // The timeframe retains its own tooltip; do not show two overlapping tooltips.
    if ((event.target as Element)?.closest?.('.timeframe-label')) {
      this.hideConnectionTooltip();
      return;
    }
    this.connectionTooltipOrigin = { x: event.clientX, y: event.clientY };
    this.queueConnectionTooltip();
  }

  focusConnectionTooltip(event: FocusEvent): void {
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.connectionTooltipDismissed = false;
    this.connectionTooltipOrigin = { x: bounds.left, y: bounds.bottom };
    this.queueConnectionTooltip();
  }

  private queueConnectionTooltip(): void {
    if (this.connectionTooltipVisible || this.connectionTooltipTimer || this.connectionTooltipDismissed) return;
    this.connectionTooltipTimer = setTimeout(() => {
      this.connectionTooltipTimer = undefined;
      this.connectionTooltipVisible = true;
    }, 500);
  }

  hideConnectionTooltip(dismiss = false): void {
    clearTimeout(this.connectionTooltipTimer);
    this.connectionTooltipTimer = undefined;
    this.connectionTooltipVisible = false;
    if (dismiss) this.connectionTooltipDismissed = true;
  }

  @Output() darkModeToggleEvent = new EventEmitter();
  @Input() isDarkMode: boolean;
  @ViewChild('dateMenuTrigger') dateMenu: MatMenuTrigger;
  @ViewChild('loginMenuTrigger') loginMenu: MatMenuTrigger;
  @ViewChild(DateTimeModalComponent) dateTimeModal?: DateTimeModalComponent;


  private breakpointObserver = inject(BreakpointObserver);

  menuIndex: number = 0;

  showMenu: boolean = false;
  shownMenu: string = '';

  menuHistory: string[] = new Array();

  /** Prevents the opening click from immediately closing the menu via document:click. */
  private ignoreDocumentClick = false;

  private readonly routeMenuMap: { menu: string; parent?: string; routes: string[] }[] = [
    {
      menu: 'dashboards',
      routes: [
        '/ng/action-center',
        '/ng/downtime-pareto',
        '/ng/shift-handoff',
        '/ng/visual-ops',
        '/ng/machineAnalytics',
        '/ng/operatorAnalytics',
        '/ng/itemAnalytics',
        '/ng/daily-summary',
        '/ng/daily-dashboard',
        '/ng/comparison-dashboard',
        '/ng/analytics/machine-dashboard'
      ]
    },
    {
      menu: 'productionScreens',
      routes: [
        '/ng/production-screen',
        '/ng/blanket-blaster-one',
        '/ng/blanket-blaster-two',
        '/ng/spl-efficiency-screen',
        '/ng/lpl-efficiency-screen',
        '/ng/machine-efficiency-lane',
        '/ng/spl-col-efficiency-screen',
        '/ng/spf-col-efficiency-screen',
        '/ng/lpls-efficiency-screen',
        '/ng/spfs-efficiency-screen',
        '/ng/experimental/spf',
        '/ng/blanket-blasters-efficiency-screen'
      ]
    },
    {
      menu: 'reports',
      routes: [
        '/ng/reports/machine-report',
        '/ng/reports/comparison-report',
        '/ng/reports/shift-comparison-report',
        '/ng/reports/operator-report',
        '/ng/reports/item-report',
        '/ng/reports/fault-report',
        '/ng/reports/report-subscriptions'
      ]
    },
    {
      menu: 'settings',
      routes: [
        '/ng/settings'
      ]
    }
  ];

  isHandset$: Observable<boolean> = this.breakpointObserver.observe(Breakpoints.Handset)
    .pipe(
      map(result => result.matches),
      shareReplay()
    );

  private userSub?: Subscription;
  private productionLayoutsSub?: Subscription;
  private featurePreloadSub?: Subscription;
  private navigationActionsSub?: Subscription;
  private settingsAfterLogin = false;
  private settingsSub?: Subscription;
  private dialogCloseSub?: Subscription;
  private websocketStatusSub?: Subscription;
  private dashboardCacheSub?: Subscription;
  private layoutEditSub?: Subscription;
  private timeframeSub?: Subscription;
  selectedTimeframeLabel = 'Today';

  user: any;
  
  systemName: string = (() => { try { return localStorage.getItem('chitrac-system-name') || ''; } catch { return ''; } })();
  websocketStatus: WebsocketConnectionStatus = 'disconnected';
  dashboardUpdatedAt: Date | null = null;
  layoutEditContext: LayoutEditContext | null = null;

  subscribeToUser(): void {
    this.userSub = this.userService.user.subscribe(x => {
      if (x?.username) {
        this.user = x;
      } else {
        this.user = {
          username: null
        }
        this.closeMenu();
        this.layoutEditService.setEditing(false);
      }
    });
  }

  canAccess(requiredLevel: number): boolean {
    return this.userService.hasPermissionLevel(requiredLevel, this.user);
  }

  readonly permissionLevels = PermissionLevels;

  entries() {
    return this.user?.username && isNavigationMenu(this.shownMenu)
      ? navigationEntries(this.shownMenu, level => this.canAccess(level)) : [];
  }

  constructor(
    private userService: UserService,
    private router: Router,
    private settingsService: SettingsService,
    private dialog: MatDialog,
    private websocketService: WebsocketService,
    private layoutEditService: LayoutEditService,
    private dateTimeService: DateTimeService,
    private shiftService: ShiftService,
    private navigationActions: NavigationActionsService,
    @Optional() private preloader: RouterPreloader | null = null
  ) {}

  ngOnInit() {
    this.subscribeToUser();
    // The shell outlives routed pages: warm the shared menu once and retain it.
    this.productionLayoutsSub = this.productionLayouts.state$.subscribe();
    // Router preloading also runs after navigation. Retry it after login, when
    // the anonymous Home route may stay mounted, and when permissions change.
    this.featurePreloadSub = this.userService.user.pipe(
      distinctUntilChanged((a, b) => a?.username === b?.username && a?.permissions?.level === b?.permissions?.level),
      switchMap(user => user?.username && this.preloader ? this.preloader.preload() : EMPTY),
      catchError(() => EMPTY)
    ).subscribe();
    this.navigationActionsSub = this.navigationActions.requests$.subscribe(action => {
      if (action === 'settings') {
        this.openSettingsMenu();
      } else {
        this.settingsAfterLogin = false;
        this.openAuthenticationMenu();
      }
    });
    const shifts$ = combineLatest([this.userService.user, this.dateTimeService.shiftId$]).pipe(
      distinctUntilChanged(([previousUser, previousId], [user, id]) => previousUser?.username === user?.username && previousId === id),
      switchMap(([user, id]) => user?.username && id ? this.shiftService.getActiveShifts(true).pipe(
        map(response => response.shifts || []),
        catchError(() => of([])),
        startWith([])
      ) : of([]))
    );
    this.timeframeSub = combineLatest([
      this.dateTimeService.timeframe$,
      this.dateTimeService.shiftId$,
      this.dateTimeService.liveMode$,
      shifts$,
      this.websocketService.dashboardCache$,
    ]).pipe(
      // A confirmation updates several subjects synchronously; render the completed selection.
      auditTime(0),
      map(([timeframe, shiftId, liveMode, shifts, cache]) =>
        selectedTimeframeLabel(timeframe, shiftId, liveMode, shifts, cache)),
      distinctUntilChanged()
    ).subscribe(label => this.selectedTimeframeLabel = label);
    
    // Load system name from settings
    this.settingsSub = this.settingsService.settings$.subscribe(settings => {
      if (settings && settings.systemName) {
        this.systemName = settings.systemName;
      }
    });

    this.dialogCloseSub = this.dialog.afterOpened.subscribe(() => this.closeMenu());
    if (this.user?.username) this.websocketService.ensureConnected();
    this.websocketStatusSub = this.websocketService.status$.subscribe((status) => {
      this.websocketStatus = status;
    });
    this.dashboardCacheSub = this.websocketService.dashboardCache$.subscribe((cache) => {
      const updatedAt =
        cache.dashboard?.machines?.today?.updatedAt ||
        cache.dashboard?.operators?.today?.updatedAt ||
        cache.today?.updatedAt ||
        cache.currentShift?.updatedAt ||
        cache.dashboard?.dailyAnalytics?.today?.updatedAt;

      this.dashboardUpdatedAt = updatedAt ? new Date(updatedAt) : null;
    });
    this.layoutEditSub = this.layoutEditService.context$
      .subscribe((context) => {
        this.layoutEditContext = context;
      });
  }

  ngOnDestroy() {
    this.featurePreloadSub?.unsubscribe();
    this.productionLayoutsSub?.unsubscribe();
    this.hideConnectionTooltip();
    this.timeframeSub?.unsubscribe();
    this.userSub?.unsubscribe();
    this.navigationActionsSub?.unsubscribe();
    this.settingsSub?.unsubscribe();
    this.dialogCloseSub?.unsubscribe();
    this.websocketStatusSub?.unsubscribe();
    this.dashboardCacheSub?.unsubscribe();
    this.layoutEditSub?.unsubscribe();
  }

  logout() {
    this.closeMenu();
    this.userService.logout().subscribe(() => this.router.navigate(['/ng/home'], { replaceUrl: true }));
  }

  get isLoginRoute(): boolean { return this.router.url.split('?')[0] === '/ng/login'; }

  focusLoginPage(): void {
    if (this.isLoginRoute) document.querySelector<HTMLInputElement>('app-user-login input[formcontrolname="username"]')?.focus();
  }

  private openAuthenticationMenu(): void {
    if (this.isLoginRoute) { this.focusLoginPage(); return; }
    this.closeMenu();
    this.loginMenu?.openMenu();
  }

  private openSettingsMenu(): void {
    if (!this.user?.username) {
      this.settingsAfterLogin = true;
      this.openAuthenticationMenu();
      return;
    }
    if (!this.canAccess(this.permissionLevels.settings)) return;
    this.closeMenu();
    this.openMenu('main');
    this.openMenu('settings');
  }

  onAuthenticationMenuClosed(): void {
    this.closeMenu();
    const openSettings = this.settingsAfterLogin && this.user?.username;
    this.settingsAfterLogin = false;
    if (openSettings) this.openSettingsMenu();
  }

  darkModeToggle() {
    this.darkModeToggleEvent.emit(true);
  }

  toggleMenu() {
    this.ignoreDocumentClick = true;

    if (this.shownMenu === '') {
      this.openMenuForCurrentRoute();
    } else {
      this.closeMenu();
    }

    // Allow the current click to finish bubbling before outside-click handling resumes.
    setTimeout(() => {
      this.ignoreDocumentClick = false;
    });
  }

  closeMenu() {
    this.shownMenu = '';
    this.menuIndex = 0;
    this.menuHistory = new Array();
  }

  onDateMenuOpened(): void {
    this.closeMenu();
    setTimeout(() => this.dateTimeModal?.resetDraftFromCommittedSelection());
  }

  trackProductionLayout(_index: number, layout: { scope: string; id: string }): string {
    return layout.scope + ':' + layout.id;
  }

  openProductionScreen(layout?: ProductionLayoutReference): void {
    this.closeMenu();
    void this.productionNavigation.open(layout);
  }

  openMenu(menu: string) {
    if (menu === 'productionScreens') this.productionLayouts.ensureFresh();
    this.menuHistory.push(this.shownMenu);
    this.shownMenu = menu;
    this.menuIndex++;
  }

  prevMenu() {
    this.shownMenu = this.menuHistory.pop() || '';
    this.menuIndex--;
  }

  private openMenuForCurrentRoute(): void {
    const currentMenu = this.getCurrentRouteMenu();

    if (currentMenu && currentMenu !== 'main') {
      this.shownMenu = currentMenu;
      const parentMenu = this.routeMenuMap.find(group => group.menu === currentMenu)?.parent;
      this.menuHistory = parentMenu ? ['main', parentMenu] : ['main'];
      this.menuIndex = this.menuHistory.length;
      return;
    }

    this.shownMenu = 'main';
    this.menuIndex = 0;
    this.menuHistory = new Array();
  }

  private getCurrentRouteMenu(): string {
    const currentPath = this.router.url.split('?')[0].split('#')[0];
    const routeMatch = this.routeMenuMap.find(group =>
      group.routes.some(route => currentPath === route || currentPath.startsWith(`${route}/`))
    );

    return routeMatch?.menu || 'main';
  }

  private isCurrentRouteProtectedForAnonymous(): boolean {
    const currentPath = this.router.url.split('?')[0].split('#')[0].replace(/^\/+/, '');
    return this.router.config.some(route =>
      Array.isArray(route.canActivate) &&
      route.canActivate.length > 0 &&
      this.routePatternMatchesPath(route.path, currentPath)
    );
  }

  private routePatternMatchesPath(routePath: string | undefined, currentPath: string): boolean {
    if (!routePath || routePath === '**') return false;

    const routeSegments = routePath.split('/').filter(Boolean);
    const currentSegments = currentPath.split('/').filter(Boolean);

    if (currentSegments.length < routeSegments.length) return false;

    return routeSegments.every((segment, index) =>
      segment.startsWith(':') || segment === currentSegments[index]
    );
  }

  onDateTimeModalClose(): void {
    setTimeout(() => {
      if (this.dateMenu) {
        this.dateMenu.closeMenu();
      }
    });
  }

  getConnectionStatusLabel(): string {
    if (this.websocketStatus === 'connected') return 'Connected';
    if (this.websocketStatus === 'connecting') return 'Connecting';
    if (this.websocketStatus === 'error') return 'Connection Error';
    return 'Disconnected';
  }

  getConnectionStatusTooltip(): string {
    const updated = this.dashboardUpdatedAt
      ? `Last dashboard cache update: ${this.dashboardUpdatedAt.toLocaleString()}`
      : 'No dashboard cache update received yet';
    return `${this.getConnectionStatusLabel()}. ${updated}.`;
  }

  toggleLayoutEdit(): void {
    if (!this.userService.getToken()) return;
    this.layoutEditService.toggle();
  }

  getLayoutEditTooltip(): string {
    if (!this.layoutEditContext) return '';
    return this.layoutEditContext.editing
      ? `Lock and save ${this.layoutEditContext.label} layout`
      : `Edit ${this.layoutEditContext.label} layout`;
  }

  onLoginModalClose(): void {
    setTimeout(() => {
      if (this.loginMenu) {
        this.loginMenu.closeMenu();
      }
    });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (this.ignoreDocumentClick || this.shownMenu === '') {
      return;
    }

    const target = event.target as HTMLElement | null;
    if (!target) {
      return;
    }

    // Keep the menu open when interacting with the drawer or the apps toggle.
    if (
      target.closest('mat-sidenav') ||
      target.closest('.mat-drawer') ||
      target.closest('.menu-button')
    ) {
      return;
    }

    this.closeMenu();
  }

  @HostListener('keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    // Prevent menu from closing when Tab key is pressed in login popup
    if (event.key === 'Tab' && this.loginMenu && this.loginMenu.menuOpen) {
      event.stopPropagation();
      // Let the default Tab behavior continue for focus management
    }
  }
}
