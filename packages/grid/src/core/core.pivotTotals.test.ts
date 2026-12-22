/**
 * In-table pivot totals (finding #80): group footers and the grand-total row while pivoted
 * (`groupTotalRow` / `grandTotalRow`, client-side).
 */
import { describe, expect, it } from "vitest";
import { GridCore } from "./core";
import { ColumnType } from "../interfaces/column";
import type { ITextMeasurer } from "../interfaces/iTextMeasure";
import { AggregateType } from "../interfaces/aggregate";
import type { IRowNode } from "../interfaces/iRowNode";
import { pivotLeafColIdFromKey } from "../interfaces/pivot";

const measurer: ITextMeasurer = { measure: (t: string) => t.length * 7 };

// Region → Country, pivoted on Quarter, summing Revenue:
//   EMEA/UK: Q1 20, Q2 10   EMEA/FR: Q1 1, Q2 2   APAC/JP: Q1 5, Q2 40
const ROWS = [
  { id: "1", region: "EMEA", country: "UK", quarter: "Q2", revenue: 10 },
  { id: "2", region: "EMEA", country: "UK", quarter: "Q1", revenue: 20 },
  { id: "3", region: "EMEA", country: "FR", quarter: "Q1", revenue: 1 },
  { id: "4", region: "EMEA", country: "FR", quarter: "Q2", revenue: 2 },
  { id: "5", region: "APAC", country: "JP", quarter: "Q1", revenue: 5 },
  { id: "6", region: "APAC", country: "JP", quarter: "Q2", revenue: 40 },
];

export function makePivotGrid(options: object = {}, groupBy: string[] = ["region"]) {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps([
    { colId: "region", key: "region", label: "Region", type: ColumnType.STRING },
    { colId: "country", key: "country", label: "Country", type: ColumnType.STRING },
    { colId: "quarter", key: "quarter", label: "Quarter", type: ColumnType.STRING },
    { colId: "revenue", key: "revenue", label: "Revenue", type: ColumnType.NUMBER },
  ]);
  core.dispatch({ type: "pivotModeSet", on: true });
  core.dispatch({ type: "rowGroupSet", colIds: groupBy });
  core.dispatch({ type: "aggregateModelSet", aggregateModels: [{ key: "revenue", type: AggregateType.SUM }] });
  core.dispatch({ type: "pivotColumnsSet", colIds: ["quarter"] });
  return core;
}

export function viewNodes(core: GridCore): IRowNode[] {
  const rm = core.getRowModel();
  const out: IRowNode[] = [];
  for (let i = 0; i < rm.getViewCount(); i++) out.push(rm.getRowNodeAtViewIndex(i)!);
  return out;
}

/** A generated cell's value on a row, addressed by pivot path key and measure. */
export function pivotCell(core: GridCore, node: IRowNode, pathKey: string, type = AggregateType.SUM): unknown {
  const col = core.getColumnModel().getLeaves().find(c => c.colId === pivotLeafColIdFromKey(pathKey, "revenue", type));
  return col ? node.aggregateValues?.[col.instanceID] : "no such column";
}

describe("pivot total rows", () => {
  it("grandTotalRow adds a grand-total row with the generated columns' totals", () => {
    const core = makePivotGrid({ grandTotalRow: "bottom" });
    const nodes = viewNodes(core);
    const total = nodes.at(-1)!;
    expect(total.grandTotal).toBe(true);
    expect(pivotCell(core, total, "Q1")).toBe(26);
    expect(pivotCell(core, total, "Q2")).toBe(52);
    expect(nodes.filter(n => n.grandTotal)).toHaveLength(1);
  });

  it("groupTotalRow repeats an expanded group's generated cells under it", () => {
    const core = makePivotGrid({ groupTotalRow: "bottom" }, ["region", "country"]);
    const emea = core.getRowModel().getGroupNodes().find(n => n.groupKey === "EMEA" && n.level === 0)!;
    core.dispatch({ type: "groupToggleExpand", groupId: emea.id, expanded: true });
    const nodes = viewNodes(core);
    const at = nodes.findIndex(n => n.id === emea.id);
    // EMEA, UK, FR, then EMEA's footer.
    const footer = nodes[at + 3];
    expect(footer.footer).toBe(true);
    expect(footer.groupNode?.id).toBe(emea.id);
    expect(pivotCell(core, footer, "Q1")).toBe(21);
    expect(pivotCell(core, footer, "Q2")).toBe(12);
  });

  it("can be turned on and off while pivoted", () => {
    const core = makePivotGrid();
    expect(viewNodes(core).some(n => n.grandTotal)).toBe(false);
    core.setGroupTotalRows({ grandTotalRow: "top" });
    expect(viewNodes(core)[0].grandTotal).toBe(true);
    core.setGroupTotalRows({ grandTotalRow: undefined });
    expect(viewNodes(core).some(n => n.grandTotal)).toBe(false);
  });

  it("adds nothing to an ungrouped pivot, whose Total row already is the grand total", () => {
    const core = makePivotGrid({ grandTotalRow: "bottom", groupTotalRow: "bottom" }, []);
    const nodes = viewNodes(core);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].footer).toBeFalsy();
    expect(pivotCell(core, nodes[0], "Q1")).toBe(26);
  });
});
