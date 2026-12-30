import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { CountSparkline } from './count-sparkline';

@Component({
  selector: 'app-count-sparkline',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  templateUrl: './count-sparkline.component.html',
  styleUrl: './count-sparkline.component.scss',
})
export class CountSparklineComponent {
  @Input({ required: true }) card!: CountSparkline;
}
