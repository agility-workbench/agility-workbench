/**
 * api.expandGroupsToLevel(level) — expand-to-level (finding #75): groups above `level` open, the
 * rest closed, as `groupDefaultExpanded` reads its number; one mutation however many nodes move.
 */
import { describe, expect, it, vi } from "vitest";
import { GridAPI } from "./api";
import { GridCore } from "../core/core";
import { ColumnType } from "../interfaces/column";
import type { IGridAPI } from "../interfaces/iGridAPI";
import type { ITextMeasurer } from "../interfaces/iTextMeasure";
import type { GridEventModelUpdatedParams, GridEventRowGroupOpenedParams } from "../events/events";

const measurer: ITextMeasurer = { measure: text => text.length * 7 };

const ROWS = [
  { id: "1", region: "EMEA", country: "UK", headcount: 4 },
  { id: "2", region: "EMEA", country: "France", headcount: 3 },
  { id: "3", region: "APAC", country: "Japan", headcount: 2 },
  { id: "4", region: "APAC", country: "India", headcount: 6 },
];

function makeGrid(groupBy: string[] = ["region", "country"]): { core: GridCore; api: IGridAPI } {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide" });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps([
    { colId: "region", key: "region", label: "Region", type: ColumnType.STRING },
    { colId: "country", key: "country", label: "Country", type: ColumnType.STRING },
    { colId: "headcount", key: "headcount", label: "Headcount", type: ColumnType.NUMBER },
  ]);
  const api = new GridAPI(core);
  api.setRowGroupColumns(groupBy);
  return { core, api };
}

const expandedLevels = (api: IGridAPI) =>
  api.getGroupNodes().map(n => [n.level, !!n.isExpanded] as const).sort();

describe("api.expandGroupsToLevel", () => {
  it("opens the top level only for 1", () => {
    const { api } = makeGrid();
    api.expandGroupsToLevel(1);
    expect(api.getGroupNodes().filter(n => n.level === 0).every(n => n.isExpanded)).toBe(true);
    expect(api.getGroupNodes().filter(n => n.level === 1).every(n => !n.isExpanded)).toBe(true);
    // 2 regions + 4 countries, no leaves
    expect(api.getDisplayedRowCount()).toBe(6);
  });

  it("expands everything for -1 and collapses everything for 0", () => {
    const { api } = makeGrid();
    api.expandGroupsToLevel(-1);
    expect(expandedLevels(api).every(([, open]) => open)).toBe(true);
    expect(api.getDisplayedRowCount()).toBe(10);
    api.expandGroupsToLevel(0);
    expect(expandedLevels(api).every(([, open]) => !open)).toBe(true);
    expect(api.getDisplayedRowCount()).toBe(2);
  });

  it("moves nodes both ways in one mutation: one modelUpdated, one rowGroupOpened per direction", () => {
    const { core, api } = makeGrid();
    api.expandGroupsToLevel(-1);
    const model: GridEventModelUpdatedParams[] = [];
    const opened: GridEventRowGroupOpenedParams[] = [];
    core.on("modelUpdated", ev => model.push(ev));
    core.on("rowGroupOpened", ev => opened.push(ev));
    // From fully open to "top level only" collapses the level-1 nodes; reopen one first so the
    // call has to move nodes in both directions.
    api.setGroupExpanded(api.getGroupNodes().find(n => n.level === 0)!.id, false);
    model.length = 0;
    opened.length = 0;

    api.expandGroupsToLevel(1);

    expect(model).toEqual([{ reason: "group", step: "group", rowCount: 6 }]);
    expect(opened.map(ev => ev.expanded)).toEqual([false, true]);
    expect(opened[0].groupIds).toHaveLength(4);
    expect(opened[1].groupIds).toHaveLength(1);
  });

  it("is silent when nothing would change", () => {
    const { core, api } = makeGrid();
    api.expandGroupsToLevel(1);
    const events: unknown[] = [];
    core.on("modelUpdated", ev => events.push(ev));
    core.on("rowGroupOpened", ev => events.push(ev));
    api.expandGroupsToLevel(1);
    expect(events).toEqual([]);
  });

  it("works on client-side tree data, where parents are the group nodes", () => {
    const core = new GridCore(measurer, {
      rowIdKey: "id",
      rowModelType: "clientSide",
      treeData: { mode: "path", getPath: (row: any) => row.path },
    });
    core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
    core.setRowData([
      { id: "paris", name: "Paris", path: ["World", "Europe", "France", "Paris"] },
      { id: "berlin", name: "Berlin", path: ["World", "Europe", "Germany", "Berlin"] },
    ]);
    core.setColumnDefsFromProps([{ colId: "name", key: "name", label: "Name", type: ColumnType.STRING }]);
    const api = new GridAPI(core);
    api.expandGroupsToLevel(2);
    // World and Europe open; France and Germany shown, closed.
    expect(api.getDisplayedRowCount()).toBe(4);
    api.expandGroupsToLevel(-1);
    expect(api.getDisplayedRowCount()).toBe(6);
  });

  it("ignores a bad level with a warning, and does nothing on an ungrouped grid", () => {
    const { api } = makeGrid();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    api.expandGroupsToLevel(1.5);
    api.expandGroupsToLevel(-2);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
    expect(expandedLevels(api).every(([, open]) => !open)).toBe(true);

    const flat = makeGrid([]);
    flat.api.expandGroupsToLevel(-1);
    expect(flat.api.getDisplayedRowCount()).toBe(4);
  });
});
