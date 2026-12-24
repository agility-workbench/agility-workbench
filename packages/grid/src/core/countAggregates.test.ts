/**
 * A count is a number of values, not a value of the column: `count` and `distinct_count` show as
 * plain numbers on every surface, while sum, avg, min and max keep the column's formatter.
 * (Finding #171.)
 */
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { GridCore } from "./core";
import { AggregateType, type AggregateKind } from "../interfaces/aggregate";
import { ColumnType, type ColDef } from "../interfaces/column";
import type { GridOptions } from "../interfaces/gridOptions";
import type { IRowNode } from "../interfaces/iRowNode";
import { ExportRenderer } from "../renderer/exportRenderer";
import { AggregateCalculator } from "../renderer/aggregate/calculator";

const ROWS = [
  { id: "1", path: ["A"], team: "x", price: 10, due: new Date(2026, 0, 1) },
  { id: "2", path: ["A", "B"], team: "x", price: 20, due: new Date(2026, 0, 2) },
  { id: "3", path: ["A", "C"], team: "x", price: 20, due: new Date(2026, 0, 3) },
];
const COLUMNS: ColDef[] = [
  { colId: "team", key: "team", label: "Team", type: ColumnType.STRING },
  { colId: "price", key: "price", label: "Price", type: ColumnType.CURRENCY },
  { colId: "due", key: "due", label: "Due", type: ColumnType.DATE },
];

function grid(type: AggregateKind, options: Partial<GridOptions> = {}, colId = "price") {
  const core = new GridCore({ measure: (t: string) => t.length * 7 }, {
    rowIdKey: "id", rowModelType: "clientSide", groupDefaultExpanded: -1, ...options,
  });
  core.dispatch({ type: "themeFontSet", headerFont: "12px sans", cellFont: "12px sans", reason: "test" });
  core.setRowData(ROWS.map(r => ({ ...r })));
  core.setColumnDefsFromProps(COLUMNS);
  const col = core.getColumnModel().getLeaves().find(c => c.colId === colId)!;
  core.setAggregateModel([{ key: col.instanceID, type }]);
  if (!options.treeData) core.dispatch({ type: "rowGroupSet", colIds: ["team"] });
  return { core, column: core.getColumnModel().getLeaves().find(c => c.colId === colId)! };
}

const firstNode = (core: GridCore): IRowNode => core.getRowModel().getRowNodeAtViewIndex(0)!;
const TREE: Partial<GridOptions> = { treeData: { mode: "path", getPath: (r: any) => r.path } as any };

const exporterFor = (core: GridCore) =>
  new ExportRenderer({
    core,
    leafColumns: () => core.getColumnModel().getLeaves().filter(c => !c.isInternal()),
    columnWidths: () => new Map(),
    selectionRange: () => core.getSelectionRange(),
    selectedColumnIDs: () => core.getSelectedColumnIds(),
  });

async function workbook(core: GridCore) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from((await exporterFor(core).getDataAsExcel())!) as unknown as ArrayBuffer);
  return wb.worksheets[0];
}

describe("count aggregates", () => {
  it.each([
    [AggregateType.COUNT, "3"], [AggregateType.DISTINCT_COUNT, "2"],
    [AggregateType.SUM, "$50.00"], [AggregateType.MIN, "$10.00"], [AggregateType.MAX, "$20.00"],
    [AggregateType.MEDIAN, "$20.00"], [AggregateType.FIRST, "$10.00"],
  ])("%s on a group row reads %s", (type, text) => {
    const { core, column } = grid(type);
    expect(core.getGroupCellValue(column, firstNode(core)).formatted).toBe(text);
  });

  it("reads plain on a date column and past a custom valueFormatter", () => {
    const { core, column } = grid(AggregateType.COUNT, {}, "due");
    expect(core.getGroupCellValue(column, firstNode(core)).formatted).toBe("3");
    const price = grid(AggregateType.COUNT);
    price.column.valueFormatter = ({ value }) => `~${value}`;
    expect(price.core.getGroupCellValue(price.column, firstNode(price.core)).formatted).toBe("3");
  });

  it("reads plain on a tree parent", () => {
    const { core, column } = grid(AggregateType.COUNT, TREE);
    expect(core.getGroupCellValue(column, firstNode(core)).formatted).toBe("2");
    const sum = grid(AggregateType.SUM, TREE);
    expect(sum.core.getGroupCellValue(sum.column, firstNode(sum.core)).formatted).toBe("$40.00");
  });

  it("reads plain in the footer", () => {
    const { column } = grid(AggregateType.COUNT);
    const calculator = new AggregateCalculator();
    expect(calculator.formatAggregateDisplay(column, 3, AggregateType.COUNT)).toBe("3");
    expect(calculator.formatAggregateDisplay(column, 3, AggregateType.SUM)).toBe("$3.00");
  });

  it("is found by what it shows", () => {
    const matches = (type: AggregateKind, text: string) => {
      const { core } = grid(type, { ...TREE, quickFilter: { behavior: "find" } as any });
      core.dispatch({ type: "quickFilterSet", text });
      return core.getFindState().matchCount;
    };
    expect(matches(AggregateType.COUNT, "$2.00")).toBe(0);
    expect(matches(AggregateType.SUM, "$40.00")).toBe(1);
  });

  it("writes a tree parent's count to CSV as the grid shows it", () => {
    const parentLine = (type: AggregateKind) =>
      exporterFor(grid(type, TREE).core).getDataAsCsv()!.split("\n").find(line => line.includes("2026-01-01"))!;
    expect(parentLine(AggregateType.COUNT)).toMatch(/,"?2"?,/);
    expect(parentLine(AggregateType.COUNT)).not.toContain("$");
    expect(parentLine(AggregateType.SUM)).toContain("$40.00");
  });

  it("writes a date column's count to Excel as a number, not a date", async () => {
    const { core } = grid(AggregateType.COUNT, {}, "due");
    const values: unknown[] = [];
    (await workbook(core)).eachRow(row => row.eachCell(cell => { if (cell.formula) values.push(cell.result); }));
    expect(new Set(values)).toEqual(new Set([3]));
  });

  // The path server-side aggregates take too: values written as given, with no formula.
  it("writes a static footer count without the column's Excel format", async () => {
    const footer = async (type: AggregateKind) => {
      const { core } = grid(type, TREE);
      core.setAggregateScope("all");
      const ws = await workbook(core);
      const cell = ws.lastRow!.getCell(ws.columnCount - 1);
      return [cell.value, cell.numFmt ?? "General"];
    };
    expect(await footer(AggregateType.COUNT)).toEqual([2, "General"]);
    expect(await footer(AggregateType.SUM)).toEqual([40, '"$"#,##0.00;[Red]-"$"#,##0.00']);
  });

  it.each([["grouped", {}], ["tree", TREE]] as const)("exports without the column's Excel format (%s)", async (_, options) => {
    const formats = async (type: AggregateKind) => {
      const { core } = grid(type, options);
      const ws = await workbook(core);
      const found: string[] = [];
      ws.eachRow(row => row.eachCell(cell => {
        if (cell.formula) found.push(cell.numFmt ?? "General");
      }));
      expect(found.length).toBeGreaterThan(0);
      return new Set(found);
    };
    expect([...await formats(AggregateType.COUNT)]).toEqual(["General"]);
    expect([...await formats(AggregateType.SUM)]).toEqual(['"$"#,##0.00;[Red]-"$"#,##0.00']);
  });
});
