import { Component, inject, OnInit, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { ItemDialogCuComponent } from '../item-dialog-cu/item-dialog-cu.component';
import { MachineDialogCuComponent } from '../machine-dialog-cu/machine-dialog-cu.component';
import { OperatorDialogCuComponent } from '../operator-dialog-cu/operator-dialog-cu.component';
import { ShiftCrudComponent } from '../shift-management/shift-crud.component';
import type { ShiftBreakPayload, ShiftDefinitionPayload, ShiftDocument } from '../services/shift.service';
import type { ItemConfig } from '../shared/models/item.model';
import type { MachineConfig } from '../shared/models/machine.model';
import type { OperatorConfig } from '../shared/models/operator.model';
import { openCustomSetup, readStartupMode, saveCustomSetup, SetupRequestError, type SetupStep, type WizardOptions } from './setup-api';

type DraftShift = Omit<ShiftDocument, '_id' | 'breaks'> & {
  breaks: Pick<ShiftBreakPayload, 'active' | 'startTime' | 'endTime'>[];
};
type DraftUser = { username: string; email?: string; role: string; active: boolean; password?: string; usesDefaultPassword?: boolean };
type WizardDraft = {
  machine: MachineConfig[];
  item: ItemConfig[];
  operator: OperatorConfig[];
  shift: DraftShift[];
  user: DraftUser[];
};
type DraftRow = WizardDraft[SetupStep][number];

@Component({
  selector: 'app-setup-wizard',
  imports: [FormsModule, MatButtonModule, ShiftCrudComponent],
  templateUrl: './setup-wizard.component.html',
  styleUrl: './setup-wizard.component.scss'
})
export class SetupWizardComponent implements OnInit {
  readonly canceled = output<void>();
  readonly accepted = output<'seeding' | 'restarting' | 'normal'>();
  private readonly dialog = inject(MatDialog);

  protected readonly steps: { key: SetupStep; label: string; singular: string; description: string }[] = [
    { key: 'machine', label: 'Machines', singular: 'machine', description: 'Add the equipment and its network addresses.' },
    { key: 'item', label: 'Items', singular: 'item', description: 'Add the products your laundry processes.' },
    { key: 'operator', label: 'Operators', singular: 'operator', description: 'Add the people who sign in at the machines.' },
    { key: 'shift', label: 'Shifts', singular: 'shift', description: 'Set the days, hours, and breaks for each shift.' },
    { key: 'user', label: 'Users', singular: 'user', description: 'Create sign-in accounts for ChiTrac. Include an active site administrator.' }
  ];
  protected readonly draft: WizardDraft = { machine: [], item: [], operator: [], shift: [], user: [] };
  protected readonly minPasswordLength = 6;
  protected readonly maxPasswordLength = 64;
  protected options: WizardOptions<WizardDraft> | null = null;
  protected error = '';
  protected busy = false;
  protected stepIndex = 0;
  protected shiftEditor: { index: number; initial: (Omit<ShiftDocument, 'breaks'> & { breaks: DraftShift['breaks'] }) | null } | null = null;
  protected userEditor: { index: number; draft: DraftUser; confirmation: string } | null = null;

  protected get step() { return this.steps[this.stepIndex]; }
  protected get isReview(): boolean { return this.stepIndex === this.steps.length; }
  protected get editorOpen(): boolean { return this.shiftEditor !== null || this.userEditor !== null; }

  protected isConfigured(step: SetupStep): boolean { return this.options?.configured.includes(step) ?? false; }

  ngOnInit(): void { void this.loadOptions(); }

  protected async loadOptions(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      this.updateOptions(await openCustomSetup<WizardDraft>());
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not open custom setup.';
    } finally {
      this.busy = false;
    }
  }

  private updateOptions(options: WizardOptions<WizardDraft>): void {
    this.options = options;
    if (options.pending) {
      this.draft.user = [];
      this.stepIndex = this.steps.length;
    }
  }

  protected exit(): void {
    if (this.busy) return;
    if (!this.options?.pending && Object.values(this.draft).some(rows => rows.length) && !window.confirm('Discard this setup draft?')) return;
    this.canceled.emit();
  }

  protected goTo(index: number): void {
    if (this.busy || this.editorOpen || this.options?.pending) return;
    this.error = '';
    this.stepIndex = index;
    requestAnimationFrame(() => document.getElementById('wizard-title')?.focus());
  }

  protected canAdvance(step: SetupStep): boolean {
    if (this.isConfigured(step)) return true;
    if (step !== 'user') return this.draft[step].length > 0;
    return this.draft.user.some(user => user.active && user.role === this.options?.roles[0]) &&
      this.draft.user.every(user => user.usesDefaultPassword || this.validPassword(user.password));
  }

  private validPassword(password?: string): boolean {
    const length = password?.length ?? 0;
    return length >= this.minPasswordLength && length <= this.maxPasswordLength;
  }

  protected reviewDetail(step: SetupStep): string {
    if (this.isConfigured(step)) return 'Keep existing configuration';
    return this.options?.pending ? `${this.options.planCounts?.[step] ?? 0} confirmed` : `${this.draft[step].length} to add`;
  }

  protected loadStepDefaults(): void {
    const key = this.step.key;
    const rows = this.options?.templates[key];
    if (!rows || this.isConfigured(key) || this.editorOpen) return;
    if (this.draft[key].length && !window.confirm(`Replace this step’s draft ${this.step.label.toLowerCase()} with defaults?`)) return;
    this.replaceRows(key, rows);
    this.error = '';
  }

  private replaceRows<K extends SetupStep>(key: K, rows: WizardDraft[K]): void {
    this.draft[key] = structuredClone(rows);
  }

  protected rowLabel(row: DraftRow): string {
    if ('username' in row) return row.username;
    if (this.isReservedOperator(row)) return 'None entered';
    if (typeof row.name === 'string') return row.name;
    if (row.name) return [row.name.first, row.name.surname].filter(Boolean).join(' ');
    return `#${row.id}`;
  }

  protected rowDetail(row: DraftRow): string {
    if ('username' in row) {
      if (row.usesDefaultPassword) return `${row.role} · Uses default password`;
      return `${row.role}${row.password ? '' : ' · Password needed'}`;
    }
    if (this.isReservedOperator(row)) return 'ID 0 · Reserved';
    return `ID ${row.id}`;
  }

  protected isReservedOperator(row: DraftRow): boolean { return this.step.key === 'operator' && 'id' in row && row.id === 0; }

  protected remove(index: number): void { this.draft[this.step.key].splice(index, 1); }

  protected async edit(index = -1): Promise<void> {
    this.error = '';
    switch (this.step.key) {
      case 'machine': {
        const existing = this.draft.machine[index];
        const data = existing || { id: this.nextId('machine', 1), name: '', active: true, lanes: [1], stations: [1], polled: false, type: '' };
        const result = await firstValueFrom(this.dialog.open<MachineDialogCuComponent, typeof data, MachineConfig>(MachineDialogCuComponent, { data: structuredClone(data) }).afterClosed());
        if (result) this.saveRow(this.draft.machine, index, result);
        break;
      }
      case 'item': {
        const data = { ...(this.draft.item[index] ?? { id: this.nextId('item', 1), name: '', active: true, standard: 0 }), draftMode: true };
        const result = await firstValueFrom(this.dialog.open<ItemDialogCuComponent, typeof data, ItemConfig & { draftMode?: boolean; applyAfterMachinesOffline?: boolean }>(ItemDialogCuComponent, { data: structuredClone(data) }).afterClosed());
        if (result) {
          const { draftMode, photoFile, applyAfterMachinesOffline, ...item } = result;
          this.saveRow(this.draft.item, index, item);
        }
        break;
      }
      case 'operator': {
        const existing = this.draft.operator[index];
        if (existing?.id === 0) return;
        const data = existing ?? { id: this.nextId('operator', 100000), name: '', active: true };
        const result = await firstValueFrom(this.dialog.open<OperatorDialogCuComponent, typeof data, OperatorConfig>(OperatorDialogCuComponent, { data: structuredClone(data) }).afterClosed());
        if (result) this.saveRow(this.draft.operator, index, result);
        break;
      }
      case 'shift': {
        const row = this.draft.shift[index];
        this.shiftEditor = { index, initial: row ? { ...structuredClone(row), _id: String(row.id) } : null };
        break;
      }
      case 'user': {
        const row = this.draft.user[index];
        const role = this.options?.roles[this.draft.user.length ? 2 : 0] ?? '';
        this.userEditor = { index, draft: row ? { ...row } : { username: '', role, active: true }, confirmation: row?.password ?? '' };
        break;
      }
    }
  }

  private nextId(key: Exclude<SetupStep, 'user'>, start: number): number {
    const ids = new Set(this.draft[key].map(row => row.id));
    while (ids.has(start)) start++;
    return start;
  }

  private saveRow<T>(rows: T[], index: number, row: T): void {
    if (index < 0) rows.push(row);
    else rows.splice(index, 1, row);
  }

  protected saveShift(payload: ShiftDefinitionPayload): void {
    const editor = this.shiftEditor;
    if (!editor) return;
    const id = this.draft.shift[editor.index]?.id ?? this.nextId('shift', 1);
    const { active, activeDays, breaks, startTime, endTime } = payload;
    this.saveRow(this.draft.shift, editor.index, { id, name: payload.name || `Shift ${id}`, active, activeDays, breaks, startTime, endTime });
    this.shiftEditor = null;
  }

  protected saveUser(): void {
    if (!this.userEditor) return;
    const { index, draft, confirmation } = this.userEditor;
    if (draft.username.trim().length < 4 || !draft.role) {
      this.error = 'Enter a username and select a role.';
      return;
    }
    if (!draft.usesDefaultPassword && !this.validPassword(draft.password)) {
      this.error = `Enter a password between ${this.minPasswordLength} and ${this.maxPasswordLength} characters.`;
      return;
    }
    if (!draft.usesDefaultPassword && draft.password !== confirmation) {
      this.error = 'The passwords do not match.';
      return;
    }
    this.saveRow(this.draft.user, index, { ...draft, username: draft.username.trim() });
    this.userEditor = null;
    this.error = '';
  }

  protected canUseDefaultPassword(username: string): boolean {
    return this.options?.templates.user?.some(user => user.username === username.trim()) ?? false;
  }

  protected changeUsername(username: string): void {
    if (!this.userEditor) return;
    this.userEditor.draft.username = username;
    if (!this.canUseDefaultPassword(username)) this.userEditor.draft.usesDefaultPassword = false;
  }

  protected changeDefaultPassword(usesDefaultPassword: boolean): void {
    if (!this.userEditor) return;
    this.userEditor.draft.usesDefaultPassword = usesDefaultPassword;
    if (usesDefaultPassword) {
      delete this.userEditor.draft.password;
      this.userEditor.confirmation = '';
    }
  }

  protected async submit(): Promise<void> {
    const options = this.options;
    if (!options || this.busy || (!options.pending && !this.steps.every(step => this.canAdvance(step.key)))) return;
    this.busy = true;
    this.error = '';
    try {
      this.accepted.emit(await saveCustomSetup(this.draft, options.pending));
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not save the configuration.';
      if (error instanceof SetupRequestError && error.step) {
        this.stepIndex = this.steps.findIndex(step => step.key === error.step);
      } else {
        // After a failed database write the server may have a saved plan to resume.
        try {
          const mode = await readStartupMode();
          if (mode !== 'setup') {
            this.accepted.emit(mode);
            return;
          }
          const latest = await openCustomSetup<WizardDraft>();
          if (latest.pending) this.updateOptions(latest);
        } catch { /* Leave the current draft and error visible. */ }
      }
    } finally {
      this.busy = false;
    }
  }
}
