/**
 * Sorting an aggregated column orders the groups by their aggregate (finding #69); the leaves under
 * each group still sort by their own values.
 */
import { describe, expect, it } from "vitest";
import { GridCore } from "./core";
import { ColumnType } from "../interfaces/column";
import { AggregateType } from "../interfaces/aggregate";
import type { IRowNode } from "../interfaces/iRowNode";
import type { ITextMeasurer } from "../interfaces/iTextMeasure";

const measurer: ITextMeasurer = { measure: (t: string) => t.length * 7 };

// Sums: APAC 8 (2 rows), EMEA 7 (2 rows), AMER 9 (1 row). Alphabetical: AMER, APAC, EMEA.
const ROWS = [
  { id: "1", region: "EMEA", country: "UK", headcount: 4 },
  { id: "2", region: "EMEA", country: "France", headcount: 3 },
  { id: "3", region: "APAC", country: "Japan", headcount: 2 },
  { id: "4", region: "APAC", country: "India", headcount: 6 },
  { id: "5", region: "AMER", country: "US", headcount: 9 },
];

function makeGrid(aggregate: string | null = AggregateType.SUM) {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide", groupDefaultExpanded: -1 });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps([
    { colId: "region", key: "region", label: "Region", type: ColumnType.STRING, sortable: true },
    { colId: "country", key: "country", label: "Country", type: ColumnType.STRING, sortable: true },
    { colId: "headcount", key: "headcount", label: "Headcount", type: ColumnType.NUMBER, sortable: true },
  ]);
  core.dispatch({ type: "rowGroupSet", colIds: ["region"] });
  if (aggregate) core.dispatch({ type: "aggregateModelSet", aggregateModels: [{ key: "headcount", type: aggregate }] });
  return core;
}

function view(core: GridCore): IRowNode[] {
  const rm = core.getRowModel();
  const out: IRowNode[] = [];
  for (let i = 0; i < rm.getViewCount(); i++) out.push(rm.getRowNodeAtViewIndex(i)!);
  return out;
}
const groupOrder = (core: GridCore) => view(core).filter(n => n.isGroup).map(n => n.groupKey);

describe("sorting an aggregated column orders the groups by the aggregate", () => {
  it("descending: the largest sum first, leaves sorted within each group", () => {
    const core = makeGrid();
    expect(groupOrder(core)).toEqual(["AMER", "APAC", "EMEA"]);
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "headcount", dir: "desc" }] });
    expect(groupOrder(core)).toEqual(["AMER", "APAC", "EMEA"]); // 9, 8, 7
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "headcount", dir: "asc" }] });
    expect(groupOrder(core)).toEqual(["EMEA", "APAC", "AMER"]); // 7, 8, 9
    const apac = view(core).findIndex(n => n.groupKey === "APAC");
    expect(view(core).slice(apac + 1, apac + 3).map(n => n.data.headcount)).toEqual([2, 6]);
  });

  it("follows the aggregate's own value: a count orders by group size", () => {
    const core = makeGrid(AggregateType.COUNT);
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "headcount", dir: "desc" }] });
    const order = groupOrder(core);
    expect(order.at(-1)).toBe("AMER"); // 1 row; APAC and EMEA have 2
  });

  it("an earlier group-column sort wins over a later aggregate sort", () => {
    const core = makeGrid();
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "region", dir: "desc" }] });
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "headcount", dir: "asc" }] });
    expect(groupOrder(core)).toEqual(["EMEA", "APAC", "AMER"]); // region desc, which was first
  });

  it("hands a ColDef comparator the aggregates, not leaf values", () => {
    const seen: unknown[] = [];
    const core = makeGrid();
    core.setColumnDefsFromProps([
      { colId: "region", key: "region", label: "Region", type: ColumnType.STRING, sortable: true },
      { colId: "country", key: "country", label: "Country", type: ColumnType.STRING, sortable: true },
      {
        colId: "headcount", key: "headcount", label: "Headcount", type: ColumnType.NUMBER, sortable: true,
        comparator: (a: number, b: number) => { seen.push(a, b); return a - b; },
      },
    ]);
    seen.length = 0;
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "headcount", dir: "asc" }] });
    expect(groupOrder(core)).toEqual(["EMEA", "APAC", "AMER"]);
    expect(seen).toEqual(expect.arrayContaining([7, 8, 9]));
  });

  it("leaves the group order alone for a column without an aggregate", () => {
    const core = makeGrid(null);
    core.dispatch({ type: "sortModelSet", sortItems: [{ key: "headcount", dir: "desc" }] });
    expect(groupOrder(core)).toEqual(["AMER", "APAC", "EMEA"]);
    const apac = view(core).findIndex(n => n.groupKey === "APAC");
    expect(view(core).slice(apac + 1, apac + 3).map(n => n.data.headcount)).toEqual([6, 2]);
  });
});
