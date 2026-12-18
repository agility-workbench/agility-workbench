import { useCallback, useMemo, useRef, useState } from "react";

import { Grid } from "@react-grid";
import type { ReactColDef } from "@react-grid";
import { ColumnType } from "@grid/interfaces/column";
import type { IGridAPI } from "@grid/interfaces/iGridAPI";
import type { GridEventRowDragCancelParams, GridEventRowDragEndParams } from "@grid/events/events";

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
export function RowDragDemo() {
  const apiRef = useRef<IGridAPI | null>(null);
  const rows = useMemo(() => buildRows(), []);
  const [managed, setManaged] = useState(true);
  const [multiRow, setMultiRow] = useState(false);
  const [entries, setEntries] = useState<string[]>([]);
  const log = useCallback((text: string) => setEntries(prev => [text, ...prev].slice(0, MAX_LOG)), []);

  const columnDefs = useMemo<ReactColDef<TaskRow>[]>(() => [
    // The grip lives here; a function could decide per row instead of `true`.
    { colId: "task", key: "task", label: "Task", width: 170, rowDrag: true },
    { colId: "owner", key: "owner", label: "Owner", width: 120 },
    { colId: "estimate", key: "estimate", label: "Estimate (h)", width: 130, type: ColumnType.NUMBER },
    { colId: "done", key: "done", label: "Done", width: 90, type: ColumnType.BOOLEAN },
  ], []);

  const onRowDragEnd = useCallback((ev: GridEventRowDragEndParams) => log(
    `${ev.source} drop ${ev.target.position} ${ev.target.overRowId}: `
    + (ev.managed ? `moved ${ev.movedRowIds.join(", ") || "nothing"}${ev.sortCleared ? ", sort cleared" : ""}` : "unmanaged, nothing moved"),
  ), [log]);
  const onRowDragCancel = useCallback(
    (ev: GridEventRowDragCancelParams) => log(`cancel (${ev.reason}): ${ev.rowIds.join(", ")}`),
    [log],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, height: "100%", minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={managed} onChange={e => setManaged(e.target.checked)} />
          Managed (the grid moves rows)
        </label>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={multiRow} onChange={e => setMultiRow(e.target.checked)} />
          Drag selected rows together
        </label>
        <button type="button" className="btn" onClick={() => apiRef.current?.setSortModel([{ colId: "estimate", dir: "desc" }])}>
          Sort by estimate
        </button>
        <button type="button" className="btn" onClick={() => apiRef.current?.undo()}>Undo</button>
        <button type="button" className="btn" onClick={() => setEntries([])}>Clear log</button>
      </div>
      <p style={{ margin: 0, fontSize: 13, color: "#6b7280", lineHeight: 1.5 }}>
        Drag a task by its grip; hold it near the bottom edge to scroll; Escape cancels. Alt+Arrow Up/Down
        moves the focused row. Sort first: a managed drop clears the sort and keeps what you see. Done rows
        have no grip (isRowDraggable).
      </p>
      <div style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        <Grid<TaskRow>
          apiRef={apiRef}
          rowData={rows}
          columnDefs={columnDefs}
          rowIdKey="id"
          rowSelection={{ checkboxes: true }}
          rowDragManaged={managed}
          rowDragMultiRow={multiRow}
          isRowDraggable={node => !node.data?.done}
          onRowDragStart={ev => log(`start: ${ev.rowIds.join(", ")}`)}
          onRowDragEnd={onRowDragEnd}
          onRowDragCancel={onRowDragCancel}
          style={{ width: "100%", height: "100%" }}
        />
      </div>
      <ol
        style={{
          margin: 0, padding: "6px 6px 6px 28px", fontSize: 12, fontFamily: "monospace",
          minHeight: 100, maxHeight: 160, overflow: "auto",
          border: "1px solid var(--pte-frame-border-color, #ccc)", borderRadius: 6,
        }}
      >
        {entries.map((entry, index) => <li key={`${index}-${entry}`}>{entry}</li>)}
      </ol>
    </div>
  );
}

export default RowDragDemo;
