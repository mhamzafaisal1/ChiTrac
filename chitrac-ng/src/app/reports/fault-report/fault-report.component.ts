import { ReportScreenComponent } from '../report-screen.component';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClientModule } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { ConfigurationService } from '../../configuration.service';
import { loadPdfTools } from '../../shared/utils/pdf-tools';

import { DailyDashboardService } from '../../services/daily-dashboard.service';
import { TimeframePickerComponent, TimeframeSelection, TimeframePickerMode } from '../../components/timeframe-picker/timeframe-picker.component';
import { formatDurationParts } from '../../shared/utils/duration-format';

import { toDateTimeLocalInput } from '../../shared/utils/date-input';
import { ThemeService } from '../../services/theme.service';
import { Subscription } from 'rxjs';

interface MachineOption {
  id: number;
  label: string;
}

interface FaultDetailRow {
  Timestamp: string;
  Machine: string;
  Duration: string;
  _timestamp: string;
  _durationSeconds: number;
  _machineSerial: number | string | null;
}

interface FaultSummaryRow {
  Fault: string;
  Count: number;
  'Total Duration': string;
  _faultCode: number | string | null;
  _totalDurationSeconds: number;
}

interface FaultReportGroup {
  key: string;
  summary: FaultSummaryRow;
  details: FaultDetailRow[];
}

@Component({
  selector: 'app-fault-report',
  imports: [
    ReportScreenComponent,
    CommonModule,
    HttpClientModule,
    FormsModule,
    MatButtonModule,
    MatIconModule,
    MatSelectModule,
    MatSlideToggleModule,
    TimeframePickerComponent,
  ],
  templateUrl: './fault-report.component.html',
  styleUrls: ['./fault-report.component.scss'],
})
export class FaultReportComponent implements OnInit, OnDestroy {
  private readonly theme = inject(ThemeService);
  private readonly configuration = inject(ConfigurationService);
  machineFilterEnabled = false;
  machines: MachineOption[] = [];
  selectedMachine: MachineOption | null = null;
  machineMessage = '';
  reportMessage = '';
  private machineRequest?: Subscription;
  startTime = '';
  endTime = '';
  selectedShiftId: string | null = null;
  timeframeMode: TimeframePickerMode = 'today';
  readonly summaryColumns = ['Fault', 'Count', 'Total Duration'];
  readonly detailColumns = ['Timestamp', 'Machine', 'Duration'];
  reportGroups: FaultReportGroup[] = [];
  expandedGroupKeys = new Set<string>();
  sortColumn: string | null = 'Total Duration';
  sortDirection: 'asc' | 'desc' = 'desc';
  isDarkTheme = false;
  isLoading = false;
  isDownloading = false;
  isDownloadingCsv = false;
  private themeSubscription?: Subscription;

  constructor(private dailyDashboardService: DailyDashboardService) {}

  ngOnInit(): void {
    const end = new Date();
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    this.endTime = toDateTimeLocalInput(end);
    this.startTime = toDateTimeLocalInput(start);

    this.detectTheme();
    this.themeSubscription = this.theme.isDark$.subscribe(() => this.detectTheme());
  }

  ngOnDestroy(): void {
    this.machineRequest?.unsubscribe();
    this.themeSubscription?.unsubscribe();
  }

  toggleMachineFilter(enabled: boolean): void {
    this.machineFilterEnabled = enabled;
    this.selectMachine(null);
    this.machineRequest?.unsubscribe();
    if (!enabled) return;

    this.machines = [];
    this.machineMessage = 'Loading machines…';
    this.machineRequest = this.configuration.getMachineConfigs().subscribe({
      next: machines => {
        this.machines = machines
          .filter(machine => Number.isSafeInteger(Number(machine.id)) && Number(machine.id) > 0)
          .map(machine => ({
            id: Number(machine.id),
            label: `${machine.name?.trim() || 'Machine'} (${machine.id})`,
          }))
          .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
        this.machineMessage = this.machines.length ? '' : 'No machines are configured.';
      },
      error: () => { this.machineMessage = 'Could not load machines. Turn the filter off and on to retry.'; },
    });
  }

