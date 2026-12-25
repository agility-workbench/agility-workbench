import { Component, computed, signal } from "@angular/core";
import {
  AwbGrid,
  ColumnType,
  FilterType,
  type GridOptions,
  type IGridAPI,
  type NgColDef,
  type SelectionSnapshot,
} from "@agility-workbench/angular-grid";

type OrderRow = {
  id: string;
  customer: string;
  region: string;
  status: string;
  owner: string;
  total: number;
};

type Persistence = "clear" | "keep";

const CUSTOMERS = ["Acme", "Globex", "Initech", "Umbrella", "Stark", "Wayne", "Wonka", "Hooli"];
const REGIONS = ["North", "South", "East", "West"];
const STATUSES = ["Ready", "Review", "Blocked"];
const OWNERS = ["Ava", "Liam", "Mia", "Noah", "Emma", "Ethan"];

function buildRows(): OrderRow[] {
  return Array.from({ length: 64 }, (_, index) => ({
    id: `ORD-${String(index + 1).padStart(3, "0")}`,
    customer: `${CUSTOMERS[index % CUSTOMERS.length]} ${Math.floor(index / CUSTOMERS.length) + 1}`,
    region: REGIONS[(index * 3) % REGIONS.length],
    status: STATUSES[(index * 5) % STATUSES.length],
    owner: OWNERS[(index * 7) % OWNERS.length],
    total: 850 + ((index * 1379) % 18_000),
  }));
}

/** Sort by total, flipping the direction when it is already the sort. */
function flipSort(api: IGridAPI): void {
  const current = api.getSortModel().find(item => item.colId === "total");
  api.setSortModel([{ colId: "total", dir: current?.dir === "asc" ? "desc" : "asc" }]);
}

/** Filter to the East region, or clear the filter when one is set. */
function toggleEastFilter(api: IGridAPI): void {
  api.setFilterModel(api.getFilterModel().length > 0
    ? []
    : [{ colId: "region", filters: [{ type: FilterType.EQ, values: ["East"] }] }]);
}

function describeCells(api: IGridAPI, snapshot: SelectionSnapshot): string {
  const cell = api.getFocusedCell();
  const cursor = cell ? `${cell.rowId} / ${cell.colId}` : "none";
  const range = snapshot.range;
  const size = range
    ? `${range.rowEnd - range.rowStart + 1} × ${range.colEnd - range.colStart + 1}`
    : "none";
  return `cursor: ${cursor}; range: ${size}`;
}

