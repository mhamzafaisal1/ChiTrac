import { Component } from '@angular/core';
import { MatSlideToggleChange, MatSlideToggleModule } from '@angular/material/slide-toggle';
import { IInnerHeaderAngularComp } from 'ag-grid-angular';
import { IHeaderParams } from 'ag-grid-community';

interface BaseTableHeaderParams extends IHeaderParams {
  landscapeLabel?: string;
  editMode: boolean;
  reorderOnly: boolean;
  toggleable: boolean;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}

@Component({
  selector: 'base-table-header',
  standalone: true,
  imports: [MatSlideToggleModule],
  template: `
    <div
      class="header-content"
      [class.header-content-editing]="params.editMode">
      @if (params.editMode && !params.reorderOnly) {
        <span class="visibility-toggle-slot" [attr.aria-hidden]="params.toggleable ? null : 'true'">
          @if (params.toggleable) {
            <mat-slide-toggle
              class="visibility-toggle"
              [checked]="params.enabled"
              [attr.aria-label]="'Toggle ' + params.displayName + ' column visibility'"
              (pointerdown)="$event.stopPropagation()"
              (mousedown)="$event.stopPropagation()"
              (click)="$event.stopPropagation()"
              (change)="onToggle($event)">
            </mat-slide-toggle>
          }
        </span>
      }
      <span class="header-label" [class.column-disabled]="params.editMode && params.toggleable && !params.enabled">
        <span [class.has-landscape-label]="params.landscapeLabel">{{ params.displayName }}</span>
        @if (params.landscapeLabel) {
          <span class="landscape-label" aria-hidden="true">{{ params.landscapeLabel }}</span>
        }
      </span>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      height: 100%;
      min-width: 0;
      width: 100%;
    }

    .header-content {
      display: flex;
      align-items: center;
      height: 100%;
      min-width: 0;
      width: 100%;
    }

    .header-content-editing {
      flex-direction: column;
      justify-content: center;
      gap: 0.125rem;
      cursor: grab;
    }

    .header-content-editing:active {
      cursor: grabbing;
    }

    .visibility-toggle {
      transform: scale(0.62);
      transform-origin: center;
    }

    .visibility-toggle-slot {
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 1.5rem;
      width: 100%;
    }

    .header-label {
      align-self: center;
      min-width: 0;
      overflow: hidden;
      white-space: normal;
      overflow-wrap: anywhere;
      line-height: 1.2;
    }

    .landscape-label {
      display: none;
    }

    @media (orientation: landscape) and (max-width: 760px),
           (orientation: landscape) and (max-width: 959.98px) and (pointer: coarse),
           (orientation: landscape) and (max-width: 1024px) and (max-height: 600px) {
      .has-landscape-label {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }

      .landscape-label {
        display: inline;
      }
    }

    .header-content-editing .header-label {
      width: 100%;
      text-align: center;
    }

    .column-disabled {
      opacity: 0.42;
    }
  `],
})
export class BaseTableHeaderComponent implements IInnerHeaderAngularComp {
  params!: BaseTableHeaderParams;

  agInit(params: IHeaderParams): void {
    this.params = params as BaseTableHeaderParams;
  }

  refresh(params: IHeaderParams): boolean {
    this.params = params as BaseTableHeaderParams;
    return true;
  }

  onToggle(event: MatSlideToggleChange): void {
    this.params.onToggle(event.checked);
  }
}
