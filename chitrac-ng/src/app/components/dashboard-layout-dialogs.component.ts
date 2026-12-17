import { isDashboardPhone } from '../services/dashboard-default';
import { CommonModule } from '@angular/common';
import { Component, DestroyRef, Inject, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { finalize } from 'rxjs';
import { SettingsService } from '../services/settings.service';
import { Dashboard, LayoutByDashboard, NamedLayout, LayoutReference, LayoutScope } from '../services/dashboard-layout.models';

const dialogStyles = `
  mat-dialog-content > mat-form-field { display: block; width: 100%; margin-top: 0; padding-top: 10px; }
  mat-dialog-content { color: var(--theme-color-text); }
  .scope-label { display: block; margin: 4px 0 8px; }
  .status { display: flex; align-items: center; gap: 12px; padding: 12px 0; }
  .error { color: var(--sg-color-red); white-space: normal; }
  mat-dialog-actions { gap: 8px; flex-wrap: wrap; }
  mat-button-toggle-group { margin-bottom: 12px; }
  mat-slide-toggle { display: block; margin: 12px 0 6px; }
`;
function errorMessage(error: any, fallback: string): string {
  return typeof error?.error?.error === 'string' ? error.error.error : fallback;
}

@Component({standalone:true,imports:[MatDialogModule,MatButtonModule],template:`
  <h2 mat-dialog-title>Replace unsaved changes?</h2>
  <mat-dialog-content>Loading this layout will replace your unsaved layout changes.</mat-dialog-content>
  <mat-dialog-actions align="end"><button mat-button [mat-dialog-close]="false">Cancel</button><button mat-flat-button [mat-dialog-close]="true">Load Layout</button></mat-dialog-actions>
`,styles:[dialogStyles]})
export class ReplaceDashboardLayoutDialogComponent {}

@Component({selector:'app-load-dashboard-layout',standalone:true,
 imports:[CommonModule,FormsModule,MatDialogModule,MatButtonModule,MatFormFieldModule,MatSelectModule,MatProgressSpinnerModule,MatSlideToggleModule],
 template:`
  <h2 mat-dialog-title>Load Layout</h2>
  <mat-dialog-content [attr.aria-busy]="loading || saving">
    <div class="status" *ngIf="loading" role="status"><mat-spinner diameter="24" aria-label="Loading layouts"></mat-spinner>Loading layouts…</div>
    <div *ngIf="listError" role="alert" class="error"><p>{{ listError }}</p><button mat-stroked-button type="button" (click)="loadLibrary()">Retry</button></div>
    <p *ngIf="!loading && !listError && !layouts.length">No saved {{ dashboard }} layouts yet. Create a layout first.</p>
    <mat-form-field appearance="outline" *ngIf="layouts.length">
      <mat-label>{{ title }} layout</mat-label>
      <mat-select [ngModel]="selectedKey" (ngModelChange)="selectLayout($event)" [disabled]="saving || loading" aria-label="{{ title }} layout">
        <mat-option *ngFor="let layout of layouts" [value]="key(layout)">{{ layout.name }} — {{ layout.scope === 'system' ? 'System' : 'User' }}{{ key(layout) === defaultKey ? ' (Default)' : '' }}{{ key(layout) === mobileKey ? ' (Mobile default)' : '' }}</mat-option>
      </mat-select>
    </mat-form-field>
    <ng-container *ngIf="layouts.length">
      <p *ngIf="currentDefault">Current default: {{ currentDefault.name }} ({{ currentDefault.scope === 'system' ? 'System' : 'User' }})</p>
      <mat-slide-toggle [(ngModel)]="setAsDefault" [disabled]="saving || loading || !selectedKey">Set as my default layout</mat-slide-toggle>
      <p *ngIf="selectedKey && selectedKey === defaultKey && !setAsDefault">Loading will clear your default layout.</p>
      <p *ngIf="currentMobile">Current mobile default: {{ currentMobile.name }} ({{ currentMobile.scope === 'system' ? 'System' : 'User' }})</p>
      <mat-slide-toggle [(ngModel)]="setAsMobileDefault" [disabled]="saving || loading || !selectedKey">Set as my default mobile layout</mat-slide-toggle>
      <p *ngIf="selectedKey && selectedKey === mobileKey && !setAsMobileDefault">Loading will clear your mobile default.</p>
      <p>Phones use your mobile default first, then the system mobile default, then the regular layout.</p>
    </ng-container>
    <p *ngIf="error" role="alert" class="error">{{ error }}</p>
    <div class="status" *ngIf="saving" role="status"><mat-spinner diameter="24" aria-label="Loading layout"></mat-spinner>Loading layout…</div>
  </mat-dialog-content>
  <mat-dialog-actions align="end"><button mat-button type="button" [disabled]="saving" (click)="ref.close()">Cancel</button>
    <button mat-flat-button type="button" [disabled]="loading || saving || !selectedKey || !!listError" (click)="load()">Load Layout</button></mat-dialog-actions>
 `,styles:[dialogStyles]})
export class LoadDashboardLayoutDialogComponent implements OnInit, OnDestroy {
  get dashboard(): Dashboard { return this.data.dashboard ?? 'daily'; }
  get title(): string { return this.dashboard[0].toUpperCase() + this.dashboard.slice(1); }

  layouts: NamedLayout<LayoutByDashboard[Dashboard]>[]=[];
  currentDefault?: NamedLayout<LayoutByDashboard[Dashboard]>;
  setAsDefault = false;
  setAsMobileDefault = false;
  currentMobile?: NamedLayout<LayoutByDashboard[Dashboard]>;
  get mobileKey(): string { return this.currentMobile ? this.key(this.currentMobile) : ''; }
  get defaultKey(): string { return this.currentDefault ? this.key(this.currentDefault) : ''; }
  selectLayout(key: string): void {
    this.selectedKey = key;
    this.setAsMobileDefault = !!key && key === this.mobileKey;
    this.setAsDefault = !!key && key === this.defaultKey;
  }
  selectedKey=''; loading=false; saving=false; listError=''; error='';
  private overwriteConfirmed=false;
  private confirmation?: MatDialogRef<ReplaceDashboardLayoutDialogComponent>;
  private readonly destroyRef=inject(DestroyRef);
  constructor(private settings:SettingsService, private dialog:MatDialog,
    public ref:MatDialogRef<LoadDashboardLayoutDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data:{hasUnsavedChanges:boolean;dashboard?:Dashboard}){}
  ngOnInit():void{this.loadLibrary();}
  key(layout:LayoutReference):string{return layout.scope+':'+layout.id;}
  loadLibrary():void{
    if(this.loading || this.saving)return;
    this.loading=true;this.listError='';
    this.settings.getLayouts(this.dashboard).pipe(takeUntilDestroyed(this.destroyRef),finalize(()=>this.loading=false)).subscribe({
      next:library=>{
        this.layouts=library.layouts;
        const reference = library.defaultLayout;
        this.currentDefault = reference ? this.layouts.find(layout => this.key(layout) === this.key(reference)) : undefined;
        const mobile = library.defaultMobileLayout;
        this.currentMobile = mobile ? this.layouts.find(layout => this.key(layout) === this.key(mobile)) : undefined;
        this.selectLayout(isDashboardPhone() && this.mobileKey ? this.mobileKey : this.defaultKey);
      },error:error=>this.listError=errorMessage(error,'Could not load layouts. Please try again.'),
    });
  }
  load():void{
    if(this.loading || this.saving || this.confirmation)return;
    const layout=this.layouts.find(layout=>this.key(layout)===this.selectedKey);
    if(!layout)return;
    if(this.data.hasUnsavedChanges && !this.overwriteConfirmed){
      const confirmation=this.dialog.open(ReplaceDashboardLayoutDialogComponent,{width:'460px',maxWidth:'94vw',autoFocus:false});
      this.confirmation=confirmation;
      confirmation.afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(confirmed=>{
        this.confirmation=undefined;
        if(confirmed){this.overwriteConfirmed=true;this.activate(layout);}
      });
    }else this.activate(layout);
  }
  private activate(layout:LayoutReference):void{
    this.saving=true;this.error='';this.ref.disableClose=true;
    const clearDefault = !this.setAsDefault && this.key(layout) === this.defaultKey;
    const mobile = this.setAsMobileDefault ? 'set' : this.key(layout) === this.mobileKey ? 'clear' : undefined;
    this.settings.loadLayout(this.dashboard, {scope:layout.scope,id:layout.id}, this.setAsDefault, clearDefault, mobile).pipe(takeUntilDestroyed(this.destroyRef),finalize(()=>{this.saving=false;this.ref.disableClose=false;})).subscribe({
      next:result=>this.ref.close(result),error:error=>this.error=errorMessage(error,'Could not load this layout. Your current layout is unchanged. Please try again.'),
    });
  }
  ngOnDestroy():void{this.confirmation?.close();}
}

@Component({selector:'app-create-dashboard-layout',standalone:true,
 imports:[CommonModule,FormsModule,MatDialogModule,MatButtonModule,MatButtonToggleModule,MatFormFieldModule,MatInputModule,MatProgressSpinnerModule,MatSlideToggleModule],
 template:`
  <h2 mat-dialog-title>Create Layout</h2>
  <form (ngSubmit)="save()">
    <mat-dialog-content [attr.aria-busy]="saving">
      <mat-form-field appearance="outline"><mat-label>Layout name</mat-label>
        <input matInput name="layoutName" [(ngModel)]="name" required maxlength="80" [disabled]="saving || !!createdReference" autocomplete="off" />
      </mat-form-field>
      <span class="scope-label" id="daily-layout-scope">Save layout for</span>
      <mat-button-toggle-group name="layoutScope" [(ngModel)]="scope" aria-labelledby="daily-layout-scope" [disabled]="saving || !!createdReference">
        <mat-button-toggle value="user">User</mat-button-toggle><mat-button-toggle value="system" [disabled]="!data.systemAllowed">System</mat-button-toggle>
      </mat-button-toggle-group>
      <p>{{ scope === 'system' ? 'Available to everyone. Only your own default can change.' : 'Available only to your user account.' }}</p>
      <mat-slide-toggle name="setAsDefault" [(ngModel)]="setAsDefault" [disabled]="saving || !!createdReference">Set as my default layout</mat-slide-toggle>
      <mat-slide-toggle name="setAsMobileDefault" [(ngModel)]="setAsMobileDefault" [disabled]="saving || !!createdReference">Set as my default mobile layout</mat-slide-toggle>
      <p>Phones use your mobile default first, then the system mobile default, then the regular layout.</p>
      <p *ngIf="error" role="alert" class="error">{{ error }}</p>
      <div class="status" *ngIf="saving" role="status"><mat-spinner diameter="24" aria-label="Saving layout"></mat-spinner>Saving layout…</div>
    </mat-dialog-content>
    <mat-dialog-actions align="end"><button mat-button type="button" [disabled]="saving" (click)="ref.close()">Cancel</button>
      <button mat-flat-button type="submit" [disabled]="saving || (!createdReference && (!name.trim() || name.length > 80))">{{ createdReference ? 'Retry' : 'Create Layout' }}</button></mat-dialog-actions>
  </form>
 `,styles:[dialogStyles]})
export class CreateDashboardLayoutDialogComponent {
  get dashboard(): Dashboard { return this.data.dashboard ?? 'daily'; }
  get title(): string { return this.dashboard[0].toUpperCase() + this.dashboard.slice(1); }

  setAsDefault = false;
  setAsMobileDefault = false;
  name='';scope:LayoutScope='user';saving=false;error='';createdReference?:LayoutReference;
  private readonly destroyRef=inject(DestroyRef);
  constructor(private settings:SettingsService,public ref:MatDialogRef<CreateDashboardLayoutDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data:{layout:LayoutByDashboard[Dashboard];dashboard?:Dashboard;systemAllowed:boolean}){}
  save():void{
    if(this.saving || (!this.createdReference && (!this.name.trim() || this.name.length>80 || (this.scope==='system' && !this.data.systemAllowed))))return;
    this.saving=true;this.error='';this.ref.disableClose=true;
    const mobile = this.setAsMobileDefault ? 'set' : undefined;
    const request=this.createdReference ? this.settings.loadLayout(this.dashboard, this.createdReference, this.setAsDefault, false, mobile)
      : this.settings.createLayout(this.dashboard, this.scope,this.name,this.data.layout,this.setAsDefault,mobile);
    request.pipe(takeUntilDestroyed(this.destroyRef),finalize(()=>{this.saving=false;this.ref.disableClose=false;})).subscribe({
      next:result=>this.ref.close(result),error:error=>{
        this.createdReference=error?.error?.createdLayoutRef || this.createdReference;
        this.error=errorMessage(error,'Could not create the layout. Your changes are still available. Please try again.');
      }
    });
  }
}
