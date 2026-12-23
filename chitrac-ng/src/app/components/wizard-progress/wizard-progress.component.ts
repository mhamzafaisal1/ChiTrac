import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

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
              [class.complete]="completed(index)">
            <span class="step-number" aria-hidden="true">{{ index + 1 }}</span>
            @if (reachableThrough() === undefined) {
              <span>{{ step }}</span>
            } @else {
              <button type="button" [disabled]="locked() || index === currentIndex() ||
                  index > reachableThrough()! || (backOnly() && index > currentIndex())"
                  (click)="stepSelected.emit(index)">{{ step }}</button>
            }
            @if (completed(index)) {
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
  readonly reachableThrough = input<number>();
  readonly locked = input(false);
  readonly backOnly = input(false);
  readonly stepSelected = output<number>();

  protected completed(index: number): boolean {
    return index !== this.currentIndex() && index < (this.reachableThrough() ?? this.currentIndex());
  }
  readonly label = input('Wizard progress');
}
