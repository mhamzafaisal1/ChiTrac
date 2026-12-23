import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { EMPTY, of } from 'rxjs';
import { SettingsService } from '../services/settings.service';
import { SystemPreferencesService } from '../services/system-preferences.service';
import { SystemSettingsComponent } from './system-settings.component';

describe('System Settings Machine PPH layout', () => {
  it('keeps the options together below the copy on narrow cards and beside it on wide cards', async () => {
    TestBed.configureTestingModule({
      imports: [SystemSettingsComponent],
      providers: [
        provideNoopAnimations(),
        { provide: SettingsService, useValue: { timeFormat$: of('12h') } },
        { provide: SystemPreferencesService, useValue: { getPreferences: () => EMPTY } },
      ],
    });
    const fixture = TestBed.createComponent(SystemSettingsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await document.fonts.ready;

    const row: HTMLElement = fixture.nativeElement.querySelector('.machine-pph-setting');
    const copy = row.querySelector('.setting-copy')!;
    const options = row.querySelector('mat-button-toggle-group')!;
    for (const width of [256, 326, 732, 764, 880]) {
      row.style.width = width + 'px';
      const bounds = row.getBoundingClientRect();
      const group = options.getBoundingClientRect();
      expect(group.right).withContext('row width ' + width).toBeLessThanOrEqual(bounds.right + 1);
      if (width < 880) {
        expect(group.top).withContext('row width ' + width).toBeGreaterThanOrEqual(copy.getBoundingClientRect().bottom);
      } else {
        expect(group.top).toBeCloseTo(copy.getBoundingClientRect().top, 0);
      }
    }
  });
});
