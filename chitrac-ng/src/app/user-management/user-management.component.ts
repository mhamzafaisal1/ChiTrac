import { Component, Input, OnInit, TemplateRef, ViewChild, inject } from '@angular/core';
import { DraftUser, SetupDraft } from '../setup/setup-draft';
import { SettingsService } from '../services/settings.service';
import { CommonModule } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDividerModule } from '@angular/material/divider';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';

import {
  ManagedUser,
  UserManagementService,
  UserRoleOption,
  UserSaveRequest
} from '../services/user-management.service';
import { UserService } from '../user.service';
import { BaseTableColumnOptions, BaseTableComponent } from '../components/base-table/base-table.component';
import { PageLoadStateComponent } from '../components/page-load-state/page-load-state.component';

const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

@Component({
  selector: 'app-user-management',
  imports: [
    PageLoadStateComponent,
    BaseTableComponent,
    CommonModule,
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatDividerModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatDialogModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatSnackBarModule,
    MatTooltipModule
  ],
  templateUrl: './user-management.component.html',
  styleUrl: './user-management.component.scss'
})
export class UserManagementComponent implements OnInit {
  @Input() setupDraft?: SetupDraft<DraftUser>;
  @Input() setupRoles: string[] = [];
  @Input() setupDefaultUsers: string[] = [];
  protected draftDefaultPassword = false;
  private readonly settings = inject(SettingsService);
  users: ManagedUser[] = [];
  readonly displayedColumns = ['Username', 'Email', 'Level', 'Status', 'Updated', 'Actions'];
  readonly pageSizes = [10, 25, 50];
  readonly rowIdentity = (user: ManagedUser) => user._id;
  readonly columnOptions: Record<string, BaseTableColumnOptions<ManagedUser>> = {
    Username: { field: 'username' },
    Email: { valueGetter: ({ data }) => data?.email || '-', minWidth: 180 },
    Level: { valueGetter: ({ data }) => data?.permissions?.level ?? '-' },
    Status: { valueGetter: ({ data }) => data?.active === false ? 'Inactive' : 'Active', minWidth: 116 },
    Updated: {
      valueGetter: ({ data }) => data?.updatedAt ? new Date(data.updatedAt).getTime() : null,
      valueFormatter: ({ value }) => this.formatDate(value == null ? null : new Date(value)),
      getQuickFilterText: ({ value }) => this.formatDate(value == null ? null : new Date(value)),
      minWidth: 200,
    },
    Actions: { sortable: false, minWidth: 136 },
  };
  selectedUser: ManagedUser | null = null;
  isSaving = false;
  isSendingReset = false;
  isLoading = false;
  currentPermissionLevel = 3;
  roleOptions: UserRoleOption[] = [];
  private userDialogRef: MatDialogRef<unknown> | null = null;

  userFormGroup = new FormGroup({
    username: new FormControl('', [Validators.required, Validators.minLength(4)]),
    email: new FormControl('', [Validators.pattern(EMAIL_PATTERN)]),
    role: new FormControl('', [Validators.required]),
    active: new FormControl(true),
    password: new FormControl('', [Validators.minLength(6), Validators.maxLength(64)]),
    confirmPassword: new FormControl('')
  });

  @ViewChild('userDialog') userDialog!: TemplateRef<unknown>;

  constructor(
    private userManagementService: UserManagementService,
    private userService: UserService,
    private snackBar: MatSnackBar,
    private dialog: MatDialog
  ) {}

  ngOnInit(): void {
    this.userFormGroup.valueChanges.subscribe(() => {
      if (this.draftDefaultPassword && !this.canUseDefaultPassword) this.setDefaultPassword(false);
      this.validatePasswordConfirmation();
    });
    if (this.setupDraft) {
      this.currentPermissionLevel = 0;
      this.roleOptions = this.setupRoles.map((name, level) => ({ name, level }));
      this.refreshDraft();
      return;
    }
    this.userService.user.subscribe(user => {
      this.currentPermissionLevel = this.userService.getPermissionLevel(user);
    });
    this.loadUsers();
  }

  private refreshDraft(): void {
    this.users = (this.setupDraft?.read() ?? []).map<ManagedUser>(row => ({
      _id: row.username, username: row.username, email: row.email ?? '', role: row.role, active: row.active,
      permissions: { level: this.setupRoles.indexOf(row.role) }, groups: [], restrictions: [],
      createdAt: null, updatedAt: null,
    }));
    this.selectedUser = null;
  }

