import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { EMPTY, Observable, catchError, of, switchMap, takeUntil } from 'rxjs';
import { UserService } from '../user.service';
import { LayoutActivation, TableDashboardLayout } from '../services/dashboard-layout.models';
import { LayoutEditService } from '../services/layout-edit.service';
import { SettingsService } from '../services/settings.service';
import { CreateDashboardLayoutDialogComponent, LoadDashboardLayoutDialogComponent } from './dashboard-layout-dialogs.component';

type TableDashboard = 'machine' | 'operator';
type Result = LayoutActivation<TableDashboardLayout>;

export class TableLayoutSession {
  private chosenThisVisit = false;
  private dirty = false;
  private activeDialog?: MatDialogRef<unknown, Result>;

  constructor(
    private dashboard: TableDashboard,
    private settings: SettingsService,
    private user: UserService,
    private edit: LayoutEditService,
    private dialog: MatDialog,
    private destroyed: Observable<void>,
    private isEditing: () => boolean,
    private apply: (layout: TableDashboardLayout) => void
  ) {
    destroyed.subscribe(() => this.activeDialog?.close());
  }

  get allowed(): boolean {
    return !!this.user.getToken() && this.user.hasPermissionLevel(7);
  }

  begin(): void { this.dirty = false; }

  markChanged(): void {
    this.dirty = true;
    this.edit.markEditsMade();
  }

  workingLayoutSaved(): void { this.chosenThisVisit = true; }

  // A selection belongs to this visit. Never replace it or a draft with a late response.
  workingPreferences() {
    let owner: string | undefined;
    return this.settings.userPreferences$.pipe(
      switchMap(preferences => {
        // A first save can supply the user ID before the initial preferences request finishes.
        const accountChanged = owner !== undefined && owner !== preferences?.userId;
        owner = preferences?.userId;
        if (accountChanged || !preferences) {
          this.chosenThisVisit = false;
          this.activeDialog?.close();
          if (this.isEditing()) this.edit.setEditing(false);
        }
        if (this.isEditing() || this.chosenThisVisit) return EMPTY;
        const reference = this.dashboard === 'machine'
          ? preferences?.defaultMachineDashboardLayout : preferences?.defaultOperatorDashboardLayout;
        if (!reference || !this.allowed) return of(preferences);
        return this.settings.getLayouts(this.dashboard).pipe(
          switchMap(library => {
            if (this.isEditing() || this.chosenThisVisit) return EMPTY;
            const saved = library.layouts.find(item => item.scope === reference.scope && item.id === reference.id);
            if (!saved) return of(preferences);
            this.apply(saved.layout);
            return EMPTY;
          }),
          catchError(() => this.isEditing() || this.chosenThisVisit ? EMPTY : of(preferences))
        );
      }),
      takeUntil(this.destroyed)
    );
  }

  open(layout?: TableDashboardLayout): void {
    if (!this.isEditing() || !this.allowed || this.activeDialog) return;
    const options = { width: '520px', maxWidth: '94vw', autoFocus: false };
    const dashboard = this.dashboard;
    this.activeDialog = layout
      ? this.dialog.open<CreateDashboardLayoutDialogComponent, unknown, Result>(CreateDashboardLayoutDialogComponent, {
          ...options, data: { dashboard, layout, systemAllowed: true }
        })
      : this.dialog.open<LoadDashboardLayoutDialogComponent, unknown, Result>(LoadDashboardLayoutDialogComponent, {
          ...options, data: { dashboard, hasUnsavedChanges: this.dirty }
        });
    this.activeDialog.afterClosed().pipe(takeUntil(this.destroyed)).subscribe(result => {
      this.activeDialog = undefined;
      if (!result || !this.isEditing()) return;
      this.chosenThisVisit = true;
      this.apply(result.layout.layout);
      this.edit.setEditing(false);
    });
  }
}
