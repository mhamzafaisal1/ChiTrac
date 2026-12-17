import { SelectionModel } from '@angular/cdk/collections';
import { animate, style, transition, trigger } from '@angular/animations';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, Input, OnInit, OnDestroy, inject, output, viewChild } from '@angular/core';
import { DraftShift, nextDraftId, SetupDraft } from '../setup/setup-draft';
import type { ShiftDefinitionPayload } from '../services/shift.service';
import type { ShiftEditorInput } from './shift-crud.component';
import { Subscription } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTableDataSource, MatTableModule } from '@angular/material/table';
import { ShiftCrudComponent } from './shift-crud.component';
import { ShiftService, ShiftTimeValue } from '../services/shift.service';
import { formatTimeSafe } from './shift-time.utils';
import { SettingsService } from '../services/settings.service';
import { PageLoadStateComponent } from '../components/page-load-state/page-load-state.component';

@Component({
  selector: 'app-shift-settings',
  standalone: true,
  imports: [
    PageLoadStateComponent,
    CommonModule,
    MatTableModule,
    MatButtonModule,
    MatIconModule,
    MatSnackBarModule,
    ShiftCrudComponent,
  ],
  templateUrl: './shift-settings.component.html',
  styleUrls: ['./shift-settings.component.scss'],
  animations: [
    trigger('editorReveal', [
      transition(':enter', [
        style({
          opacity: 0,
          transform: 'translateY(-18px)',
          overflow: 'hidden',
        }),
        animate(
          '400ms cubic-bezier(0.33, 1, 0.32, 1)',
          style({
            opacity: 1,
            transform: 'translateY(0)',
            overflow: 'visible',
          })
        ),
      ]),
      transition(':leave', [
        style({ overflow: 'hidden' }),
        animate(
          '260ms cubic-bezier(0.4, 0, 1, 1)',
          style({
            opacity: 0,
            transform: 'translateY(-10px)',
          })
        ),
      ]),
    ]),
  ],
})
export class ShiftSettingsComponent implements OnInit, OnDestroy {
  private configurationSubscription?: Subscription;
  private readonly settings = inject(SettingsService);
  private readonly shiftService = inject(ShiftService);
  private readonly snackBar = inject(MatSnackBar);

  @Input() setupDraft?: SetupDraft<DraftShift>;
  readonly draftEditorChanged = output<boolean>();
  private readonly editor = viewChild(ShiftCrudComponent);
  readonly dataSource = new MatTableDataSource<ShiftEditorInput>([]);
  readonly displayedColumns = ['summary'];
  selection = new SelectionModel<ShiftEditorInput>(
    false,
    [],
    true,
    (a, b) => a._id === b._id
  );

  showEditor = false;
  editorMode: 'add' | 'edit' = 'add';
  editorShift: ShiftEditorInput | null = null;

  isLoading = false;

  private readonly dayLabels: Record<number, string> = {
    1: 'Mon',
    2: 'Tue',
    3: 'Wed',
    4: 'Thur',
    5: 'Fri',
    6: 'Sat',
    7: 'Sun',
  };
  private readonly allDayValues = Object.keys(this.dayLabels).map(Number);

  ngOnInit(): void {
    if (this.setupDraft) {
      this.refreshDraft();
      return;
    }
    this.loadShifts();
  }

  private refreshDraft(): void {
    this.dataSource.data = this.sortShiftsByEndTime((this.setupDraft?.read() ?? []).map(row => ({ ...row, _id: String(row.id) })));
    this.selection.clear();
  }

  loadDraftDefaults(): void {
    this.setupDraft?.loadDefaults();
    this.refreshDraft();
  }

  get canEditOrDelete(): boolean {
    return this.selection.selected.length > 0;
  }

  formatShiftRow(shift: ShiftEditorInput): string {
    const name = shift.name?.trim() ? shift.name : 'Unnamed shift';
    const st = shift.startTime;
    const en = shift.endTime;
    const timePart = `${formatTimeSafe(st, this.settings.getTimeFormat())} – ${formatTimeSafe(en, this.settings.getTimeFormat())}`;
    const activeDays = shift.activeDays ?? [];
    const days = this.allDayValues.every((day) => activeDays.includes(day))
      ? 'All'
      : activeDays
          .slice()
          .sort((a, b) => a - b)
          .map((d) => this.dayLabels[d] ?? String(d))
          .join(', ');
    const daysPart = days || '—';
    const status = shift.active !== false ? 'Active' : 'Inactive';
    return `${name} · ${timePart} · ${daysPart} · ${status}`;
  }

