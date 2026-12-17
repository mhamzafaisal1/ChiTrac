import { catchError, map, Observable, of } from 'rxjs';
import type { Dashboard, LayoutByDashboard, LayoutReference } from './dashboard-layout.models';
import type { SettingsService, UserPreferences } from './settings.service';

export function isDashboardPhone(): boolean {
  return Math.min(window.screen.width, window.screen.height) < 600;
}

// Undefined delegates to the existing user working layout / system layout fallback.
export function dashboardDefault<D extends Dashboard>(
  dashboard: D, preferences: UserPreferences | null, settings: SettingsService, allowed: boolean
): Observable<Partial<LayoutByDashboard>[D]> {
  const phone = isDashboardPhone();
  const mobile = phone ? preferences?.defaultMobileDashboardLayouts?.[dashboard] : undefined;
  const system = phone ? preferences?.systemMobileLayouts?.[dashboard] : undefined;
  const regular = {
    machine: preferences?.defaultMachineDashboardLayout,
    operator: preferences?.defaultOperatorDashboardLayout,
    daily: preferences?.defaultDailyDashboardLayout
  }[dashboard];

  if (!allowed || (!mobile && (system || !regular))) return of(system);
  return settings.getLayouts(dashboard).pipe(
    map(({ layouts }) => {
      const find = (ref?: LayoutReference | null) => ref
        ? layouts.find(item => item.scope === ref.scope && item.id === ref.id)?.layout
        : undefined;
      return find(mobile) ?? system ?? find(regular);
    }),
    catchError(() => of(system))
  );
}
