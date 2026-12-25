import { useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { ColumnType, FilterType } from "@grid";
import type { IRowNode, SelectionSnapshot } from "@grid";
import type { IGridAPI } from "@grid/interfaces/iGridAPI";
import { Grid } from "@react-grid";
import type { ReactColDef } from "@react-grid";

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

const ROWS = buildRows();
const COLUMNS: ReactColDef[] = [
  { colId: "id", key: "id", label: "Order", width: 110 },
  { colId: "customer", key: "customer", label: "Customer", width: 180, editable: true },
  { colId: "region", key: "region", label: "Region", width: 120, filter: "set" },
  { colId: "status", key: "status", label: "Status", width: 120, filter: "set" },
  { colId: "owner", key: "owner", label: "Owner", width: 120, editable: true },
  { colId: "total", key: "total", label: "Total", width: 130, type: ColumnType.CURRENCY },
];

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

const panel: CSSProperties = { border: "1px solid var(--pte-frame-border-color, #d1d5db)", borderRadius: 8 };
const field: CSSProperties = { display: "flex", alignItems: "center", gap: 6, fontSize: 13 };

/** `rowSelection.enableClickSelection`, and what `selectionPersistence` does with the selection. */
export function RowClickSelectionDemo() {
  const apiRef = useRef<IGridAPI | null>(null);
  const [clickSelects, setClickSelects] = useState(true);
  const [single, setSingle] = useState(false);
  const [checkboxes, setCheckboxes] = useState(false);
  const [cellCursor, setCellCursor] = useState(true);
  const [lockBlocked, setLockBlocked] = useState(false);
  const [persistence, setPersistence] = useState<Persistence>("keep");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [cells, setCells] = useState("");

  const isRowSelectable = useMemo(
    () => (lockBlocked ? (node: IRowNode) => (node.data as OrderRow).status !== "Blocked" : undefined),
    [lockBlocked],
  );

  const show = (snapshot: SelectionSnapshot) => {
    setSelectedIds(snapshot.selectedRowIds);
    if (apiRef.current) setCells(describeCells(apiRef.current, snapshot));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: 12 }}>
      <div style={{ ...panel, padding: "12px 14px" }}>
        <h2 style={{ fontSize: 18, marginBottom: 4 }}>Row click selection</h2>
        <p style={{ fontSize: 13, lineHeight: 1.45, opacity: 0.75 }}>
          Click a row to select it, Ctrl/Cmd-click to toggle, Shift-click for a range; Space and Shift+Space do the same from the cell cursor.
          {" "}Drag across cells for a cell range. With “Keep”, sorting or filtering moves the cursor and range along with their rows.
        </p>
      </div>

      <div style={{ ...panel, display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "8px 12px" }}>
        <label style={field}>
          <input type="checkbox" checked={clickSelects} onChange={event => setClickSelects(event.target.checked)} />
          Click selects the row
        </label>
        <label style={field}>
          <input type="checkbox" checked={single} onChange={event => setSingle(event.target.checked)} />
          Single row
        </label>
        <label style={field}>
          <input type="checkbox" checked={checkboxes} onChange={event => setCheckboxes(event.target.checked)} />
          Checkbox column
        </label>
        <label style={field}>
          <input type="checkbox" checked={cellCursor} onChange={event => setCellCursor(event.target.checked)} />
          Cell cursor
        </label>
        <label style={field}>
          <input type="checkbox" checked={lockBlocked} onChange={event => setLockBlocked(event.target.checked)} />
          Lock &quot;Blocked&quot; rows
        </label>
        <label style={field}>
          On sort/filter
          <select value={persistence} onChange={event => setPersistence(event.target.value as Persistence)}>
            <option value="keep">Keep selection</option>
            <option value="clear">Clear selection</option>
          </select>
        </label>
        <button className="btn" type="button" onClick={() => apiRef.current && flipSort(apiRef.current)}>
          Flip sort by total
        </button>
        <button className="btn" type="button" onClick={() => apiRef.current && toggleEastFilter(apiRef.current)}>
          Toggle East filter
        </button>
      </div>

      <div style={{ display: "flex", flex: 1, minHeight: 0, gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <Grid
            // selectionPersistence is fixed at creation, so changing it builds the grid again.
            key={persistence}
            rowData={ROWS}
            columnDefs={COLUMNS}
            rowIdKey="id"
            selectionPersistence={persistence}
            rowSelection={{ mode: single ? "single" : "multiple", checkboxes, enableClickSelection: clickSelects }}
            cellSelection={cellCursor}
            isRowSelectable={isRowSelectable}
            style={{ width: "100%", height: "100%" }}
            onGridReady={(api) => {
              apiRef.current = api;
              show(api.getSelection());
            }}
            onSelectionChanged={({ snapshot }) => show(snapshot)}
          />
        </div>

        <aside style={{ ...panel, width: 240, flexShrink: 0, overflow: "auto", padding: 12, boxSizing: "border-box" }}>
          <h3 style={{ fontSize: 14, marginBottom: 8 }}>Selected rows</h3>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{selectedIds.length}</div>
          <div style={{ fontSize: 12, opacity: 0.75, marginTop: 6 }}>{cells}</div>
          <div style={{ fontSize: 12, lineHeight: 1.6, marginTop: 12 }}>{selectedIds.join(", ")}</div>
        </aside>
      </div>
    </div>
  );
}

export default RowClickSelectionDemo;
