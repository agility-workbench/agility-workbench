/**
 * External filter (finding #62): `isExternalFilterPresent` / `doesExternalFilterPass` filter data
 * rows on the client-side model, ANDed with column filters and the quick filter;
 * `api.refreshExternalFilter()` re-runs it after the application's state changes.
 */
import { describe, expect, it, vi } from "vitest";
import { GridCore } from "./core";
import { GridAPI } from "../api/api";
import { ColumnType } from "../interfaces/column";
import { FilterType } from "../interfaces/filter";
import type { GridOptions } from "../interfaces/gridOptions";
import type { IRowNode } from "../interfaces/iRowNode";
import type { ITextMeasurer } from "../interfaces/iTextMeasure";
import type { GridEventFilterChangedParams } from "../events/events";

const measurer: ITextMeasurer = { measure: (t: string) => t.length * 7 };

const ROWS = [
  { id: "1", region: "EMEA", country: "UK", headcount: 4 },
  { id: "2", region: "EMEA", country: "France", headcount: 3 },
  { id: "3", region: "APAC", country: "Japan", headcount: 2 },
  { id: "4", region: "APAC", country: "India", headcount: 6 },
];

function makeGrid(options: GridOptions = {}) {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps([
    { colId: "region", key: "region", label: "Region", type: ColumnType.STRING },
    { colId: "country", key: "country", label: "Country", type: ColumnType.STRING },
    { colId: "headcount", key: "headcount", label: "Headcount", type: ColumnType.NUMBER },
  ]);
  return { core, api: new GridAPI(core) };
}

const visibleIds = (api: GridAPI) => {
  const ids: string[] = [];
  for (let i = 0; i < api.getDisplayedRowCount(); i++) ids.push(String(api.getDisplayedRowAtIndex(i)!.id));
  return ids;
};

describe("external filter", () => {
  it("filters data rows while present, and re-runs on refreshExternalFilter", () => {
    const state = { minHeadcount: 0 };
    const { api } = makeGrid({
      isExternalFilterPresent: () => state.minHeadcount > 0,
      doesExternalFilterPass: (node: IRowNode) => node.data.headcount >= state.minHeadcount,
    });
    expect(visibleIds(api)).toEqual(["1", "2", "3", "4"]);

    state.minHeadcount = 4;
    expect(visibleIds(api)).toEqual(["1", "2", "3", "4"]); // not until asked
    api.refreshExternalFilter();
    expect(visibleIds(api)).toEqual(["1", "4"]);

    state.minHeadcount = 0;
    api.refreshExternalFilter();
    expect(visibleIds(api)).toEqual(["1", "2", "3", "4"]);
  });

  it("is ANDed with column filters and the quick filter, and kept through sorts and data changes", () => {
    const { core, api } = makeGrid({
      isExternalFilterPresent: () => true,
      doesExternalFilterPass: (node: IRowNode) => node.data.region === "EMEA",
    });
    expect(visibleIds(api)).toEqual(["1", "2"]);
    core.setFilterModel([{
      col: core.getColumnModel().getByColId("headcount")!,
      key: "headcount",
      filters: [{ type: FilterType.GT, values: [3] }],
    }]);
    expect(visibleIds(api)).toEqual(["1"]);
    core.setFilterModel([]);
    api.setQuickFilter("france");
    expect(visibleIds(api)).toEqual(["2"]);
    api.setQuickFilter("");
    api.setSortModel([{ colId: "headcount", dir: "asc" }]);
    expect(visibleIds(api)).toEqual(["2", "1"]);
    api.applyTransaction({ add: [{ id: "5", region: "EMEA", country: "Spain", headcount: 1 }] });
    expect(visibleIds(api)).toEqual(["5", "2", "1"]);
  });

  it("filters leaves under grouping; groups follow their surviving leaves", () => {
    const { api } = makeGrid({
      isExternalFilterPresent: () => true,
      doesExternalFilterPass: (node: IRowNode) => node.data.country !== "Japan" && node.data.country !== "India",
    });
    api.setRowGroupColumns(["region"]);
    expect(api.getGroupNodes().map(n => n.groupKey)).toEqual(["EMEA"]);
  });

  it("emits filterChanged with source external and follows the page/selection rules", () => {
    let on = false;
    const { core, api } = makeGrid({
      isExternalFilterPresent: () => on,
      doesExternalFilterPass: (node: IRowNode) => node.id === "4",
    });
    api.setPagination({ enabled: true, pageSize: 2 });
    api.goToPage(1);
    const events: GridEventFilterChangedParams[] = [];
    core.on("filterChanged", ev => events.push(ev));
    on = true;
    api.refreshExternalFilter();
    expect(events).toEqual([{ source: "external", changedColIds: [], changedColInstanceIds: [] }]);
    expect(api.getPaginationInfo().pageIndex).toBe(0);
    expect(visibleIds(api)).toEqual(["4"]);
  });

  it("is a no-op with one warning on the server-side row model", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const core = new GridCore(measurer, {
      rowIdKey: "id",
      rowModelType: "serverSide",
      serverSideDataSource: { getRows: () => {} },
      isExternalFilterPresent: () => true,
      doesExternalFilterPass: () => false,
    } as GridOptions);
    const api = new GridAPI(core);
    api.refreshExternalFilter();
    api.refreshExternalFilter();
    const external = warn.mock.calls.filter(c => String(c[0]).includes("isExternalFilterPresent"));
    expect(external).toHaveLength(1);
    warn.mockRestore();
  });
});
