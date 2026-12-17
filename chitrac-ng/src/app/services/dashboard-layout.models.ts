import type { UserPreferences } from './settings.service';

export type LayoutScope = 'user' | 'system';
export interface LayoutReference { scope: LayoutScope; id: string; }
export interface DailyDashboardLayout {
  gridLayout: '3x2' | '2x2';
  chartOrder: string[];
  chartVisibility: Record<string, boolean>;
}
export interface TableDashboardLayout {
  summaryCardOrder: string[];
  summaryCardVisibility: Record<string, boolean>;
  tableColumnOrder: string[];
  tableColumnVisibility: Record<string, boolean>;
}
export interface LayoutByDashboard {
  daily: DailyDashboardLayout;
  machine: TableDashboardLayout;
  operator: TableDashboardLayout;
}
export type Dashboard = keyof LayoutByDashboard;
export interface NamedLayout<T> extends LayoutReference {
  name: string;
  layout: T;
  createdAt: string;
}
export interface LayoutLibrary<T> {
  layouts: NamedLayout<T>[];
  defaultLayout: LayoutReference | null;
  defaultMobileLayout?: LayoutReference | null;
}
export interface LayoutActivation<T> {
  layout: NamedLayout<T>;
  preferences: UserPreferences;
}