  loadShifts(): void {
    this.isLoading = true;
    this.configurationSubscription?.unsubscribe();
    this.configurationSubscription = this.shiftService.watchAllShifts().subscribe({
      next: (res) => {
        const list = this.sortShiftsByEndTime(res.shifts ?? []);
        this.dataSource.data = list;
        this.isLoading = false;
        this.syncSelectionAfterReload();
      },
      error: (err: unknown) => {
        this.isLoading = false;
        const msg =
          err instanceof HttpErrorResponse &&
          err.error &&
          typeof err.error === 'object' &&
          'error' in err.error
            ? String((err.error as { error?: string }).error)
            : 'Could not load shifts.';
        this.snackBar.open(msg, 'Close', { duration: 4000 });
        this.dataSource.data = [];
      },
    });
  }

  ngOnDestroy(): void { this.configurationSubscription?.unsubscribe(); }

  private syncSelectionAfterReload(): void {
    const sel = this.selection.selected[0];
    if (!sel) {
      return;
    }
    const match = this.dataSource.data.find((s) => s._id === sel._id);
    this.selection.clear();
    if (match) {
      this.selection.select(match);
      // Keep an open editor's draft intact when another browser updates configuration.
    } else {
      this.showEditor = false;
      this.editorShift = null;
    }
  }

  private sortShiftsByEndTime(shifts: ShiftEditorInput[]): ShiftEditorInput[] {
    return [...shifts].sort((a, b) => {
      const endDiff = this.toSortableMinutes(a.endTime) - this.toSortableMinutes(b.endTime);
      if (endDiff !== 0) {
        return endDiff;
      }
      return this.toSortableMinutes(a.startTime) - this.toSortableMinutes(b.startTime);
    });
  }

  private toSortableMinutes(time: ShiftTimeValue | null | undefined): number {
    if (time == null || time.hour == null || time.minute == null) {
      return Number.MAX_SAFE_INTEGER;
    }
    const hour = Number(time.hour);
    const minute = Number(time.minute);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
      return Number.MAX_SAFE_INTEGER;
    }
    return (hour * 60) + minute;
  }

  openAdd(): void {
    if (this.setupDraft?.locked()) return;
    this.editorMode = 'add';
    this.editorShift = null;
    this.showEditor = true;
    if (this.setupDraft) this.draftEditorChanged.emit(true);
  }

  openEdit(): void {
    const row = this.selection.selected[0];
    if (!row || this.setupDraft?.locked()) {
      return;
    }
    this.editorMode = 'edit';
    this.editorShift = row;
    this.showEditor = true;
    if (this.setupDraft) this.draftEditorChanged.emit(true);
  }

  cancelEditor(): void {
    this.editor()?.cancel();
  }

  closeEditor(): void {
    this.showEditor = false;
    if (this.setupDraft) this.draftEditorChanged.emit(false);
  }

  onShiftSaved(): void {
    this.selection.clear();
    this.closeEditor();
  }

  saveDraftShift(payload: ShiftDefinitionPayload): void {
    if (!this.setupDraft) return;
    const previous = this.setupDraft.read().find(row => row.id === this.editorShift?.id) ?? null;
    const id = previous?.id ?? nextDraftId(this.setupDraft.read(), 1);
    const { active, activeDays, breaks, startTime, endTime } = payload;
    this.setupDraft.save(previous, { id, name: payload.name || `Shift ${id}`, active, activeDays, breaks, startTime, endTime });
    this.refreshDraft();
    this.closeEditor();
  }

  deleteShift(): void {
    const row = this.selection.selected[0];
    if (!row) {
      return;
    }
    if (!confirm(`Delete shift "${row.name || 'Unnamed'}"?`)) {
      return;
    }
    if (this.setupDraft) {
      const previous = this.setupDraft.read().find(draft => draft.id === row.id);
      if (previous) this.setupDraft.remove(previous);
      this.refreshDraft();
      this.closeEditor();
      return;
    }
    this.shiftService.deleteShift(row._id).subscribe({
      next: () => {
        this.snackBar.open('Shift deleted.', 'Close', { duration: 2500 });
        if (this.editorMode === 'edit' && this.editorShift?._id === row._id) {
          this.showEditor = false;
          this.editorShift = null;
        }
        this.selection.clear();
      },
      error: (err: unknown) => {
        const msg =
          err instanceof HttpErrorResponse &&
          err.error &&
          typeof err.error === 'object' &&
          'error' in err.error
            ? String((err.error as { error?: string }).error)
            : 'Could not delete shift.';
        this.snackBar.open(msg, 'Close', { duration: 4500 });
      },
    });
  }

  selectRow(row: ShiftEditorInput): void {
    this.selection.toggle(row);
  }
}
