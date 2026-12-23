import { Component, OnInit, output, viewChild } from '@angular/core';
import { WizardProgressComponent } from '../components/wizard-progress/wizard-progress.component';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { ItemGridComponent } from '../item-grid/item-grid.component';
import { MachineGridComponent } from '../machine-grid/machine-grid.component';
import { OperatorGridComponent } from '../operator-grid/operator-grid.component';
import { ShiftSettingsComponent } from '../shift-management/shift-settings.component';
import { UserManagementComponent } from '../user-management/user-management.component';
import type { ItemConfig } from '../shared/models/item.model';
import type { MachineConfig } from '../shared/models/machine.model';
import type { OperatorConfig } from '../shared/models/operator.model';
import { openCustomSetup, readStartupMode, saveCustomSetup, SetupRequestError, type SetupStep, type WizardOptions } from './setup-api';
import { SetupDraft, type DraftShift, type DraftUser } from './setup-draft';

interface WizardRows {
  machine: MachineConfig;
  item: ItemConfig;
  operator: OperatorConfig;
  shift: DraftShift;
  user: DraftUser;
}
type WizardDraft = { [K in SetupStep]: WizardRows[K][] };

@Component({
  selector: 'app-setup-wizard',
  imports: [MatButtonModule, MatIconModule, WizardProgressComponent, MachineGridComponent, ItemGridComponent, OperatorGridComponent, ShiftSettingsComponent, UserManagementComponent],
  templateUrl: './setup-wizard.component.html',
  styleUrl: './setup-wizard.component.scss'
})
export class SetupWizardComponent implements OnInit {
  readonly canceled = output<void>();
  readonly accepted = output<'seeding' | 'restarting' | 'normal'>();

  protected readonly steps: { key: SetupStep; label: string }[] = [
    { key: 'machine', label: 'Machines' },
    { key: 'item', label: 'Items' },
    { key: 'operator', label: 'Operators' },
    { key: 'shift', label: 'Shifts' },
    { key: 'user', label: 'Users' }
  ];
  protected readonly progressSteps = [...this.steps.map(({ label }) => label), 'Review'];
  private readonly draft: WizardDraft = { machine: [], item: [], operator: [], shift: [], user: [] };
  protected readonly machineDraft = this.collection('machine');
  protected readonly itemDraft = this.collection('item');
  protected readonly operatorDraft = this.collection('operator');
  protected readonly shiftDraft = this.collection('shift');
  protected readonly userDraft = this.collection('user');
  protected options: WizardOptions<WizardDraft> | null = null;
  protected error = '';
  protected busy = false;
  protected stepIndex = 0;
  private furthestStep = 0;

  protected get lastReachableStep(): number {
    const invalid = this.steps.findIndex(step => !this.canAdvance(step.key));
    return invalid < 0 ? this.furthestStep : Math.min(this.furthestStep, invalid);
  }
  protected editorOpen = false;
  private readonly shiftSettings = viewChild(ShiftSettingsComponent);

  protected get step() { return this.steps[this.stepIndex]; }
  protected get isReview(): boolean { return this.stepIndex === this.steps.length; }

  private collection<K extends SetupStep>(key: K): SetupDraft<WizardRows[K]> {
    return new SetupDraft<WizardRows[K]>(
      () => this.isConfigured(key) ? this.options?.existing?.[key] ?? [] : this.draft[key],
      rows => { Object.assign(this.draft, { [key]: rows }); this.error = ''; },
      () => this.options?.templates[key],
      () => this.isConfigured(key)
    );
  }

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

  protected goTo(index: number, advance = false): void {
    if (this.busy || this.options?.pending || index === this.stepIndex || index < 0 || index > this.steps.length) return;
    if (index > this.lastReachableStep &&
        !(advance && index === this.stepIndex + 1 && this.steps.slice(0, index).every(step => this.canAdvance(step.key)))) return;
    if (this.editorOpen) {
      if (index >= this.stepIndex) return;
      this.shiftSettings()?.cancelEditor();
      if (this.editorOpen) return;
    }
    this.error = '';
    this.stepIndex = index;
    this.furthestStep = Math.max(this.furthestStep, index);
    requestAnimationFrame(() => document.getElementById('wizard-title')?.focus());
  }

  protected canAdvance(step: SetupStep): boolean {
    if (this.isConfigured(step)) return true;
    if (step !== 'user') return this.draft[step].length > 0;
    return this.draft.user.some(user => user.active) &&
      this.draft.user.every(user => this.validPassword(user.password));
  }

  private validPassword(password?: string): boolean {
    const length = password?.length ?? 0;
    return length >= 6 && length <= 64;
  }

  protected reviewDetail(step: SetupStep): string {
    if (this.isConfigured(step)) return 'Keep existing configuration';
    return this.options?.pending ? `${this.options.planCounts?.[step] ?? 0} confirmed` : `${this.draft[step].length} to add`;
  }

  protected async submit(): Promise<void> {
    const options = this.options;
    if (!options || this.busy || (!options.pending && !this.steps.every(step => this.canAdvance(step.key)))) return;
    this.busy = true;
    this.error = '';
    try {
      const result = await saveCustomSetup(this.draft, options.pending);
      if (result === 'setup') {
        this.updateOptions(await openCustomSetup<WizardDraft>());
        if (!this.options?.pending) this.stepIndex = this.steps.findIndex(step => step.key === 'user');
      } else {
        this.accepted.emit(result);
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Could not save the configuration.';
      if (error instanceof SetupRequestError && error.step) {
        this.stepIndex = this.steps.findIndex(step => step.key === error.step);
      } else {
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
