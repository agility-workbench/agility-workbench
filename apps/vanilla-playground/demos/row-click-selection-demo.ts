import {
  createGrid, ColumnType, FilterType, type ColDef, type IGridAPI, type IRowNode, type SelectionSnapshot,
} from "@grid";

import { btn, checkbox, demoRoot, field, gridHost, h, select } from "../dom";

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

const COLUMNS: ColDef[] = [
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

/** `rowSelection.enableClickSelection`, and what `selectionPersistence` does with the selection. */
export function mountRowClickSelectionDemo(container: HTMLElement): () => void {
  let clickSelects = true;
  let single = false;
  let checkboxes = false;
  let cellCursor = true;
  let lockBlocked = false;
  let persistence: Persistence = "keep";
  let api: IGridAPI;

  const host = gridHost();
  const panel = { border: "1px solid var(--pte-frame-border-color, #d1d5db)", borderRadius: "8px" };
  const count = h("div", { style: { fontSize: "24px", fontWeight: "700" } });
  const cells = h("div", { style: { fontSize: "12px", opacity: "0.75", marginTop: "6px" } });
  const ids = h("div", { style: { fontSize: "12px", lineHeight: "1.6", marginTop: "12px" } });

  container.appendChild(demoRoot(
    h("div", { style: { ...panel, padding: "12px 14px" } },
      h("h2", { text: "Row click selection", style: { fontSize: "18px", marginBottom: "4px" } }),
      h("p", {
        style: { fontSize: "13px", lineHeight: "1.45", opacity: "0.75" },
        text: "Click a row to select it, Ctrl/Cmd-click to toggle, Shift-click for a range; Space and Shift+Space do the same from the cell cursor."
          + " Drag across cells for a cell range. With “Keep”, sorting or filtering moves the cursor and range along with their rows.",
      }),
    ),
    h("div", {
      style: { ...panel, display: "flex", alignItems: "center", gap: "16px", flexWrap: "wrap", padding: "8px 12px" },
    },
      field("Click selects the row", checkbox(clickSelects, value => { clickSelects = value; applyOptions(); })),
      field("Single row", checkbox(single, value => { single = value; applyOptions(); })),
      field("Checkbox column", checkbox(checkboxes, value => { checkboxes = value; applyOptions(); })),
      field("Cell cursor", checkbox(cellCursor, value => { cellCursor = value; applyOptions(); })),
      field('Lock "Blocked" rows', checkbox(lockBlocked, value => { lockBlocked = value; applyOptions(); })),
      field("On sort/filter", select(
        [{ value: "keep", label: "Keep selection" }, { value: "clear", label: "Clear selection" }],
        persistence,
        value => {
          // Fixed at creation, so the grid is built again.
          persistence = value as Persistence;
          api.destroy();
          build();
        },
      )),
      btn("Flip sort by total", () => flipSort(api)),
      btn("Toggle East filter", () => toggleEastFilter(api)),
    ),
    h("div", { style: { display: "flex", flex: "1", minHeight: "0", gap: "12px" } },
      host,
      h("aside", {
        style: { ...panel, width: "240px", flexShrink: "0", overflow: "auto", padding: "12px", boxSizing: "border-box" },
      },
        h("h3", { text: "Selected rows", style: { fontSize: "14px", marginBottom: "8px" } }),
        count, cells, ids,
      ),
    ),
  ));

  build();

  function build(): void {
    api = createGrid(host, {
      rowData: buildRows(),
      columnDefs: COLUMNS,
      rowIdKey: "id",
      selectionPersistence: persistence,
      ...liveOptions(),
      onSelectionChanged: ({ snapshot }) => render(snapshot),
    });
    render(api.getSelection());
  }

  function liveOptions() {
    return {
      rowSelection: {
        mode: single ? "single" as const : "multiple" as const,
        checkboxes,
        enableClickSelection: clickSelects,
      },
      cellSelection: cellCursor,
      isRowSelectable: lockBlocked
        ? (node: IRowNode) => (node.data as OrderRow).status !== "Blocked"
        : undefined,
    };
  }

  function applyOptions(): void {
    api.updateGridOptions(liveOptions());
  }

  function render(snapshot: SelectionSnapshot): void {
    count.textContent = String(snapshot.selectedRowIds.length);
    cells.textContent = describeCells(api, snapshot);
    ids.textContent = snapshot.selectedRowIds.join(", ");
  }

  return () => api.destroy();
}
