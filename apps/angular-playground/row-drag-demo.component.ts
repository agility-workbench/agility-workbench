import { Component, signal } from "@angular/core";
import {
  AwbGrid,
  ColumnType,
  type GridEventRowDragCancelParams,
  type GridEventRowDragEndParams,
  type GridEventRowDragStartParams,
  type IGridAPI,
  type IRowNode,
  type NgColDef,
} from "@agility-workbench/angular-grid";

type TaskRow = { id: number; task: string; owner: string; estimate: number; done: boolean };

const OWNERS = ["Ana", "Ben", "Chloe", "Dev", "Ezra"];
const MAX_LOG = 12;

function buildRows(): TaskRow[] {
  return Array.from({ length: 40 }, (_, index) => ({
    id: index + 1,
    task: `Task ${String(index + 1).padStart(2, "0")}`,
    owner: OWNERS[index % OWNERS.length],
    estimate: 1 + ((index * 7) % 13),
    done: index % 4 === 0,
  }));
}

/**
 * Row drag: drag a task by its grip, hold it near the bottom edge to scroll, Escape to cancel,
 * Alt+Arrow Up/Down from the keyboard. Same page as the vanilla playground's row-drag-demo.ts.
 */
@Component({
  selector: "row-drag-demo",
  standalone: true,
  imports: [AwbGrid],
  template: `
    <div class="rd-controls">
      <label><input type="checkbox" [checked]="managed()" (change)="managed.set($any($event.target).checked)" /> Managed (the grid moves rows)</label>
      <label><input type="checkbox" [checked]="multiRow()" (change)="multiRow.set($any($event.target).checked)" /> Drag selected rows together</label>
      <button type="button" class="btn" (click)="api?.setSortModel([{ colId: 'estimate', dir: 'desc' }])">Sort by estimate</button>
      <button type="button" class="btn" (click)="api?.undo()">Undo</button>
      <button type="button" class="btn" (click)="entries.set([])">Clear log</button>
    </div>
    <p class="rd-blurb">
      Drag a task by its grip; hold it near the bottom edge to scroll; Escape cancels. Alt+Arrow Up/Down
      moves the focused row. Sort first: a managed drop clears the sort and keeps what you see. Done rows
      have no grip (isRowDraggable).
    </p>
    <div class="demo-grid-host">
      <awb-grid
        [rowData]="rows"
        [columnDefs]="columnDefs"
        rowIdKey="id"
        [rowSelection]="{ checkboxes: true }"
        [rowDragManaged]="managed()"
        [rowDragMultiRow]="multiRow()"
        [isRowDraggable]="isRowDraggable"
        (rowDragStart)="onStart($event)"
        (rowDragEnd)="onEnd($event)"
        (rowDragCancel)="onCancel($event)"
        (gridReady)="api = $event"
      />
    </div>
    <ol class="rd-log">
      @for (entry of entries(); track $index) {
        <li>{{ entry }}</li>
      }
    </ol>
  `,
  styles: [
    `
      :host { display: flex; flex-direction: column; height: 100%; gap: 12px; min-height: 0; }
      .rd-controls { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 13px; }
      .rd-controls label { display: inline-flex; align-items: center; gap: 6px; }
      .rd-blurb { margin: 0; font-size: 13px; color: #6b7280; line-height: 1.5; }
      .rd-log {
        margin: 0; padding: 6px 6px 6px 28px; font-size: 12px; font-family: monospace;
        min-height: 100px; max-height: 160px; overflow: auto;
        border: 1px solid var(--pte-frame-border-color, #ccc); border-radius: 6px;
      }
    `,
  ],
})
export class RowDragDemoComponent {
  api: IGridAPI | null = null;
  readonly rows = buildRows();
  readonly managed = signal(true);
  readonly multiRow = signal(false);
  readonly entries = signal<string[]>([]);

  readonly columnDefs: NgColDef[] = [
    // The grip lives here; a function could decide per row instead of `true`.
    { colId: "task", key: "task", label: "Task", width: 170, rowDrag: true },
    { colId: "owner", key: "owner", label: "Owner", width: 120 },
    { colId: "estimate", key: "estimate", label: "Estimate (h)", width: 130, type: ColumnType.NUMBER },
    { colId: "done", key: "done", label: "Done", width: 90, type: ColumnType.BOOLEAN },
  ];

  readonly isRowDraggable = (node: IRowNode) => !(node.data as TaskRow | undefined)?.done;

  onStart(ev: GridEventRowDragStartParams): void {
    this.log(`start: ${ev.rowIds.join(", ")}`);
  }

  onEnd(ev: GridEventRowDragEndParams): void {
    this.log(
      `${ev.source} drop ${ev.target.position} ${ev.target.overRowId}: `
      + (ev.managed ? `moved ${ev.movedRowIds.join(", ") || "nothing"}${ev.sortCleared ? ", sort cleared" : ""}` : "unmanaged, nothing moved"),
    );
  }

  onCancel(ev: GridEventRowDragCancelParams): void {
    this.log(`cancel (${ev.reason}): ${ev.rowIds.join(", ")}`);
  }

  private log(text: string): void {
    this.entries.update(prev => [text, ...prev].slice(0, MAX_LOG));
  }
}
