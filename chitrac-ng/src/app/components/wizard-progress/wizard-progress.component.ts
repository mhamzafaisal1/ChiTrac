import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'app-wizard-progress',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav [attr.aria-label]="label()">
      <ol class="wizard-progress" role="list">
        @for (step of steps(); track step; let index = $index) {
          <li class="progress-step"
              [attr.aria-current]="index === currentIndex() ? 'step' : null"
              [class.complete]="index < currentIndex()">
            <span class="step-number" aria-hidden="true">{{ index + 1 }}</span>
            <span>{{ step }}</span>
            @if (index < currentIndex()) {
              <span class="visually-hidden"> (completed)</span>
            }
          </li>
        }
      </ol>
    </nav>
  `,
  styleUrl: './wizard-progress.component.scss',
})
export class WizardProgressComponent {
  readonly steps = input.required<readonly string[]>();
  readonly currentIndex = input.required<number>();
  readonly label = input('Wizard progress');
}
