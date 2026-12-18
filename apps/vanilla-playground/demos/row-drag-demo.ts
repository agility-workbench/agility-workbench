import { createGrid, ColumnType, type ColDef } from "@grid";

import { btn, checkbox, demoRoot, field, gridHost, h, note, toolbarRow } from "../dom";

type TaskRow = { id: number; task: string; owner: string; estimate: number; done: boolean };

const OWNERS = ["Ana", "Ben", "Chloe", "Dev", "Ezra"];

function buildRows(): TaskRow[] {
  return Array.from({ length: 40 }, (_, index) => ({
    id: index + 1,
    task: `Task ${String(index + 1).padStart(2, "0")}`,
    owner: OWNERS[index % OWNERS.length],
    estimate: 1 + ((index * 7) % 13),
    done: index % 4 === 0,
  }));
}

const COLUMNS: ColDef[] = [
  // The grip lives here; a function could decide per row instead of `true`.
  { colId: "task", key: "task", label: "Task", width: 170, rowDrag: true },
  { colId: "owner", key: "owner", label: "Owner", width: 120 },
  { colId: "estimate", key: "estimate", label: "Estimate (h)", width: 130, type: ColumnType.NUMBER },
  { colId: "done", key: "done", label: "Done", width: 90, type: ColumnType.BOOLEAN },
];

const MAX_LOG = 12;

/**
 * Row drag: drag a task by its grip, hold it near the bottom edge to scroll, Escape to cancel,
 * Alt+Arrow Up/Down from the keyboard. Managed moves clear a sort (keeping the screen) and undo in
 * one step; unmanaged drops only report. Done rows are not draggable (`isRowDraggable`).
 */
export function mountRowDragDemo(container: HTMLElement): () => void {
  const host = gridHost();
  const logList = h("ol", {
    style: {
      margin: "0", padding: "6px 6px 6px 28px", fontSize: "12px", fontFamily: "monospace",
      minHeight: "100px", maxHeight: "160px", overflow: "auto",
      border: "1px solid var(--pte-frame-border-color, #ccc)", borderRadius: "6px",
    },
  });
  const entries: string[] = [];
  const log = (text: string) => {
    entries.unshift(text);
    entries.length = Math.min(entries.length, MAX_LOG);
    logList.replaceChildren(...entries.map(entry => h("li", { text: entry })));
  };

  let managed = true;
  let multiRow = false;

  const api = createGrid(host, {
    rowData: buildRows(),
    columnDefs: COLUMNS,
    rowIdKey: "id",
    rowSelection: { checkboxes: true },
    rowDragManaged: managed,
    rowDragMultiRow: multiRow,
    isRowDraggable: node => !node.data?.done,
  });

  container.appendChild(demoRoot(
    toolbarRow(
      field("Managed (the grid moves rows)", checkbox(managed, (on) => {
        managed = on;
        api.updateGridOptions({ rowDragManaged: on });
      })),
      field("Drag selected rows together", checkbox(multiRow, (on) => {
        multiRow = on;
        api.updateGridOptions({ rowDragMultiRow: on });
      })),
      btn("Sort by estimate", () => api.setSortModel([{ colId: "estimate", dir: "desc" }])),
      btn("Undo", () => api.undo()),
      btn("Clear log", () => {
        entries.length = 0;
        logList.replaceChildren();
      }),
    ),
    note(
      "Drag a task by its grip; hold it near the bottom edge to scroll; Escape cancels. Alt+Arrow Up/Down"
      + " moves the focused row. Sort first: a managed drop clears the sort and keeps what you see. Done"
      + " rows have no grip (isRowDraggable).",
    ),
    host,
    logList,
  ));

  const offs = [
    api.on("rowDragStart", ev => log(`start: ${ev.rowIds.join(", ")}`)),
    api.on("rowDragEnd", ev => log(
      `${ev.source} drop ${ev.target.position} ${ev.target.overRowId}: `
      + (ev.managed ? `moved ${ev.movedRowIds.join(", ") || "nothing"}${ev.sortCleared ? ", sort cleared" : ""}` : "unmanaged, nothing moved"),
    )),
    api.on("rowDragCancel", ev => log(`cancel (${ev.reason}): ${ev.rowIds.join(", ")}`)),
  ];

  return () => {
    offs.forEach(off => off());
    api.destroy();
  };
}
