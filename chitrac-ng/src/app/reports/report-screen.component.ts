import { Component, computed, input, signal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { FullScreenLoaderComponent } from '../components/full-screen-loader/full-screen-loader.component';

@Component({
  selector: 'app-report-screen',
  standalone: true,
  imports: [FullScreenLoaderComponent, MatIconModule],
  host: { '(window:resize)': 'updateDisplay()' },
  template: `
    @if (portraitPhone()) {
      <div class="rotation-hint" role="status">
        <mat-icon aria-hidden="true">screen_rotation</mat-icon>
        <p>Rotate your phone to run reports.</p>
      </div>
    } @else if (message()) {
      <app-full-screen-loader [label]="message()" />
    }
    <div class="report-content" [hidden]="portraitPhone()" [inert]="!!message()"
         [attr.aria-busy]="!!message()">
      <ng-content />
    </div>
  `,
  styles: `
    :host, .report-content:not([hidden]) { display: contents; }
    .rotation-hint {
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      gap: 1rem;
      min-height: 70dvh;
      padding: 1.5rem;
      text-align: center;
      color: var(--theme-color-text);
    }
    mat-icon { width: 48px; height: 48px; font-size: 48px; }
    p { margin: 0; }
  `
})
export class ReportScreenComponent {
  readonly loading = input(false);
  readonly pdf = input(false);
  readonly csv = input(false);
  readonly emailing = input(false);
  readonly phone = signal(this.isPhone());
  private readonly portrait = signal(window.matchMedia('(orientation: portrait)').matches);
  protected readonly portraitPhone = computed(() => this.phone() && this.portrait());
  protected readonly message = computed(() => {
    if (this.emailing()) return 'Sending email...';
    if (this.pdf()) return 'Downloading PDF...';
    if (this.csv()) return 'Downloading CSV...';
    return this.loading() ? 'Fetching data...' : '';
  });

  protected updateDisplay(): void {
    this.phone.set(this.isPhone());
    this.portrait.set(window.matchMedia('(orientation: portrait)').matches);
  }

  private isPhone(): boolean {
    return Math.min(window.screen.width, window.screen.height) < 600;
  }
}
