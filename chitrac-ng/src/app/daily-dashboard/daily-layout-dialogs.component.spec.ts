import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatSlideToggleHarness } from '@angular/material/slide-toggle/testing';
import { MatSelectHarness } from '@angular/material/select/testing';
import { MatButtonHarness } from '@angular/material/button/testing';
import { MatInputHarness } from '@angular/material/input/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { of, Subject, throwError } from 'rxjs';
import { SettingsService } from '../services/settings.service';
import { CreateDashboardLayoutDialogComponent, LoadDashboardLayoutDialogComponent } from '../components/dashboard-layout-dialogs.component';
const entry=(scope='user',id='a')=>({scope,id,name:'Line A',layout:{gridLayout:'2x2',chartOrder:['machine-status','machine-timeline','machine-oee','item-totals','machine-group-efficiency','top-operators','daily-counts'],chartVisibility:{'machine-status':true,'machine-timeline':true,'machine-oee':true,'item-totals':true,'machine-group-efficiency':false,'top-operators':false,'daily-counts':false}},createdAt:'2026-10-22T12:00:00Z'});
const activated:any={layout:entry(),preferences:{defaultDailyDashboardLayout:{scope:'user',id:'a'},dashboardLayouts:{experimentalDailyDashboard:entry().layout}}};

describe('Daily layout toggle integration', () => {
  it('sends the selected default action from both Material dialogs through SettingsService', async () => {
    TestBed.configureTestingModule({
      imports: [CreateDashboardLayoutDialogComponent, LoadDashboardLayoutDialogComponent],
      providers: [
        provideNoopAnimations(), provideHttpClient(), provideHttpClientTesting(),
        { provide: MAT_DIALOG_DATA, useValue: { layout: entry().layout, systemAllowed: true } },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy() } }
      ]
    });
    const http = TestBed.inject(HttpTestingController);
    const create = TestBed.createComponent(CreateDashboardLayoutDialogComponent);
    const creator = TestbedHarnessEnvironment.loader(create);
    const toggle = await creator.getHarness(MatSlideToggleHarness);
    expect(await toggle.isChecked()).toBeFalse();
    await (await creator.getHarness(MatInputHarness)).setValue('Line A');
    const mobile = await creator.getHarness(MatSlideToggleHarness.with({ label: 'Set as my default mobile layout' }));
    expect(await mobile.isChecked()).toBeFalse();
    await mobile.check();
    await toggle.check();
    await (await creator.getHarness(MatButtonHarness.with({ text: 'Create Layout' }))).click();
    const request = http.expectOne('/api/preferences/daily-layouts/user');
    expect(request.request.body).toEqual({ name: 'Line A', layout: entry().layout, setAsDefault: true, mobileDefault: 'set' });
    request.flush(activated);
    create.destroy();

    spyOnProperty(window, 'screen').and.returnValue({ width: 1280, height: 800 } as Screen);
    const load = TestBed.createComponent(LoadDashboardLayoutDialogComponent);
    load.detectChanges();
    http.expectOne('/api/preferences/daily-layouts').flush({
      defaultLayout: { scope: 'user', id: 'a' }, defaultMobileLayout: { scope: 'system', id: 'a' }, layouts: [entry(), entry('system')]
    });
    const loader = TestbedHarnessEnvironment.loader(load);
    const selected = await loader.getHarness(MatSelectHarness);
    const makeDefault = await loader.getHarness(MatSlideToggleHarness);
    const phone = await loader.getHarness(MatSlideToggleHarness.with({ label: 'Set as my default mobile layout' }));
    expect(await phone.isChecked()).toBeFalse();
    expect(await selected.getValueText()).toContain('User (Default)');
    expect(await makeDefault.isChecked()).toBeTrue();
    await selected.clickOptions({ text: /System/ });
    expect(await makeDefault.isChecked()).toBeFalse();
    expect(await phone.isChecked()).toBeTrue();
    await selected.clickOptions({ text: /User/ });
    expect(await makeDefault.isChecked()).toBeTrue();
    expect(await phone.isChecked()).toBeFalse();
    await makeDefault.uncheck();
    await (await loader.getHarness(MatButtonHarness.with({ text: 'Load Layout' }))).click();
    const clear = http.expectOne('/api/preferences/daily-layouts/load');
    expect(clear.request.body).toEqual({ scope: 'user', id: 'a', setAsDefault: false, clearDefault: true });
    clear.flush({ layout: entry(), preferences: { defaultDailyDashboardLayout: null } });
    http.verify();
  });
});

