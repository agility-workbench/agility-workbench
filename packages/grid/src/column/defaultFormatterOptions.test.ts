/**
 * `GridOptions.defaultFormatterOptions`: every column's locale, currency and date pattern, filled in
 * option by option behind the column's own, for display, parsing and Excel export alike.
 */
import { describe, expect, it } from "vitest";
import { GridCore } from "../core/core";
import { ColumnType, type ColDef } from "../interfaces/column";
import { resolveNumberFormat } from "../export/numberFormat";
import type { Column } from "./column";

const node = { data: {} } as any;
const date = new Date(2026, 11, 5);

function columns(defs: Partial<ColDef>[]): Record<string, Column> {
  const core = new GridCore({ measure: (t: string) => t.length * 7 }, {
    rowIdKey: "id",
    defaultFormatterOptions: { locale: "de-DE", currency: "EUR", format: "D. MMMM YYYY" },
  });
  core.setColumnDefsFromProps(defs as ColDef[]);
  return Object.fromEntries(core.getColumnModel().getLeaves().map(c => [c.colId, c]));
}

describe("defaultFormatterOptions", () => {
  it("formats columns that set nothing", () => {
    const { price, due } = columns([
      { key: "price", type: ColumnType.CURRENCY }, { key: "due", type: ColumnType.DATE },
    ]);
    expect(price.formatValue(1234.5, node)).toBe("1.234,50\u00a0€");
    expect(due.formatValue(date, node)).toBe("5. Dezember 2026");
  });

  it("fills in only what a column leaves out, function form included", () => {
    const { yen, us } = columns([
      { key: "yen", type: ColumnType.CURRENCY, formatterOptions: { currency: "JPY" } },
      { key: "us", type: ColumnType.CURRENCY, formatterOptions: () => ({ locale: "en-US" }) },
    ]);
    expect(yen.formatValue(1234, node)).toBe("1.234\u00a0¥");
    expect(us.formatValue(1234.5, node)).toBe("€1,234.50");
  });

  it("leaves a number column plain until it sets a number option", () => {
    const { n, d } = columns([
      { key: "n", type: ColumnType.NUMBER },
      { key: "d", type: ColumnType.NUMBER, formatterOptions: { fractionDigits: 1 } },
    ]);
    expect(n.formatValue(1234.5, node)).toBe("1234.5");
    expect(d.formatValue(1234.5, node)).toBe("1.234,5");
  });

  it("parses what it displays", () => {
    const { price, due } = columns([
      { key: "price", type: ColumnType.CURRENCY }, { key: "due", type: ColumnType.DATE },
    ]);
    expect(price.parseValue("1.234,50 €", node, 0)).toBe(1234.5);
    expect(due.parseValue("6. Dezember 2026", node, date)).toEqual(new Date(2026, 11, 6));
  });

  it("reaches the Excel format, and columns in groups", () => {
    const { price, due } = columns([{
      label: "Group", children: [
        { key: "price", label: "Price", type: ColumnType.CURRENCY }, { key: "due", label: "Due", type: ColumnType.DATE },
      ],
    }]);
    expect(resolveNumberFormat(price)).toBe('#,##0.00"\u00a0€";[Red]-#,##0.00"\u00a0€"');
    expect(resolveNumberFormat(due)).toBe("[$-407]d. mmmm yyyy");
  });

  it("works alongside defaultColDef, and stays out of the definitions the API returns", () => {
    const core = new GridCore({ measure: (t: string) => t.length * 7 }, {
      rowIdKey: "id", defaultFormatterOptions: { currency: "EUR" },
      defaultColDef: { formatterOptions: { fractionDigits: 0 } },
    });
    const defs: ColDef[] = [{ colId: "price", key: "price", label: "Price", type: ColumnType.CURRENCY }];
    core.setColumnDefsFromProps(defs);
    const [price] = core.getColumnModel().getLeaves();
    expect(price.formatValue(1234, node)).toBe("€1,234");
    expect(JSON.stringify(price.explicitColDef)).not.toContain("formatterDefaults");
  });
});