  selectMachine(machine: MachineOption | null): void {
    this.selectedMachine = machine;
    this.reportGroups = [];
    this.expandedGroupKeys.clear();
    this.reportMessage = '';
  }

  detectTheme(): void {
    this.isDarkTheme = this.theme.isDark;
  }

  applyTimeframe(selection: TimeframeSelection): void {
    if (this.isLoading) return;
    this.startTime = selection.start.toISOString();
    this.endTime = selection.end.toISOString();
    this.selectedShiftId = selection.shiftId;
    this.timeframeMode = selection.mode || 'custom';
    this.reportGroups = [];
    this.fetchFaultReport();
  }

  fetchFaultReport(): void {
    if (this.isLoading || (this.machineFilterEnabled && !this.selectedMachine)) return;
    if (!this.startTime || !this.endTime) return;

    this.isLoading = true;
    this.reportMessage = '';
    this.isDownloading = false;
    this.isDownloadingCsv = false;
    const formattedStart = new Date(this.startTime).toISOString();
    const formattedEnd = new Date(this.endTime).toISOString();

    this.dailyDashboardService
      .getFaultReportSummary(formattedStart, formattedEnd, this.selectedShiftId, this.selectedMachine?.id)
      .subscribe({
        next: (data: { context: any; summaries: any[] }) => {
          this.processReportData(data.summaries ?? []);
          if (!this.reportGroups.length) this.reportMessage = 'No faults found for the selected filters.';
          this.isLoading = false;
        },
        error: (err: any) => {
          console.error('Error fetching fault report:', err);
          this.reportMessage = 'Could not load the fault report. Please try again.';
          this.reportGroups = [];
          this.expandedGroupKeys.clear();
          this.isLoading = false;
        },
      });
  }

  private processReportData(summaries: any[]): void {
    this.expandedGroupKeys.clear();
    this.sortColumn = 'Total Duration';
    this.sortDirection = 'desc';

    this.reportGroups = summaries
      .map((summary: any, index: number) => {
        const code = summary.code ?? null;
        const name = summary.name ?? 'Fault';
        const details = (summary.faults ?? [])
          .map((fault: any) => this.formatDetailRow(fault))
          .sort(
            (a: FaultDetailRow, b: FaultDetailRow) =>
              b._durationSeconds - a._durationSeconds ||
              new Date(b._timestamp).getTime() - new Date(a._timestamp).getTime()
          );

        return {
          key: `${code ?? 'unknown'}|${name}|${index}`,
          summary: {
            Fault: code === null ? name : `${name} (Code: ${code})`,
            Count: summary.count ?? details.length,
            'Total Duration': this.formatDuration(summary.formatted),
            _faultCode: code,
            _totalDurationSeconds: Number(summary.totalDurationSeconds) || 0,
          },
          details,
        };
      })
      .sort(
        (a: FaultReportGroup, b: FaultReportGroup) =>
          b.summary._totalDurationSeconds - a.summary._totalDurationSeconds ||
          a.summary.Fault.localeCompare(b.summary.Fault)
      );
  }

  private formatDetailRow(fault: any): FaultDetailRow {
    const timestamp = fault.timestamp ? new Date(fault.timestamp) : null;
    const validTimestamp = timestamp && !Number.isNaN(timestamp.getTime());
    const machineSerial = fault.machineSerial ?? null;
    const machineName =
      String(fault.machineName ?? '').trim() ||
      (machineSerial !== null ? `Machine ${machineSerial}` : 'Unknown Machine');

    return {
      Timestamp: validTimestamp ? timestamp.toLocaleString() : 'Unknown',
      Machine: machineName,
      Duration: this.formatDuration(fault.formatted),
      _timestamp: validTimestamp ? timestamp.toISOString() : '',
      _durationSeconds: Number(fault.durationSeconds) || 0,
      _machineSerial: machineSerial,
    };
  }

  toggleGroup(group: FaultReportGroup): void {
    if (this.expandedGroupKeys.has(group.key)) {
      this.expandedGroupKeys.delete(group.key);
    } else {
      this.expandedGroupKeys.add(group.key);
    }
  }

  isGroupExpanded(group: FaultReportGroup): boolean {
    return this.expandedGroupKeys.has(group.key);
  }