  loadDraftDefaults(): void {
    this.setupDraft?.loadDefaults();
    this.refreshDraft();
  }

  protected selectUser(user: ManagedUser): void {
    if (this.setupDraft) this.selectedUser = user;
    else this.editUser(user);
  }

  private selectedDraftUser(): DraftUser | undefined {
    return this.setupDraft?.read().find(user => user.username === this.selectedUser?._id);
  }

  protected hasDefaultPassword(user: ManagedUser): boolean {
    return this.setupDraft?.read().some(row => row.username === user._id && row.usesDefaultPassword) ?? false;
  }

  protected get canUseDefaultPassword(): boolean {
    return Boolean(this.setupDraft && this.setupDefaultUsers.includes(this.userFormGroup.controls.username.value?.trim() ?? ''));
  }

  protected setDefaultPassword(enabled: boolean): void {
    this.draftDefaultPassword = enabled;
    if (enabled) this.userFormGroup.patchValue({ password: '', confirmPassword: '' }, { emitEvent: false });
    this.configurePasswordValidators(!enabled && !this.selectedDraftUser()?.password);
  }

  loadUsers(): void {
    this.isLoading = true;
    this.userManagementService.getUsers().subscribe({
      next: (res) => {
        this.users = res.users;
        this.roleOptions = res.roles || [];
        this.isLoading = false;
      },
      error: (err) => {
        this.isLoading = false;
        this.showError(err, 'Failed to load users');
      }
    });
  }

  newUser(): void {
    if (this.setupDraft?.locked()) return;
    this.selectedUser = null;
    this.resetUserForm();
    this.openUserDialog();
  }

  clearUserForm(): void {
    this.resetUserForm();
  }

  closeUserDialog(): void {
    this.userDialogRef?.close();
  }

  private resetUserForm(): void {
    this.draftDefaultPassword = false;
    this.configurePasswordValidators(true);
    this.userFormGroup.reset({
      username: '',
      email: '',
      role: this.getRoleForLevel(this.currentPermissionLevel),
      active: true,
      password: '',
      confirmPassword: ''
    });
  }

  editUser(user: ManagedUser): void {
    if (this.setupDraft?.locked()) return;
    this.selectedUser = user;
    this.configurePasswordValidators(false);
    this.userFormGroup.reset({
      username: user.username,
      email: user.email || '',
      role: this.getAvailableRoleName(user),
      active: user.active !== false,
      password: '',
      confirmPassword: ''
    });
    if (this.setupDraft) this.setDefaultPassword(Boolean(this.selectedDraftUser()?.usesDefaultPassword));
    this.openUserDialog();
  }

  saveUser(): void {
    if (this.setupDraft?.locked()) return;
    if (this.userFormGroup.invalid) {
      this.userFormGroup.markAllAsTouched();
      return;
    }

    const value = this.userFormGroup.value;
    const password = `${value.password || ''}`;
    if (password !== `${value.confirmPassword || ''}`) {
      this.validatePasswordConfirmation();
      this.userFormGroup.get('confirmPassword')?.markAsTouched();
      return;
    }

    const payload: UserSaveRequest = {
      username: `${value.username || ''}`.trim(),
      email: `${value.email || ''}`.trim(),
      role: `${value.role || ''}`.trim(),
      active: value.active !== false
    };

    if (password) {
      payload.password = password;
      payload.confirmPassword = `${value.confirmPassword || ''}`;
    }

    if (this.setupDraft) {
      const previous = this.selectedDraftUser();
      const next: DraftUser = {
        username: payload.username,
        email: payload.email,
        role: payload.role ?? '',
        active: payload.active !== false,
        ...(this.draftDefaultPassword ? { usesDefaultPassword: true } : { password: payload.password || previous?.password }),
      };
      this.setupDraft.save(previous ?? null, next);
      this.closeUserDialog();
      this.refreshDraft();
      return;
    }

    if (!this.selectedUser && !payload.password) {
      this.userFormGroup.get('password')?.setErrors({ required: true });
      this.userFormGroup.get('password')?.markAsTouched();
      return;
    }

    this.isSaving = true;
    const request$ = this.selectedUser
      ? this.userManagementService.updateUser(this.selectedUser._id, payload)
      : this.userManagementService.createUser(payload);

    request$.subscribe({
      next: (res) => {
        this.isSaving = false;
        this.applySavedUser(res.user);
        this.editUser(res.user);
        this.closeUserDialog();
        this.snackBar.open('User saved', 'Close', { duration: 3000 });
      },
      error: (err) => {
        this.isSaving = false;
        this.showError(err, 'Failed to save user');
      }
    });
  }

