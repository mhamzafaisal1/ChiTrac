/// <reference types="@angular/localize" />

import { bootstrapApplication } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { initializeIconFonts } from './app/shared/utils/icon-font-loading';
import { readStartupMode, type StartupMode } from './app/setup/setup-api';

initializeIconFonts(document);

async function bootstrapChiTrac(): Promise<void> {
  let mode: StartupMode | 'unavailable';
  try {
    mode = await readStartupMode();
  } catch {
    mode = 'unavailable';
  }

  if (mode === 'normal') {
    const [{ AppComponent }, { appConfig }] = await Promise.all([
      import('./app/app.component'),
      import('./app/app.config')
    ]);
    await bootstrapApplication(AppComponent, appConfig);
  } else {
    const { SetupComponent, INITIAL_SETUP_MODE } = await import('./app/setup/setup.component');
    await bootstrapApplication(SetupComponent, { providers: [
      provideHttpClient(), provideAnimationsAsync(), { provide: INITIAL_SETUP_MODE, useValue: mode }
    ] });
  }
}

bootstrapChiTrac().catch(error => console.error(error));
