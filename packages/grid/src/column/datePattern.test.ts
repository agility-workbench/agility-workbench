/**
 * Times in a date column's `formatterOptions.format`: what they display, how the text reads back in
 * each stored shape, and that patterns without a time mean what they always did.
 */
import { describe, expect, it } from "vitest";
import { ColumnType, type ColDef } from "../interfaces/column";
import { REJECT } from "../interfaces/gridOptions";
import { Column } from "./column";
import { parseDatePattern } from "./datePattern";

const node = { data: {} } as any;
const dateColumn = (format: string) =>
  new Column({ key: "d", type: ColumnType.DATE, formatterOptions: { format } } as ColDef);
const show = (format: string, value: unknown) => dateColumn(format).formatValue(value, node);
const afternoon = new Date(2026, 11, 5, 14, 7, 9);

describe("displaying a time", () => {
  it("writes 24-hour and 12-hour times", () => {
    expect(show("DD/MM/YYYY HH:mm", afternoon)).toBe("05/12/2026 14:07");
    expect(show("YYYY-MM-DDTHH:mm:ss", afternoon)).toBe("2026-12-05T14:07:09");
    expect(show("MMM D, h:mm A", afternoon)).toBe("Dec 5, 2:07 PM");
    expect(show("hh:mma", new Date(2026, 0, 1, 0, 5))).toBe("12:05am");
    expect(show("H.mm", new Date(2026, 0, 1, 9, 5))).toBe("9.05");
  });

  it("reads epoch numbers and ISO text too", () => {
    expect(show("HH:mm", afternoon.getTime())).toBe("14:07");
    expect(show("HH:mm", "2026-12-05T14:07")).toBe("14:07");
  });

  it("keeps mm as the month, and h, s and a as text, outside a time", () => {
    expect(show("dd/mm/yyyy", afternoon)).toBe("05/12/2026");
    expect(show("mm:ss", afternoon)).toBe("12:ss");
    expect(show("D [has] MMM", afternoon)).toBe("5 [has] Dec");
    expect(parseDatePattern("dd/mm/yyyy").hasTime).toBe(false);
  });
});

describe("reading a time back", () => {
  it("round-trips Date, epoch and ISO text in the stored shape", () => {
    const col = dateColumn("DD/MM/YYYY h:mm A");
    const next = new Date(2026, 11, 6, 21, 30);
    expect(col.parseValue("06/12/2026 9:30 pm", node, afternoon)).toEqual(next);
    expect(col.parseValue("06/12/2026 9:30 PM", node, afternoon.getTime())).toBe(next.getTime());
    expect(col.parseValue("06/12/2026 9:30 PM", node, "2026-12-05T14:07")).toBe("2026-12-06T21:30");
    expect(col.parseValue("06/12/2026 9:30 PM", node, "2026-12-05T14:07:00Z")).toBe(next.toISOString());
    expect(col.parseValue("06/12/2026 9:30 PM", node, null)).toEqual(next);
  });

  it("reads noon and midnight", () => {
    const col = dateColumn("DD/MM/YYYY h:mm A");
    expect(col.parseValue("06/12/2026 12:00 AM", node, null)).toEqual(new Date(2026, 11, 6, 0));
    expect(col.parseValue("06/12/2026 12:00 PM", node, null)).toEqual(new Date(2026, 11, 6, 12));
  });

  it("keeps the cell's day when the pattern is only a time", () => {
    expect(dateColumn("HH:mm").parseValue("08:15", node, afternoon)).toEqual(new Date(2026, 11, 5, 8, 15));
  });

  it("refuses impossible times", () => {
    expect(dateColumn("HH:mm").parseValue("24:00", node, afternoon)).toBe(REJECT);
    expect(dateColumn("HH:mm").parseValue("10:60", node, afternoon)).toBe(REJECT);
    expect(dateColumn("h:mm A").parseValue("13:00 PM", node, afternoon)).toBe(REJECT);
  });

  it("leaves a date-only pattern writing date-only text", () => {
    expect(dateColumn("DD/MM/YYYY").parseValue("06/12/2026", node, "2026-12-05T14:07")).toBe("2026-12-06");
  });
});
