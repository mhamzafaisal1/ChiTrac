import { Component, InjectionToken, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { loadDefaultConfiguration, readStartupMode, type StartupMode } from './setup-api';
import { SetupWizardComponent } from './setup-wizard.component';

type SetupMode = Exclude<StartupMode, 'normal'> | 'unavailable';
export const INITIAL_SETUP_MODE = new InjectionToken<SetupMode>('Initial ChiTrac setup mode');
/** How often an unreachable server is checked again, so unattended screens recover without a click. */
export const SETUP_RETRY_INTERVAL_MS = new InjectionToken<number>('ChiTrac setup retry interval', {
  providedIn: 'root',
  factory: () => 5000
});

@Component({
  selector: 'ct-root',
  host: { '(window:resize)': 'updateScreenSize()' },
  imports: [SetupWizardComponent, MatButtonModule, MatIconModule, MatSlideToggleModule],
  templateUrl: './setup.component.html',
  styleUrl: './setup.component.scss'
})
export class SetupComponent implements OnInit, OnDestroy {
  private readonly document = inject(DOCUMENT);
  protected readonly darkMode = signal(this.document.documentElement.dataset['theme'] === 'dark');
  protected readonly mode = signal(inject(INITIAL_SETUP_MODE));
  private readonly phoneScreen = signal(this.isPhoneScreen());
  protected readonly setupBlocked = computed(() => this.mode() === 'setup' && this.phoneScreen());
  protected readonly feedback = signal('');
  protected readonly checking = signal(false);
  protected wizardOpen = false;
  private readonly retryIntervalMs = inject(SETUP_RETRY_INTERVAL_MS);
  private retrying = false;
  private destroyed = false;

  ngOnInit(): void {
    if (this.mode() === 'seeding' || this.mode() === 'restarting') void this.waitForStartup();
    if (this.mode() === 'unavailable') void this.retryUntilReachable();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }

  private isPhoneScreen(): boolean {
    // The shorter screen edge is stable across rotation, browser resizing and keyboard use.
    const screen = this.document.defaultView?.screen;
    return !!screen && Math.min(screen.width, screen.height) < 600;
  }

  protected updateScreenSize(): void {
    this.phoneScreen.set(this.isPhoneScreen());
  }

  protected openWizard(): void {
    if (this.mode() === 'setup' && !this.setupBlocked()) this.wizardOpen = true;
  }

  protected async loadDefaults(): Promise<void> {
    if (this.mode() !== 'setup' || this.setupBlocked()) return;
    this.mode.set('seeding');
    this.feedback.set('');

    try {
      const result = await loadDefaultConfiguration();
      if (result === 'normal') {
        this.reload();
        return;
      }
      this.mode.set(result);
      if (result === 'setup') {
        this.openWizard();
        return;
      }
      await this.waitForStartup();
    } catch (error) {
      // A restart or a lost response can interrupt the POST after the server accepted it.
      try {
        const mode = await readStartupMode();
        if (mode === 'normal') {
          this.reload();
          return;
        }
        if (mode !== 'setup') {
          this.mode.set(mode);
          await this.waitForStartup();
          return;
        }
      } catch {
        this.becomeUnavailable('Could not confirm the setup result. Check the server connection.');
        return;
      }
      this.mode.set('setup');
      this.feedback.set(error instanceof Error ? error.message : 'Loading defaults did not finish. Try again.');
    }
  }

  protected customSetupAccepted(mode: 'seeding' | 'restarting' | 'normal'): void {
    this.wizardOpen = false;
    this.continueWith(mode);
  }

  protected setTheme(dark: boolean): void {
    const theme = dark ? 'dark' : 'light';
    this.darkMode.set(dark);
    this.document.documentElement.dataset['theme'] = theme;
    this.document.documentElement.style.colorScheme = theme;
    this.document.body.classList.toggle('dark-theme', dark);
    this.document.body.classList.toggle('light-theme', !dark);
    try { localStorage.setItem('chitrac-theme', theme); } catch { /* The current theme still applies. */ }
  }

  protected reload(): void {
    window.location.reload();
  }

  /** Checks the server right away instead of reloading, so a still-down server keeps this retry screen. */
  protected async checkNow(): Promise<void> {
    if (this.checking()) return;
    this.checking.set(true);
    try {
      const mode = await readStartupMode();
      if (this.mode() === 'unavailable') this.continueWith(mode);
    } catch {
      if (this.mode() === 'unavailable') {
        this.feedback.set('ChiTrac is still unreachable. Check the server status.');
      }
    } finally {
      this.checking.set(false);
    }
  }

  private async waitForStartup(): Promise<void> {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline && !this.destroyed) {
      await this.delay(1000);
      try {
        const mode = await readStartupMode();
        if (mode === 'normal') {
          this.reload();
          return;
        }
        this.mode.set(mode);
        if (mode === 'setup') {
          this.feedback.set('Setup did not finish. Check the server log and try loading defaults again.');
          return;
        }
      } catch {
        // The listener can be briefly unavailable while startup runs again.
      }
    }
    if (!this.destroyed) {
      this.becomeUnavailable('ChiTrac is taking longer than expected to start. Check the server status.');
    }
  }

  private becomeUnavailable(message: string): void {
    this.mode.set('unavailable');
    this.feedback.set(message);
    void this.retryUntilReachable();
  }

  /** Keeps checking an unreachable server and continues to whichever screen it reports. */
  private async retryUntilReachable(): Promise<void> {
    if (this.retrying) return;
    this.retrying = true;
    try {
      while (this.mode() === 'unavailable' && !this.destroyed) {
        await this.delay(this.retryIntervalMs);
        if (this.destroyed) return;
        let mode: StartupMode;
        try {
          mode = await readStartupMode();
        } catch {
          continue;
        }
        // "Check now" may already have moved on while this check was in flight.
        if (this.mode() !== 'unavailable') return;
        this.continueWith(mode);
        if (mode === 'normal') return;
      }
    } finally {
      this.retrying = false;
    }
  }

  /** Moves from the retry screen to whatever state the server reported. */
  private continueWith(mode: StartupMode): void {
    if (mode === 'normal') {
      this.reload();
      return;
    }
    this.feedback.set('');
    this.mode.set(mode);
    if (mode === 'seeding' || mode === 'restarting') void this.waitForStartup();
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => window.setTimeout(resolve, ms));
  }
}