/** `rowSelection.enableClickSelection`, and what `selectionPersistence` does with the selection. */
@Component({
  selector: "row-click-selection-demo",
  standalone: true,
  imports: [AwbGrid],
  template: `
    <div class="panel intro">
      <h2>Row click selection</h2>
      <p>
        Click a row to select it, Ctrl/Cmd-click to toggle, Shift-click for a range; Space and Shift+Space do the same from the cell cursor.
        Drag across cells for a cell range. With “Keep”, sorting or filtering moves the cursor and range along with their rows.
      </p>
    </div>

    <div class="panel options">
      <label>
        <input type="checkbox" [checked]="clickSelects()" (change)="clickSelects.set($any($event.target).checked)" />
        Click selects the row
      </label>
      <label>
        <input type="checkbox" [checked]="single()" (change)="single.set($any($event.target).checked)" />
        Single row
      </label>
      <label>
        <input type="checkbox" [checked]="checkboxes()" (change)="checkboxes.set($any($event.target).checked)" />
        Checkbox column
      </label>
      <label>
        <input type="checkbox" [checked]="cellCursor()" (change)="cellCursor.set($any($event.target).checked)" />
        Cell cursor
      </label>
      <label>
        <input type="checkbox" [checked]="lockBlocked()" (change)="lockBlocked.set($any($event.target).checked)" />
        Lock "Blocked" rows
      </label>
      <label>
        On sort/filter
        <select [value]="persistence()" (change)="persistence.set($any($event.target).value)">
          <option value="keep">Keep selection</option>
          <option value="clear">Clear selection</option>
        </select>
      </label>
      <button class="btn" type="button" (click)="flipSort()">Flip sort by total</button>
      <button class="btn" type="button" (click)="toggleEastFilter()">Toggle East filter</button>
    </div>

    <div class="main">
      <div class="demo-grid-host" style="min-width: 0">
        <!-- selectionPersistence is fixed at creation, so changing it builds the grid again. -->
        @if (persistence() === "keep") {
          <awb-grid
            [rowData]="rows"
            [columnDefs]="columnDefs"
            rowIdKey="id"
            selectionPersistence="keep"
            [rowSelection]="rowSelection()"
            [cellSelection]="cellCursor()"
            [isRowSelectable]="isRowSelectable()"
            (gridReady)="onReady($event)"
            (selectionChanged)="show($event.snapshot)"
          />
        } @else {
          <awb-grid
            [rowData]="rows"
            [columnDefs]="columnDefs"
            rowIdKey="id"
            selectionPersistence="clear"
            [rowSelection]="rowSelection()"
            [cellSelection]="cellCursor()"
            [isRowSelectable]="isRowSelectable()"
            (gridReady)="onReady($event)"
            (selectionChanged)="show($event.snapshot)"
          />
        }
      </div>

      <aside class="panel summary">
        <h3>Selected rows</h3>
        <div class="count">{{ selectedIds().length }}</div>
        <div class="cells">{{ cells() }}</div>
        <div class="ids">{{ selectedIds().join(", ") }}</div>
      </aside>
    </div>
  `,
  styles: [
    `
      :host { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 12px }
      .panel { border: 1px solid var(--pte-frame-border-color, #d1d5db); border-radius: 8px }
      .intro { padding: 12px 14px }
      .intro h2 { font-size: 18px; margin-bottom: 4px }
      .intro p { font-size: 13px; line-height: 1.45; opacity: 0.75 }
      .options { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; padding: 8px 12px }
      .options label { display: flex; align-items: center; gap: 6px; font-size: 13px }
      .main { display: flex; flex: 1; min-height: 0; gap: 12px }
      .summary { width: 240px; flex-shrink: 0; overflow: auto; padding: 12px; box-sizing: border-box }
      .summary h3 { font-size: 14px; margin-bottom: 8px }
      .count { font-size: 24px; font-weight: 700 }
      .cells { font-size: 12px; opacity: 0.75; margin-top: 6px }
      .ids { font-size: 12px; line-height: 1.6; margin-top: 12px }
    `,
  ],
})
export class RowClickSelectionDemoComponent {
  readonly rows = buildRows();
  readonly columnDefs: NgColDef[] = [
    { colId: "id", key: "id", label: "Order", width: 110 },
    { colId: "customer", key: "customer", label: "Customer", width: 180, editable: true },
    { colId: "region", key: "region", label: "Region", width: 120, filter: "set" },
    { colId: "status", key: "status", label: "Status", width: 120, filter: "set" },
    { colId: "owner", key: "owner", label: "Owner", width: 120, editable: true },
    { colId: "total", key: "total", label: "Total", width: 130, type: ColumnType.CURRENCY },
  ];
  readonly clickSelects = signal(true);
  readonly single = signal(false);
  readonly checkboxes = signal(false);
  readonly cellCursor = signal(true);
  readonly lockBlocked = signal(false);
  readonly persistence = signal<Persistence>("keep");
  readonly selectedIds = signal<string[]>([]);
  readonly cells = signal("");
  readonly rowSelection = computed<GridOptions["rowSelection"]>(() => ({
    mode: this.single() ? "single" : "multiple",
    checkboxes: this.checkboxes(),
    enableClickSelection: this.clickSelects(),
  }));
  readonly isRowSelectable = computed<GridOptions["isRowSelectable"]>(() =>
    this.lockBlocked() ? node => (node.data as OrderRow).status !== "Blocked" : undefined);

  private api: IGridAPI | null = null;

  onReady(api: IGridAPI): void {
    this.api = api;
    this.show(api.getSelection());
  }

  show(snapshot: SelectionSnapshot): void {
    this.selectedIds.set(snapshot.selectedRowIds);
    if (this.api) this.cells.set(describeCells(this.api, snapshot));
  }

  flipSort(): void {
    if (this.api) flipSort(this.api);
  }

  toggleEastFilter(): void {
    if (this.api) toggleEastFilter(this.api);
  }
}
