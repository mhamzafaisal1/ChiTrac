import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter, map } from 'rxjs';
import { menuParents, menuTitles, NavigationMenu, resolveNavigation } from '../../services/navigation-menu';
import { PermissionLevels, UserService } from '../../user.service';

interface Crumb {
  label: string;
  path?: string;
  menu?: NavigationMenu;
}

@Component({
  selector: 'app-breadcrumbs',
  imports: [RouterLink],
  templateUrl: './breadcrumbs.component.html',
  styleUrl: './breadcrumbs.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class BreadcrumbsComponent {
  private readonly router = inject(Router);
  private readonly users = inject(UserService);
  private readonly user = toSignal(this.users.user);
  private readonly route = toSignal(this.router.events.pipe(
    filter(event => event instanceof NavigationEnd),
    map(() => this.router.routerState.snapshot.root.firstChild)
  ), { initialValue: this.router.routerState.snapshot.root.firstChild });

  readonly items = computed<Crumb[]>(() => {
    const route = this.route();
    if (!route || route.data['productionScreen']) return [];

    const crumbs: Crumb[] = [{ label: 'Home', path: '/ng/home' }];
    const user = this.user();
    if (!user?.username) return crumbs;

    const { menu, entry, child } = resolveNavigation(route);
    const allowed = (level: number) => this.users.hasPermissionLevel(level, user);
    const addMenu = (section: NavigationMenu) => {
      if (section === 'main') return;
      const parent = menuParents[section];
      if (parent) addMenu(parent);
      if (section === 'settings') {
        if (allowed(PermissionLevels.settings)) crumbs.push({ label: menuTitles.settings, path: '/ng/settings' });
      } else {
        crumbs.push({ label: menuTitles[section], path: '/ng/home', menu: section });
      }
    };
    addMenu(menu);
    if (entry && (entry.permission === undefined || allowed(entry.permission))) {
      crumbs.push({ label: entry.label, path: entry.path });
    }
    if (child) crumbs.push({ label: child });
    return crumbs;
  });
}
