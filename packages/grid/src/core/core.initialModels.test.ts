/**
 * Declarative starting state from column definitions (#46):
 *  - ColDef.rowGroup / rowGroupIndex — initial grouping, ordered by rowGroupIndex.
 *  - ColDef.initialFilter — a column's starting filter.
 *  - GridOptions.initialFilterModel — grid-level starting filter; fills only columns not covered.
 *  - Seeding happens once (first column setup); later columnDefs updates keep the user's changes.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { GridCore } from "./core";
import { ColDef, ColumnType } from "../interfaces/column";
import { FilterType } from "../interfaces/filter";
import { GridOptions } from "../interfaces/gridOptions";
import { ITextMeasurer } from "../interfaces/iTextMeasure";

const measurer: ITextMeasurer = { measure: (t: string) => t.length * 7 };

const ROWS = [
  { id: "1", region: "N", city: "A", n: 2 },
  { id: "2", region: "S", city: "B", n: 1 },
  { id: "3", region: "N", city: "B", n: 3 },
  { id: "4", region: "S", city: "A", n: 5 },
];

function grid(options: Partial<GridOptions>, defs: ColDef[], dataFirst = true): GridCore {
  const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide", ...options });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  if (dataFirst) core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps(defs);
  if (!dataFirst) core.setRowData(ROWS.map(r => ({ ...r })));
  return core;
}

function viewIds(core: GridCore): string[] {
  const rm = core.getRowModel();
  const out: string[] = [];
  for (let i = 0; i < rm.getViewCount(); i++) out.push(String(rm.getRowNodeAtViewIndex(i)!.id));
  return out;
}

const groupColIds = (core: GridCore) => core.getRowGroupColumns().map(c => c.colId);
const filterColIds = (core: GridCore) => core.getFilterModel().items.map(i => i.col.colId);

const DEFS = (extra: Record<string, Partial<ColDef>> = {}): ColDef[] => [
  { colId: "region", key: "region", label: "Region", type: ColumnType.STRING, ...extra.region },
  { colId: "city", key: "city", label: "City", type: ColumnType.STRING, ...extra.city },
  { colId: "n", key: "n", label: "N", type: ColumnType.NUMBER, ...extra.n },
];

afterEach(() => vi.restoreAllMocks());

describe("ColDef.rowGroup / rowGroupIndex", () => {
  it("groups by the flagged column on first load, data before or after the columns", () => {
    for (const dataFirst of [true, false]) {
      const core = grid({}, DEFS({ region: { rowGroup: true } }), dataFirst);
      expect(groupColIds(core)).toEqual(["region"]);
      // Two collapsed group rows.
      expect(core.getRowModel().getViewCount()).toBe(2);
    }
  });

  it("orders levels by rowGroupIndex (which implies rowGroup), then definition order", () => {
    const core = grid({}, DEFS({ region: { rowGroup: true }, city: { rowGroupIndex: 0 } }));
    expect(groupColIds(core)).toEqual(["city", "region"]);
  });

  it("seeds once: ungrouping sticks across a later columnDefs update", () => {
    const core = grid({}, DEFS({ region: { rowGroup: true } }));
    core.setRowGroupModel([]);
    core.setColumnDefsFromProps(DEFS({ region: { rowGroup: true } }));
    expect(groupColIds(core)).toEqual([]);
  });

  it("skips a non-groupable column with a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const core = grid({}, DEFS({ region: { rowGroup: true, groupable: false }, city: { rowGroup: true } }));
    expect(groupColIds(core)).toEqual(["city"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"region" sets rowGroup'));
  });

  it("emits a group columnsChanged so listeners see the grouping", () => {
    const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide" });
    const reasons: string[] = [];
    core.on("columnsChanged", (e: { reason: string }) => reasons.push(e.reason));
    core.setRowData(ROWS.map(r => ({ ...r })));
    core.setColumnDefsFromProps(DEFS({ region: { rowGroup: true } }));
    expect(reasons).toContain("group");
  });
});

describe("ColDef.initialFilter / GridOptions.initialFilterModel", () => {
  const gt1 = { filters: [{ type: FilterType.GT, values: 1 }] };

  it("applies a ColDef initialFilter on first load, data before or after the columns", () => {
    for (const dataFirst of [true, false]) {
      const core = grid({}, DEFS({ n: { initialFilter: gt1 } }), dataFirst);
      expect(viewIds(core)).toEqual(["1", "3", "4"]);
      expect(filterColIds(core)).toEqual(["n"]);
    }
  });

  it("applies the grid initialFilterModel; the ColDef wins for its own column", () => {
    const core = grid(
      {
        initialFilterModel: [
          { colId: "n", filters: [{ type: FilterType.GT, values: 4 }] },
          { colId: "region", filters: [{ type: FilterType.EQ, values: "N" }] },
          { colId: "missing", filters: [{ type: FilterType.EQ, values: "x" }] },
        ],
      },
      DEFS({ n: { initialFilter: gt1 } }),
    );
    expect(filterColIds(core).sort()).toEqual(["n", "region"]);
    // n > 1 (the ColDef's, not the grid's n > 4) and region N.
    expect(viewIds(core)).toEqual(["1", "3"]);
  });

  it("skips a filter: false column", () => {
    const core = grid({ initialFilterModel: [{ colId: "n", ...gt1 }] }, DEFS({ n: { filter: false } }));
    expect(filterColIds(core)).toEqual([]);
    expect(viewIds(core)).toHaveLength(4);
  });

  it("seeds once: clearing the filter sticks across a later columnDefs update", () => {
    const core = grid({}, DEFS({ n: { initialFilter: gt1 } }));
    core.setFilterModel([]);
    core.setColumnDefsFromProps(DEFS({ n: { initialFilter: gt1 } }));
    expect(filterColIds(core)).toEqual([]);
    expect(viewIds(core)).toHaveLength(4);
  });

  it("fires filterChanged with source columns", () => {
    const core = new GridCore(measurer, { rowIdKey: "id", rowModelType: "clientSide" });
    const sources: string[] = [];
    core.on("filterChanged", (e: { source: string; changedColIds: string[] }) => sources.push(`${e.source}:${e.changedColIds.join()}`));
    core.setRowData(ROWS.map(r => ({ ...r })));
    core.setColumnDefsFromProps(DEFS({ n: { initialFilter: gt1 } }));
    expect(sources).toEqual(["columns:n"]);
  });

  it("combines with grouping: groups are built from the filtered rows", () => {
    const core = grid({ groupDefaultExpanded: -1 }, DEFS({ region: { rowGroup: true }, n: { initialFilter: gt1 } }));
    // Groups N (1, 3) and S (4): 2 group rows + 3 leaves.
    expect(core.getRowModel().getViewCount()).toBe(5);
  });
});
