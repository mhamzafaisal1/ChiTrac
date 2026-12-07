import { Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators
} from '@angular/forms';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';

import { MachineConfig, MIN_MACHINE_SERIAL } from '../shared/models/machine.model';

const ADDRESS_LIST_PATTERN = /^\s*[1-9]\d*\s*(,\s*[1-9]\d*\s*)*$/;

export function addressListValidator(maxEntries = 8): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const value = String(control.value ?? '').trim();
    if (!value) return null;
    if (!ADDRESS_LIST_PATTERN.test(value)) return { addressList: true };

    const entryCount = value.split(',').length;
    return entryCount > maxEntries
      ? { maxAddresses: { max: maxEntries, actual: entryCount } }
      : null;
  };
}

@Component({
  selector: 'app-machine-dialog-cu',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatDialogClose,
    MatSlideToggleModule
  ],
  templateUrl: './machine-dialog-cu.component.html',
  styleUrl: './machine-dialog-cu.component.scss'
})
export class MachineDialogCuComponent implements OnInit {
  readonly dialogRef = inject(MatDialogRef<MachineDialogCuComponent>);
  readonly dialogData = inject(MAT_DIALOG_DATA);

  machine: MachineConfig;
  machineName = '';
  error: { message?: string; fieldErrors?: Record<string, string> } | null = null;
  machineFormGroup: FormGroup;

  private formatIpAddress(ipAddress: any): string {
    if (!ipAddress) return '';
    if (typeof ipAddress === 'string') return ipAddress;
    return [
      ipAddress.firstOctet,
      ipAddress.secondOctet,
      ipAddress.thirdOctet,
      ipAddress.fourthOctet
    ].join('.');
  }

  private formatAddresses(values: number[] | number | null | undefined): string {
    if (Array.isArray(values)) return values.join(', ');
    if (Number.isFinite(Number(values)) && Number(values) > 0) {
      return Array.from({ length: Number(values) }, (_, index) => index + 1).join(', ');
    }
    return '';
  }

  private parseIpAddress(value: string) {
    const [firstOctet, secondOctet, thirdOctet, fourthOctet] = value.split('.').map(Number);
    return { firstOctet, secondOctet, thirdOctet, fourthOctet };
  }

  private parseAddresses(value: string): number[] {
    return [...new Set(
      String(value)
        .split(',')
        .map(part => Number(part.trim()))
        .filter(part => Number.isInteger(part) && part > 0)
    )].sort((a, b) => a - b);
  }

  ngOnInit(): void {
    if (this.dialogData.error) {
      this.error = { ...this.dialogData.error };
      delete this.dialogData.error;
    }

    const { editingDraft, ...fields } = this.dialogData;
    this.machine = fields;
    this.machineName = this.machine.name || '';
    this.machineFormGroup = new FormGroup({
      id: new FormControl(this.machine.id, [
        Validators.required,
        control => {
          const id = control.value;
          if (this.machine._id && id === this.machine.id) return null;
          return Number.isSafeInteger(id) && id >= MIN_MACHINE_SERIAL ? null : { machineSerial: true };
        }
      ]),
      name: new FormControl(this.machine.name, [
        Validators.required,
        Validators.minLength(2)
      ]),
      ipAddress: new FormControl(this.formatIpAddress(this.machine.ipAddress), [
        Validators.required,
        Validators.pattern(
          /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
        )
      ]),
      lanes: new FormControl(this.formatAddresses(this.machine.lanes), [
        Validators.required,
        addressListValidator()
      ]),
      stations: new FormControl(this.formatAddresses(this.machine.stations), [
        Validators.required,
        addressListValidator()
      ]),
      type: new FormControl(this.machine.type ?? ''),
      polled: new FormControl(!!this.machine.polled),
      simulated: new FormControl(!!this.machine.simulated),
      active: new FormControl(!!this.machine.active)
    });

    Object.keys(this.error?.fieldErrors || {}).forEach(field => {
      const control = this.machineFormGroup.get(field);
      control?.setErrors({ ...(control.errors || {}), duplicate: true });
      control?.markAsTouched();
    });

    this.dialogRef.backdropClick().subscribe(() => {
      if (this.machineFormGroup.pristine) this.dialogRef.close();
    });
  }

  getDuplicateError(field: string): string {
    return this.error?.fieldErrors?.[field] || '';
  }

  submit(): void {
    if (this.machineFormGroup.invalid) return;

    const values = this.machineFormGroup.getRawValue();
    this.dialogRef.close({
      ...this.machine,
      id: Number(values.id),
      name: String(values.name).trim(),
      ipAddress: this.parseIpAddress(String(values.ipAddress).trim()),
      lanes: this.parseAddresses(values.lanes),
      stations: this.parseAddresses(values.stations),
      type: String(values.type ?? '').trim(),
      polled: !!values.polled,
      simulated: !!values.simulated,
      active: !!values.active,
    });
  }
}
