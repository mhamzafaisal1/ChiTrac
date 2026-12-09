import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { PolarChartComponent } from '../charts/polar-chart/polar-chart.component';
import { ComparisonColumn, ComparisonPolarChartData } from './comparison-results.model';

@Component({
  selector: 'app-comparison-results',
  imports: [CommonModule, MatIconModule, PolarChartComponent],
  templateUrl: './comparison-results.component.html',
  styleUrls: ['./comparison-results.component.scss']
})
export class ComparisonResultsComponent {
  @Input({ required: true }) resultColumns: ComparisonColumn[] = [];
  @Input() polarChartData: ComparisonPolarChartData | null = null;
}
