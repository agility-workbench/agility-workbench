// @vitest-environment happy-dom
/**
 * The footer status bar (`statusBar`, finding #116): row count (filtered of total), selected rows,
 * and the selected range's figures, live through updateGridOptions.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createGrid } from "../../createGrid";
import type { CreateGridOptions } from "../../createGrid";
import { AggregateType } from "../../interfaces/aggregate";
import { ColumnType } from "../../interfaces/column";
import type { IGridAPI } from "../../interfaces/iGridAPI";

beforeAll(() => {
  (HTMLCanvasElement.prototype as any).getContext = () => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  });
});

let host: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  host.style.height = "400px";
  host.style.width = "800px";
  document.body.appendChild(host);
});

const raf = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

const rowData = [
  { id: 1, name: "Widget", qty: 4, price: 2.5 },
  { id: 2, name: "Gadget", qty: 6, price: 1 },
  { id: 3, name: "Doohickey", qty: null, price: 10 },
];

function mount(extra: Partial<CreateGridOptions> = {}): IGridAPI {
  return createGrid(host, {
    rowIdKey: "id",
    columnDefs: [
      { key: "name", label: "Name", type: ColumnType.STRING },
      { key: "qty", label: "Qty", type: ColumnType.NUMBER },
      { key: "price", label: "Price", type: ColumnType.NUMBER },
    ],
    rowData,
    statusBar: true,
    ...extra,
  });
}

const zone = () => host.querySelector<HTMLElement>(".pte-footer-status")!;
const items = () => [...zone().querySelectorAll(".pte-status-item")].map(el => el.textContent);
const colIdx = (api: IGridAPI, colId: string) =>
  api.getColumnModel().getLeaves().findIndex(col => col.colId === colId);

describe("status bar", () => {
  it("shows the row count and keeps the footer on screen for it alone", async () => {
    mount();
    await raf();
    // The footer has no pagination and no aggregates here: the status bar alone keeps it shown.
    expect(zone().parentElement!.classList.contains("visible")).toBe(true);
    expect(zone().hidden).toBe(false);
    expect(zone().getAttribute("aria-label")).toBe("Status");
    expect(items()).toEqual(["Rows: 3"]);
  });

  it("says how many rows a filter leaves, and how many rows are selected", async () => {
    const api = mount({ rowSelection: { mode: "multiple" } as any });
    api.setQuickFilter("get");
    await raf();
    expect(items()).toEqual(["Rows: 2 of 3"]);
    api.setQuickFilter("");
    api.selectRow(0);
    await raf();
    expect(items()).toContain("Selected: 1");
  });

  it("sums, averages and counts a selected range: numbers only, blanks not counted", async () => {
    const api = mount();
    api.selectRange(0, colIdx(api, "qty"));
    api.extendRangeTo(2, colIdx(api, "price"));
    await raf();
    // qty 4, 6, (blank) + price 2.5, 1, 10 → 5 non-blank cells, sum 23.5.
    expect(items().slice(1)).toEqual(["Sum: 23.5", "Average: 4.7", "Count: 5"]);
  });

  it("follows panels and rangeAggregates, and turns off and on live", async () => {
    const api = mount({ statusBar: { panels: ["rangeAggregates"], rangeAggregates: ["min", "max"] } });
    api.selectRange(0, colIdx(api, "qty"));
    api.extendRangeTo(1, colIdx(api, "qty"));
    await raf();
    expect(items()).toEqual(["Min: 4", "Max: 6"]);
    api.updateGridOptions({ statusBar: false });
    expect(zone().hidden).toBe(true);
    api.updateGridOptions({ statusBar: true });
    expect(zone().hidden).toBe(false);
    expect(items()[0]).toBe("Rows: 3");
  });

  it("formats a range of group sums as the column does, and of group counts as plain numbers", async () => {
    const api = mount({
      statusBar: { panels: ["rangeAggregates"], rangeAggregates: ["sum"] },
      columnDefs: [
        { key: "name", label: "Name", type: ColumnType.STRING },
        { key: "price", label: "Price", type: ColumnType.CURRENCY },
      ],
    });
    api.setRowGroupColumns(["name"]);
    const sumOf = async (type: AggregateType) => {
      api.setAggregates([{ colId: "price", type }]);
      api.selectRange(0, colIdx(api, "price"));
      api.extendRangeTo(2, colIdx(api, "price"));
      await raf();
      return items();
    };
    expect(await sumOf(AggregateType.SUM)).toEqual(["Sum: $13.50"]);
    expect(await sumOf(AggregateType.COUNT)).toEqual(["Sum: 3"]);
  });

  it("shows nothing for a single cell", async () => {
    const api = mount({ statusBar: { panels: ["rangeAggregates"] } });
    api.setFocusedCell(0, colIdx(api, "qty"));
    await raf();
    expect(items()).toEqual([]);
  });
});
