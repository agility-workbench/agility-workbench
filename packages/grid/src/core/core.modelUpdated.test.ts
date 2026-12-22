/**
 * `modelUpdated` fires for every re-derivation of the view, once per mutation, with the settled
 * `rowCount` (finding #64). It used to fire only for init, the quick filter and two API calls.
 */
import { describe, expect, it } from "vitest";
import { GridCore } from "./core";
import { GridAPI } from "../api/api";
import { ColumnType } from "../interfaces/column";
import { FilterType } from "../interfaces/filter";
import type { GridOptions } from "../interfaces/gridOptions";
import type { ITextMeasurer } from "../interfaces/iTextMeasure";
import type { GridEventModelUpdatedParams } from "../events/events";

const measurer: ITextMeasurer = { measure: (t: string) => t.length * 7 };

const ROWS = [
  { id: "1", region: "EMEA", country: "UK", headcount: 4 },
  { id: "2", region: "EMEA", country: "France", headcount: 3 },
  { id: "3", region: "APAC", country: "Japan", headcount: 2 },
  { id: "4", region: "APAC", country: "India", headcount: 6 },
];

function makeGrid(options: GridOptions = {}) {
  const events: GridEventModelUpdatedParams[] = [];
  const core = new GridCore(measurer, {
    rowIdKey: "id",
    rowModelType: "clientSide",
    onModelUpdated: ev => events.push(ev),
    ...options,
  });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps([
    { colId: "region", key: "region", label: "Region", type: ColumnType.STRING, sortable: true },
    { colId: "country", key: "country", label: "Country", type: ColumnType.STRING, sortable: true },
    { colId: "headcount", key: "headcount", label: "Headcount", type: ColumnType.NUMBER },
  ]);
  const api = new GridAPI(core);
  events.length = 0;
  return { core, api, events };
}

describe("modelUpdated", () => {
  it("fires on a sort with the sort step and the row count", () => {
    const { api, events } = makeGrid();
    api.setSortModel([{ colId: "headcount", dir: "desc" }]);
    expect(events).toEqual([{ reason: "sort", step: "sort", rowCount: 4 }]);
  });

  it("fires on a column filter with the post-filter count", () => {
    const { core, events } = makeGrid();
    core.setFilterModel([{
      col: core.getColumnModel().getByColId("region")!,
      key: "region",
      filters: [{ type: FilterType.EQ, values: ["EMEA"] }],
    }]);
    expect(events.at(-1)).toEqual({ reason: "filter", step: "filter", rowCount: 2 });
  });

  it("fires on the quick filter as a filter change", () => {
    const { api, events } = makeGrid();
    api.setQuickFilter("japan");
    expect(events).toEqual([{ reason: "filter", step: "filter", rowCount: 1 }]);
  });

  it("fires on grouping and on expansion, counting group rows", () => {
    const { api, events } = makeGrid();
    api.setRowGroupColumns(["region"]);
    expect(events.at(-1)).toMatchObject({ reason: "group", step: "group", rowCount: 2 });
    events.length = 0;
    api.setAllGroupsExpanded(true);
    expect(events).toEqual([{ reason: "group", step: "group", rowCount: 6 }]);
  });

  it("fires on new row data and on a transaction", () => {
    const { api, events } = makeGrid();
    api.setRowData(ROWS.slice(0, 3).map(r => ({ ...r })));
    expect(events.at(-1)).toMatchObject({ reason: "rowData", rowCount: 3 });
    events.length = 0;
    api.applyTransaction({ add: [{ id: "9", region: "AMER", country: "US", headcount: 1 }] });
    expect(events.at(-1)).toMatchObject({ reason: "transaction", rowCount: 4 });
  });

  it("fires on a page change; rowCount stays the total across pages", () => {
    const { api, events } = makeGrid();
    api.setPagination({ enabled: true, pageSize: 2 });
    events.length = 0;
    api.goToPage(1);
    expect(events).toEqual([{ reason: "pagination", step: "all", rowCount: 4 }]);
  });

  it("fires once per dispatch however many re-derivations it causes", () => {
    const { core, events } = makeGrid();
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "headcount", dir: "asc" }] });
    expect(events).toHaveLength(1);
  });

  it("reads the settled count inside a handler", () => {
    const counts: number[] = [];
    const { api, core } = makeGrid();
    core.on("modelUpdated", () => counts.push(api.getDisplayedRowCount()));
    api.setQuickFilter("japan");
    expect(counts).toEqual([1]);
    expect(counts.at(-1)).toBe(api.getDisplayedRowCount());
  });
});