describe('Named daily layout dialogs',()=>{
 let data:any,settings:any,ref:any,dialog:any,confirmation:any,confirmed:Subject<any>,fixture:any;
 beforeEach(()=>{
  data={layout:{gridLayout:'2x2',chartOrder:['machine-status','machine-timeline','machine-oee','item-totals','machine-group-efficiency','top-operators','daily-counts'],chartVisibility:{'machine-status':true,'machine-timeline':true,'machine-oee':true,'item-totals':true,'machine-group-efficiency':false,'top-operators':false,'daily-counts':false}},systemAllowed:true,hasUnsavedChanges:false};
  settings={getLayouts:jasmine.createSpy().and.returnValue(of({layouts:[entry('user'),entry('system')],defaultLayout:{scope:'system',id:'a'}})),
   createLayout:jasmine.createSpy().and.returnValue(of(activated)),loadLayout:jasmine.createSpy().and.returnValue(of(activated))};
  confirmed=new Subject();confirmation={afterClosed:()=>confirmed,close:jasmine.createSpy()};
  ref={close:jasmine.createSpy(),disableClose:false};dialog={open:jasmine.createSpy().and.returnValue(confirmation)};
  TestBed.configureTestingModule({imports:[CreateDashboardLayoutDialogComponent,LoadDashboardLayoutDialogComponent],providers:[provideNoopAnimations(),
   {provide:MAT_DIALOG_DATA,useValue:data},{provide:MatDialogRef,useValue:ref},{provide:MatDialog,useValue:dialog},{provide:SettingsService,useValue:settings}
  ]});
  TestBed.overrideProvider(MatDialog,{useValue:dialog});
 });
 afterEach(()=>fixture?.destroy());
 function create(){fixture=TestBed.createComponent(CreateDashboardLayoutDialogComponent);fixture.detectChanges();return fixture.componentInstance;}
 function load(){fixture=TestBed.createComponent(LoadDashboardLayoutDialogComponent);fixture.detectChanges();return fixture.componentInstance;}

 it('loads both scopes with distinct keys and preselects the current named default',()=>{
  const component=load();expect(component.layouts.length).toBe(2);expect(component.key(component.layouts[0])).not.toBe(component.key(component.layouts[1]));
  expect(component.selectedKey).toBe('system:a');expect(component.setAsDefault).toBeTrue();
  component.load();expect(settings.loadLayout).toHaveBeenCalledWith('daily',{scope:'system',id:'a'},true,false,undefined);expect(ref.close).toHaveBeenCalledWith(activated);
 });
 it('preselects the mobile reference on phones and clears only that default', () => {
  spyOnProperty(window, 'screen').and.returnValue({ width: 390, height: 844 } as Screen);
  const phone = { scope: 'user', id: 'a' };
  settings.getLayouts.and.returnValue(of({
    layouts: [entry('user'), entry('system')],
    defaultLayout: { scope: 'system', id: 'a' }, defaultMobileLayout: phone
  }));
  const component = load();
  expect(component.selectedKey).toBe('user:a');
  expect(component.setAsMobileDefault).toBeTrue();
  expect(component.setAsDefault).toBeFalse();
  component.setAsMobileDefault = false;
  component.load();
  expect(settings.loadLayout).toHaveBeenCalledWith('daily', phone, false, false, 'clear');
 });
 it('resets the toggle when changing selection and leaves other defaults untouched',()=>{
  const component=load();
  component.selectLayout('user:a');
  expect(component.setAsDefault).toBeFalse();
  component.load();
  expect(settings.loadLayout).toHaveBeenCalledWith('daily',{scope:'user',id:'a'},false,false,undefined);
 });
 it('only clears when the user unchecks the current default',()=>{
  const component=load();
  component.setAsDefault=false;
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toContain('clear your default');
  component.load();
  expect(settings.loadLayout).toHaveBeenCalledWith('daily',{scope:'system',id:'a'},false,true,undefined);
 });
 it('asks before discarding unsaved changes and cancellation preserves the current layout',()=>{
  data.hasUnsavedChanges=true;const component=load();component.load();expect(dialog.open).toHaveBeenCalled();expect(settings.loadLayout).not.toHaveBeenCalled();
  confirmed.next(false);expect(ref.close).not.toHaveBeenCalled();expect(settings.loadLayout).not.toHaveBeenCalled();
 });
 it('keeps a failed load retryable without repeating an already-confirmed overwrite question',()=>{
  data.hasUnsavedChanges=true;settings.loadLayout.and.returnValues(throwError(()=>({error:{error:'Chart unavailable'}})),of(activated));
  const component=load();component.load();confirmed.next(true);fixture.detectChanges();
  expect(component.error).toBe('Chart unavailable');expect(ref.close).not.toHaveBeenCalled();expect(ref.disableClose).toBeFalse();
  component.load();expect(dialog.open).toHaveBeenCalledTimes(1);expect(ref.close).toHaveBeenCalledWith(activated);
 });
 it('shows empty and failed library states, prevents loading, and supports list retry',()=>{
  settings.getLayouts.and.returnValues(throwError(()=>new Error('offline')),of({layouts:[],defaultLayout:null}));
  const component=load();expect(component.listError).toContain('Could not load');
  component.loadLibrary();fixture.detectChanges();expect(fixture.nativeElement.textContent).toContain('No saved daily layouts');
  expect(fixture.nativeElement.querySelector('mat-dialog-actions button:last-child').disabled).toBeTrue();
 });
 it('blocks repeated submissions and cancellation while the default save is pending',()=>{
  const pending=new Subject();settings.loadLayout.and.returnValue(pending);const component=load();component.load();fixture.detectChanges();
  expect(ref.disableClose).toBeTrue();expect(fixture.nativeElement.querySelector('mat-dialog-actions button').disabled).toBeTrue();
  component.load();expect(settings.loadLayout).toHaveBeenCalledTimes(1);pending.next(activated);pending.complete();expect(ref.close).toHaveBeenCalledWith(activated);
 });
 it('cancels a pending library request and closes an owned confirmation when destroyed',()=>{
  const pending=new Subject();settings.getLayouts.and.returnValue(pending);load();expect(pending.observed).toBeTrue();fixture.destroy();expect(pending.observed).toBeFalse();
 });
 it('creates User layouts from the current chart order and returns successful activation',()=>{
  const component=create();expect(component.scope).toBe('user');component.name='My line';component.save();
  expect(settings.createLayout).toHaveBeenCalledWith('daily','user','My line',data.layout,false,undefined);expect(ref.close).toHaveBeenCalledWith(activated);
 });
 it('supports System selection when permitted and blocks it when the current user lacks permission',()=>{
  const component=create();component.name='Shared';component.scope='system';component.setAsDefault=true;component.save();expect(settings.createLayout).toHaveBeenCalledWith('daily','system','Shared',data.layout,true,undefined);
  settings.createLayout.calls.reset();data.systemAllowed=false;component.save();expect(settings.createLayout).not.toHaveBeenCalled();
 });
 it('rejects blank and oversized names without sending a request',()=>{
  const component=create();for(const name of ['','   ','x'.repeat(81)]){component.name=name;component.save();}expect(settings.createLayout).not.toHaveBeenCalled();
 });
 it('shows duplicate-name errors and preserves the entered name and chart selection',()=>{
  settings.createLayout.and.returnValue(throwError(()=>({status:409,error:{error:'A layout with this name already exists. Choose another name.'}})));
  const component=create();component.name='Existing';component.save();fixture.detectChanges();
  expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Choose another name');expect(component.name).toBe('Existing');expect(data.layout.gridLayout).toBe('2x2');expect(ref.close).not.toHaveBeenCalled();
 });
 it('retries only default activation after a System layout was saved, avoiding a duplicate create',()=>{
  const createdLayoutRef={scope:'system',id:'a'};settings.createLayout.and.returnValue(throwError(()=>({error:{error:'Created but could not set default',createdLayoutRef}})));
  const component=create();component.name='Shared';component.scope='system';component.setAsDefault=true;component.save();expect(component.createdReference).toEqual(createdLayoutRef);
  component.save();expect(settings.createLayout).toHaveBeenCalledTimes(1);expect(settings.loadLayout).toHaveBeenCalledWith('daily',createdLayoutRef,true,false,undefined);expect(ref.close).toHaveBeenCalledWith(activated);
 });
 it('cancels a pending create when leaving the dialog',()=>{
  const pending=new Subject();settings.createLayout.and.returnValue(pending);const component=create();component.name='New';component.save();
  expect(pending.observed).toBeTrue();fixture.destroy();expect(pending.observed).toBeFalse();expect(ref.close).not.toHaveBeenCalled();
 });
});
