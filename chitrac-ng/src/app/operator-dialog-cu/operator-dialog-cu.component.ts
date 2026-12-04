import { Component, DestroyRef, inject, OnInit, EventEmitter, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule, FormControl, FormGroup, ReactiveFormsModule, Validators, FormArray, FormBuilder } from '@angular/forms';

import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatIconModule } from '@angular/material/icon';

/*** Model Imports */
import { OperatorConfig, NameObject } from '../shared/models/operator.model';

@Component({
    selector: 'app-operator-dialog-cu',
    imports: [
        CommonModule,
        MatFormFieldModule,
        MatInputModule,
        FormsModule,
        ReactiveFormsModule,
        MatButtonModule,
        MatDialogTitle,
        MatDialogContent,
        MatDialogActions,
        MatDialogClose,
        MatSlideToggleModule,
        MatIconModule
    ],
    templateUrl: './operator-dialog-cu.component.html',
    styleUrl: './operator-dialog-cu.component.scss'
})

export class OperatorDialogCuComponent implements OnInit {
  @Output() submitEvent = new EventEmitter<OperatorConfig>();

  readonly dialogRef = inject(MatDialogRef<OperatorDialogCuComponent>);
  readonly dialogData = inject(MAT_DIALOG_DATA);
  private readonly destroyRef = inject(DestroyRef);
  operator: OperatorConfig;
  operatorName: string;
  error: any = null;
  
  useComplexName: boolean = false;
  operatorFormGroup: FormGroup;
  complexNameFormGroup: FormGroup;
  private fb = new FormBuilder();

  ngOnInit() {
    if (this.dialogData.error) {
      this.error = Object.assign({}, this.dialogData.error);
      delete this.dialogData.error;
    }
    const { editingDraft, ...data } = this.dialogData;
    this.operator = Object.assign({}, data);
    
    // Check if name is already a complex object
    const nameIsObject = typeof this.operator.name === 'object' && this.operator.name !== null;
    this.useComplexName = nameIsObject;
    
    if ((this.operator._id || editingDraft) && typeof this.operator.name === 'string') {
      this.operatorName = this.operator.name;
    } else if ((this.operator._id || editingDraft) && nameIsObject) {
      const nameObj = this.operator.name as NameObject;
      this.operatorName = [nameObj.first, nameObj.surname].filter(Boolean).join(' ') || 'Unknown';
    }
    
    // Initialize simple name form
    const simpleName = typeof this.operator.name === 'string' ? this.operator.name : '';
    // Only require name field if NOT using complex mode
    const nameValidators = this.useComplexName ? [] : [Validators.required, Validators.minLength(4)];
    this.operatorFormGroup = new FormGroup({
      id: new FormControl(this.operator.id, [Validators.required, Validators.min(100000)]),
      name: new FormControl(simpleName, nameValidators),
      active: new FormControl(this.operator.active)
    });

    // Initialize complex name form
    const nameObj: NameObject = nameIsObject ? this.operator.name as NameObject : {};
    const additionalSurnamesArray = (nameObj.additionalSurnames || []).map((surname: string) => this.fb.control(surname));
    
    this.complexNameFormGroup = this.fb.group({
      first: [nameObj.first || '', Validators.required],
      surname: [nameObj.surname || '', Validators.required],
      prefix: [nameObj.prefix || ''],
      suffix: [nameObj.suffix || ''],
      middle: [nameObj.middle || ''],
      middleInitial: [nameObj.middleInitial || ''],
      additionalSurnames: this.fb.array(additionalSurnamesArray),
      lastFirst: [nameObj.lastFirst || false]
    });
    this.connectMiddleNameFields();

    if (this.error) {
      this.operatorFormGroup.markAsDirty();
      this.complexNameFormGroup.markAsDirty();
    }
  }

  private connectMiddleNameFields(): void {
    const middleName = this.complexNameFormGroup.get('middle');
    const middleInitial = this.complexNameFormGroup.get('middleInitial');
    const initialOf = (name: string) => Array.from(name.trim())[0] ?? '';
    const quiet = { emitEvent: false };

    if (middleName.value.trim()) {
      if (!middleInitial.value.trim()) middleInitial.setValue(initialOf(middleName.value), quiet);
      middleInitial.disable(quiet);
    } else if (middleInitial.value.trim()) {
      middleName.disable(quiet);
    }

    middleName.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(name => {
      const initial = initialOf(name);
      middleInitial.setValue(initial, quiet);
      if (initial) middleInitial.disable(quiet);
      else middleInitial.enable(quiet);
    });
    middleInitial.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(initial => {
      if (initial.trim()) middleName.disable(quiet);
      else middleName.enable(quiet);
    });
  }

  toggleComplexName() {
    this.useComplexName = !this.useComplexName;
    
    // Update validators based on mode
    const nameControl = this.operatorFormGroup.get('name');
    if (this.useComplexName) {
      // Complex mode: remove required validator from simple name
      nameControl?.clearValidators();
      nameControl?.updateValueAndValidity();
      
      const name = nameControl.value?.trim();
      const { first, surname } = this.complexNameFormGroup.getRawValue();
      if (name && !first && !surname) {
        const [firstName, ...lastName] = name.split(/\s+/);
        this.complexNameFormGroup.patchValue({ first: firstName, surname: lastName.join(' ') });
      }
    } else {
      // Simple mode: restore required validators
      nameControl?.setValidators([Validators.required, Validators.minLength(4)]);
      nameControl?.updateValueAndValidity();
    }
  }

  get isFormValid(): boolean {
    return this.operatorFormGroup.valid && (!this.useComplexName || this.complexNameFormGroup.valid);
  }

  submitOperator(): void {
    if (!this.isFormValid) return;
    const values = this.operatorFormGroup.getRawValue();
    const name = this.useComplexName ? this.complexNameFormGroup.getRawValue() : values.name;
    this.submitEvent.emit(Object.assign(this.operator, { id: values.id, active: values.active, name }));
  }

  get additionalSurnamesFormArray(): FormArray {
    return this.complexNameFormGroup.get('additionalSurnames') as FormArray;
  }

  addAdditionalSurname() {
    this.additionalSurnamesFormArray.push(this.fb.control(''));
  }

  removeAdditionalSurname(index: number) {
    this.additionalSurnamesFormArray.removeAt(index);
  }

}
