/**
 * The workbook follows the display options of CURRENCY and DATE columns (NUMBER columns are covered
 * by export.numberFormat.test.ts): the currency's own symbol, decimals and sign placement, and the
 * date column's own pattern. A `formatterOptions` function gives each row its own format.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import ExcelJS from "exceljs";
import { Column } from "../column/column";
import { currencyFormatter } from "../column/formatters";
import { ColDef, ColumnType } from "../interfaces/column";
import { AggregateType } from "../interfaces/aggregate";
import { buildXlsx, ExportConfig } from "./export";

afterEach(() => vi.restoreAllMocks());

async function sheetOf(config: ExportConfig) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await buildXlsx(config)) as unknown as ArrayBuffer);
  return wb.worksheets[0];
}

async function formatOf(def: Partial<ColDef>, value: unknown) {
  const col = new Column({ key: "v", label: "V", ...def } as ColDef);
  return (await sheetOf({ columns: [col], rows: [{ v: value }] })).getCell("A2").numFmt;
}

const currency = (formatterOptions: ColDef["formatterOptions"]) =>
  formatOf({ type: ColumnType.CURRENCY, formatterOptions }, 1234.5);
const date = (formatterOptions: ColDef["formatterOptions"]) =>
  formatOf({ type: ColumnType.DATE, formatterOptions }, new Date(2026, 11, 25));

describe("CURRENCY formatterOptions → Excel numFmt", () => {
  it("keeps the dollar default", async () => {
    expect(await currency(undefined)).toBe('"$"#,##0.00;[Red]-"$"#,##0.00');
  });

  it("writes the column's currency where its locale puts it", async () => {
    expect(await currency({ currency: "EUR" })).toBe('"€"#,##0.00;[Red]-"€"#,##0.00');
    expect(await currency({ currency: "EUR", locale: "de-DE" }))
      .toBe('#,##0.00"\u00a0€";[Red]-#,##0.00"\u00a0€"');
  });

  it("takes the decimals from the currency or the options", async () => {
    expect(await currency({ currency: "JPY" })).toBe('"¥"#,##0;[Red]-"¥"#,##0');
    expect(await currency({ fractionDigits: 0, useGrouping: false })).toBe('"$"0;[Red]-"$"0');
    expect(await currency({ minimumFractionDigits: 0 })).toBe('"$"#,##0.0;[Red]-"$"#,##0.0');
  });

  it("writes a compact currency in full, and one Intl rejects as General", async () => {
    expect(await currency({ currency: "GBP", notation: "compact" })).toBe('"£"#,##0.00;[Red]-"£"#,##0.00');
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await currency({ currency: "nope!" })) ?? "General").toBe("General");
  });

  it("formats a pivot total that inherited the currency formatter", async () => {
    expect(await formatOf({
      type: ColumnType.NUMBER, valueFormatter: currencyFormatter, formatterOptions: { currency: "EUR" },
    }, 1)).toBe('"€"#,##0.00;[Red]-"€"#,##0.00');
  });
});

describe("DATE formatterOptions → Excel numFmt", () => {
  it("follows the display pattern, whatever its case", async () => {
    expect(await date(undefined)).toBe("yyyy-mm-dd");
    expect(await date({ format: "DD/MM/YYYY" })).toBe("dd/mm/yyyy");
    expect(await date({ format: "MMM D, YYYY" })).toBe("mmm d, yyyy");
  });

  it("quotes literal text", async () => {
    expect(await date({ format: "YYYY年M月" })).toBe('yyyy"年"m"月"');
  });

  it("writes times, and the time of day in the cell value", async () => {
    expect(await date({ format: "DD/MM/YYYY HH:mm" })).toBe("dd/mm/yyyy hh:mm");
    expect(await date({ format: "h:mm:ss a" })).toBe("h:mm:ss AM/PM");
    const col = new Column({ key: "v", label: "V", type: ColumnType.DATE, formatterOptions: { format: "HH:mm" } } as ColDef);
    const value = (await sheetOf({ columns: [col], rows: [{ v: new Date(2026, 0, 2, 14, 30) }] })).getCell("A2").value as Date;
    expect(value.toISOString()).toBe("2026-01-02T14:30:00.000Z"); // a serial has no zone; exceljs reads it as UTC
  });

  it("names the language only for month names outside English", async () => {
    expect(await date({ format: "D MMMM YYYY", locale: "fr" })).toBe("[$-40C]d mmmm yyyy");
    expect(await date({ format: "MMMM", locale: "de-AT" })).toBe("[$-C07]mmmm");
    expect(await date({ format: "MMMM", locale: "cy" })).toBe("mmmm"); // no id: the reader's language
    expect(await date({ format: "D MMMM YYYY", locale: "en-GB" })).toBe("d mmmm yyyy");
    expect(await date({ format: "DD/MM/YYYY", locale: "fr-FR" })).toBe("dd/mm/yyyy");
  });
});

describe("a formatterOptions function", () => {
  const col = () => new Column({
    key: "v", label: "V", type: ColumnType.CURRENCY,
    formatterOptions: ({ row }) => ({ currency: row.data.currency }),
  } as ColDef);

  it("formats every row on its own", async () => {
    const ws = await sheetOf({
      columns: [col()], rows: [{ v: 1, currency: "EUR" }, { v: 2, currency: "JPY" }],
      pinnedTopRows: [{ v: 3, currency: "GBP" }],
    });
    expect(["A2", "A3", "A4"].map(a => ws.getCell(a).numFmt)).toEqual([
      '"£"#,##0.00;[Red]-"£"#,##0.00', '"€"#,##0.00;[Red]-"€"#,##0.00', '"¥"#,##0;[Red]-"¥"#,##0',
    ]);
  });

  it("gives a total no currency when the function needs a row", async () => {
    const c = col();
    const ws = await sheetOf({
      columns: [c], rows: [{ v: 1, currency: "EUR" }, { v: 2, currency: "JPY" }],
      aggregates: [{ key: c.instanceID, type: AggregateType.SUM }],
    });
    expect(ws.getCell("A4").numFmt ?? "General").toBe("General");
  });
});

describe("exporterOptions.excelFormat", () => {
  const excelFormat = "0.0000";

  it("wins over the display options and the deprecated format, per-row options included", async () => {
    expect(await formatOf({
      type: ColumnType.CURRENCY, formatterOptions: { currency: "EUR" }, format: "0.0", exporterOptions: { excelFormat },
    }, 1)).toBe(excelFormat);
    expect(await formatOf({
      type: ColumnType.NUMBER, formatterOptions: () => ({ fractionDigits: 2 }), exporterOptions: { excelFormat },
    }, 1)).toBe(excelFormat);
  });

  it("is used as written on any column type", async () => {
    expect(await formatOf({ type: ColumnType.STRING, exporterOptions: { excelFormat: "@" } }, "007")).toBe("@");
    expect(await formatOf({ type: ColumnType.NUMBER, exporterOptions: { excelFormat: '0 "days"' } }, 3)).toBe('0 "days"');
  });

  it("leaves the deprecated format working", async () => {
    expect(await formatOf({ type: ColumnType.CURRENCY, format: "#,##0" }, 1)).toBe("#,##0");
    expect(await formatOf({ type: ColumnType.DATE, format: "dd-mmm-yy" }, new Date(2026, 0, 2))).toBe("dd-mmm-yy");
  });
});