  trackGroupByKey(_: number, group: FaultReportGroup): string {
    return group.key;
  }

  sortBySummary(column: string): void {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortColumn = column;
      this.sortDirection = column === 'Fault' ? 'asc' : 'desc';
    }

    const direction = this.sortDirection === 'asc' ? 1 : -1;
    this.reportGroups = this.reportGroups
      .map((group, index) => ({ group, index }))
      .sort((a, b) => {
        const left = this.getSummarySortValue(a.group.summary, column);
        const right = this.getSummarySortValue(b.group.summary, column);
        const comparison =
          typeof left === 'string' && typeof right === 'string'
            ? left.localeCompare(right, undefined, { sensitivity: 'base' })
            : Number(left) - Number(right);
        return comparison === 0 ? a.index - b.index : comparison * direction;
      })
      .map(({ group }) => group);
  }

  private getSummarySortValue(summary: FaultSummaryRow, column: string): string | number {
    if (column === 'Fault') return summary.Fault;
    if (column === 'Count') return summary.Count;
    return summary._totalDurationSeconds;
  }

  getMachineTooltip(detail: FaultDetailRow): string {
    return detail._machineSerial !== null && detail._machineSerial !== ''
      ? `Serial: ${detail._machineSerial}`
      : '';
  }

  private formatDuration(
    formatted: { hours?: number; minutes?: number; seconds?: number } | undefined
  ): string {
    return formatDurationParts(formatted);
  }

  async downloadPdf(): Promise<void> {
    if (!this.reportGroups.length) return;

    this.isDownloading = true;
    try {
      const { jsPDF, autoTable } = await loadPdfTools();
      const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
      const margin = 24;
      doc.setFontSize(14);
      doc.text('FAULT REPORT', margin, margin);
      doc.setFontSize(10);
      doc.text(`${this.startTime} to ${this.endTime}`, margin, margin + 18);
      const machineLines = this.selectedMachine
        ? doc.splitTextToSize(`Machine: ${this.selectedMachine.label}`, doc.internal.pageSize.getWidth() - 2 * margin)
        : [];
      if (machineLines.length) doc.text(machineLines, margin, margin + 33);

      const body: string[][] = [];
      for (const group of this.reportGroups) {
        body.push([
          'Summary',
          group.summary.Fault,
          String(group.summary.Count),
          group.summary['Total Duration'],
          '',
          '',
        ]);
        for (const detail of group.details) {
          body.push([
            'Detail',
            group.summary.Fault,
            '',
            detail.Duration,
            detail.Timestamp,
            detail.Machine,
          ]);
        }
      }

      autoTable(doc, {
        head: [['Row Type', 'Fault', 'Count', 'Duration', 'Timestamp', 'Machine']],
        body,
        startY: margin + 42 + machineLines.length * 12,
        margin: { left: margin, right: margin },
        styles: { fontSize: 8, cellPadding: 3 },
        headStyles: { fillColor: [22, 160, 133], textColor: 255 },
        theme: 'striped',
      });

      doc.save(`fault_report_${this.startTime}_${this.endTime}.pdf`);
    } catch (error) {
      console.error('PDF export failed:', error);
    } finally {
      this.isDownloading = false;
    }
  }

  downloadCsv(): void {
    if (!this.reportGroups.length) return;

    this.isDownloadingCsv = true;
    setTimeout(() => {
      try {
        const rows: Array<Array<string | number>> = [
          ['Row Type', 'Fault', 'Count', 'Duration', 'Timestamp', 'Machine'],
        ];
        for (const group of this.reportGroups) {
          rows.push([
            'Summary',
            group.summary.Fault,
            group.summary.Count,
            group.summary['Total Duration'],
            '',
            '',
          ]);
          for (const detail of group.details) {
            rows.push([
              'Detail',
              group.summary.Fault,
              '',
              detail.Duration,
              detail.Timestamp,
              detail.Machine,
            ]);
          }
        }

        const csv = rows
          .map((row) =>
            row
              .map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`)
              .join(',')
          )
          .join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `fault_report_${this.startTime}_${this.endTime}.csv`;
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        console.error('Error generating CSV:', error);
      } finally {
        this.isDownloadingCsv = false;
      }
    }, 100);
  }

}