  sendPasswordReset(): void {
    if (this.setupDraft) return;
    const user = this.selectedUser;
    if (!user || !user.email || this.isSendingReset) return;
    if (!confirm(`Email a password reset link to ${user.email}?`)) return;

    this.isSendingReset = true;
    this.userManagementService.sendPasswordReset(user._id).subscribe({
      next: () => {
        this.isSendingReset = false;
        this.snackBar.open(`Password reset email sent to ${user.email}`, 'Close', { duration: 4000 });
      },
      error: (err) => {
        this.isSendingReset = false;
        this.showError(err, 'Failed to send password reset email');
      }
    });
  }

  deleteUser(user: ManagedUser): void {
    if (this.setupDraft?.locked()) return;
    if (!confirm(`Delete ${user.username}?`)) return;
    if (this.setupDraft) {
      const previous = this.setupDraft.read().find(row => row.username === user._id);
      if (previous) this.setupDraft.remove(previous);
      this.refreshDraft();
      return;
    }

    this.userManagementService.deleteUser(user._id).subscribe({
      next: () => {
        this.snackBar.open('User deleted', 'Close', { duration: 3000 });
        this.loadUsers();
        if (this.selectedUser?._id === user._id) {
          this.selectedUser = null;
          this.closeUserDialog();
        }
      },
      error: (err) => this.showError(err, 'Failed to delete user')
    });
  }

  formatDate(date: Date | null): string {
    if (!date) return '-';
    return this.settings.formatTime(date, { year: 'numeric', month: 'short', day: 'numeric', second: '2-digit' });
  }

  get availableRoleOptions(): UserRoleOption[] {
    return this.roleOptions.filter(option => option.level >= this.currentPermissionLevel);
  }

  private getRoleForLevel(level: number): string {
    return this.availableRoleOptions.find(option => option.level === level)?.name
      || this.availableRoleOptions[0]?.name
      || '';
  }

  private getAvailableRoleName(user: ManagedUser): string {
    const byName = this.availableRoleOptions.find(
      option => option.name.toLowerCase() === `${user.role || ''}`.toLowerCase()
    );
    return byName?.name || this.getRoleForLevel(user.permissions?.level ?? this.currentPermissionLevel);
  }

  private configurePasswordValidators(required: boolean): void {
    const password = this.userFormGroup.get('password');
    const confirmation = this.userFormGroup.get('confirmPassword');
    password?.setValidators([
      ...(required ? [Validators.required] : []),
      Validators.minLength(6),
      Validators.maxLength(64)
    ]);
    confirmation?.setValidators(required ? [Validators.required] : []);
    password?.updateValueAndValidity({ emitEvent: false });
    confirmation?.updateValueAndValidity({ emitEvent: false });
  }

  private validatePasswordConfirmation(): void {
    const password = this.userFormGroup.get('password');
    const confirmation = this.userFormGroup.get('confirmPassword');
    if (!password || !confirmation) return;

    const errors = { ...(confirmation.errors || {}) };
    if (`${password.value || ''}` !== `${confirmation.value || ''}`) {
      errors['passwordMismatch'] = true;
    } else {
      delete errors['passwordMismatch'];
    }
    confirmation.setErrors(Object.keys(errors).length ? errors : null, { emitEvent: false });
  }

  private applySavedUser(user: ManagedUser): void {
    const index = this.users.findIndex(x => x._id === user._id);
    this.users = index >= 0
      ? [...this.users.slice(0, index), user, ...this.users.slice(index + 1)]
      : [...this.users, user];
  }

  private openUserDialog(): void {
    if (this.userDialogRef) {
      return;
    }

    this.userDialogRef = this.dialog.open(this.userDialog, {
      width: '460px',
      maxWidth: 'calc(100vw - 32px)',
      disableClose: this.isSaving || this.isSendingReset,
      autoFocus: 'first-tabbable'
    });

    this.userDialogRef.afterClosed().subscribe(() => {
      this.userDialogRef = null;
    });
  }

  private showError(err: any, fallback: string): void {
    const message = err?.error?.error || err?.error?.message || err?.message || fallback;
    this.snackBar.open(message, 'Close', { duration: 5000 });
  }
}
