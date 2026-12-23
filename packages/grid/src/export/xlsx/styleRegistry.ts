/**
 * Index-based style registry for the .xlsx writer.
 *
 * OOXML styling is a set of dedup'd collections (numFmts, fonts, fills, borders) plus `cellXfs`
 * entries that reference them by index. Each cell carries an `s="N"` attribute pointing at a
 * cellXfs entry. This registry interns each unique style combination and hands back the cellXfs
 * index, then serializes the whole thing to `xl/styles.xml`.
 *
 * Fonts, fills and borders are interned the same way as number formats, so a workbook carries
 * one entry per distinct combination however many cells use it.
 */
import { escapeXml } from "./xml";

export interface Alignment {
  horizontal?: "left" | "center" | "right";
  vertical?: "top" | "middle" | "bottom";
  wrapText?: boolean;
  indent?: number;
}

export type BorderLineStyle = "thin" | "medium" | "thick" | "dashed" | "dotted" | "double" | "hair";

export interface BorderEdge {
  style?: BorderLineStyle;
  /** ARGB hex (`FF1F4E78`), already normalized by the caller. */
  color?: string;
}

export interface Borders {
  top?: BorderEdge;
  right?: BorderEdge;
  bottom?: BorderEdge;
  left?: BorderEdge;
}

export interface CellStyle {
  /** Excel number format code (e.g. "yyyy-mm-dd"). Undefined = General. */
  numFmt?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  /** ARGB hex font colour (`FFRRGGBB`). */
  fontColor?: string;
  fontSize?: number;
  /** ARGB hex solid fill colour (`FFRRGGBB`). */
  fillColor?: string;
  borders?: Borders;
  alignment?: Alignment;
}

// Built-in numFmt ids run 0..163; custom formats must start at 164.
const CUSTOM_NUMFMT_BASE = 164;
const DEFAULT_FONT_SIZE = 11;

interface FontSpec {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  color?: string;
  size: number;
}

interface XfSpec {
  numFmtId: number;
  fontId: number;
  fillId: number;
  borderId: number;
  alignment?: Alignment;
}

/** Interns values by a string key, handing back a stable index. */
class Interned<T> {
  private keys = new Map<string, number>();
  readonly items: T[] = [];
  constructor(private keyOf: (item: T) => string, seed: T[]) {
    for (const item of seed) this.intern(item);
  }
  intern(item: T): number {
    const key = this.keyOf(item);
    const existing = this.keys.get(key);
    if (existing != null) return existing;
    const id = this.items.length;
    this.items.push(item);
    this.keys.set(key, id);
    return id;
  }
}

const BORDER_SIDES = ["left", "right", "top", "bottom"] as const;

const fontKey = (f: FontSpec): string =>
  `${f.bold ? 1 : 0}${f.italic ? 1 : 0}${f.underline ? 1 : 0}${f.strikethrough ? 1 : 0}|${f.color ?? ""}|${f.size}`;
const edgeKey = (e: BorderEdge | undefined): string => (e?.style ? `${e.style}:${e.color ?? ""}` : "");
const bordersKey = (b: Borders): string => BORDER_SIDES.map(side => edgeKey(b[side])).join("|");
const alignmentKey = (a: Alignment | undefined): string =>
  a ? `${a.horizontal ?? ""}:${a.vertical ?? ""}:${a.wrapText ? 1 : 0}:${a.indent ?? 0}` : "";

export class StyleRegistry {
  private numFmts = new Map<string, number>(); // format code -> numFmtId
  private nextNumFmtId = CUSTOM_NUMFMT_BASE;

  private fonts = new Interned<FontSpec>(fontKey, [{ size: DEFAULT_FONT_SIZE }]);
  // Excel convention: fill 0 = none, fill 1 = gray125. Both must be present; solid fills follow.
  private fills = new Interned<string | null>(c => c ?? "", [null, "gray125"]);
  private borders = new Interned<Borders>(bordersKey, [{}]);
  // cellXfs[0] must be the default style (Excel relies on this).
  private xfs = new Interned<XfSpec>(
    xf => `${xf.numFmtId}|${xf.fontId}|${xf.fillId}|${xf.borderId}|${alignmentKey(xf.alignment)}`,
    [{ numFmtId: 0, fontId: 0, fillId: 0, borderId: 0 }],
  );

  private numFmtId(code: string | undefined): number {
    if (!code) return 0; // General
    const existing = this.numFmts.get(code);
    if (existing != null) return existing;
    const id = this.nextNumFmtId++;
    this.numFmts.set(code, id);
    return id;
  }

  /** Intern a style and return its cellXfs index. */
  getStyleId(style: CellStyle): number {
    const a = style.alignment;
    const hasAlignment = !!a && (!!a.horizontal || !!a.vertical || !!a.wrapText || !!a.indent);
    return this.xfs.intern({
      numFmtId: this.numFmtId(style.numFmt),
      fontId: this.fonts.intern({
        bold: !!style.bold,
        italic: !!style.italic,
        underline: !!style.underline,
        strikethrough: !!style.strikethrough,
        color: style.fontColor,
        size: style.fontSize && style.fontSize > 0 ? style.fontSize : DEFAULT_FONT_SIZE,
      }),
      fillId: style.fillColor ? this.fills.intern(style.fillColor) : 0,
      borderId: style.borders ? this.borders.intern(style.borders) : 0,
      alignment: hasAlignment ? a : undefined,
    });
  }

  /** Serialize the full `xl/styles.xml` part. */
  toXml(): string {
    const numFmtEntries = Array.from(this.numFmts.entries());
    const numFmtsXml = numFmtEntries.length
      ? `<numFmts count="${numFmtEntries.length}">` +
        numFmtEntries
          .map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`)
          .join("") +
        `</numFmts>`
      : "";

    // CT_Font child order: b, i, strike, …, color, sz, u, …, name.
    const fontsXml =
      `<fonts count="${this.fonts.items.length}">` +
      this.fonts.items
        .map(f =>
          `<font>` +
          (f.bold ? `<b/>` : "") +
          (f.italic ? `<i/>` : "") +
          (f.strikethrough ? `<strike/>` : "") +
          (f.color ? `<color rgb="${f.color}"/>` : "") +
          `<sz val="${f.size}"/>` +
          (f.underline ? `<u/>` : "") +
          `<name val="Calibri"/></font>`)
        .join("") +
      `</fonts>`;

    const fillsXml =
      `<fills count="${this.fills.items.length}">` +
      this.fills.items
        .map(fill => {
          if (fill == null) return `<fill><patternFill patternType="none"/></fill>`;
          if (fill === "gray125") return `<fill><patternFill patternType="gray125"/></fill>`;
          return `<fill><patternFill patternType="solid"><fgColor rgb="${fill}"/><bgColor indexed="64"/></patternFill></fill>`;
        })
        .join("") +
      `</fills>`;

    // CT_Border child order: left, right, top, bottom, diagonal.
    const edgeXml = (side: string, e: BorderEdge | undefined): string =>
      e?.style
        ? `<${side} style="${e.style}">${e.color ? `<color rgb="${e.color}"/>` : `<color auto="1"/>`}</${side}>`
        : `<${side}/>`;
    const bordersXml =
      `<borders count="${this.borders.items.length}">` +
      this.borders.items
        .map(b => `<border>${BORDER_SIDES.map(side => edgeXml(side, b[side])).join("")}<diagonal/></border>`)
        .join("") +
      `</borders>`;

    const cellStyleXfsXml = `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`;

    const cellXfsXml =
      `<cellXfs count="${this.xfs.items.length}">` +
      this.xfs.items
        .map(xf => {
          const applied =
            (xf.numFmtId !== 0 ? ` applyNumberFormat="1"` : "") +
            (xf.fontId !== 0 ? ` applyFont="1"` : "") +
            (xf.fillId !== 0 ? ` applyFill="1"` : "") +
            (xf.borderId !== 0 ? ` applyBorder="1"` : "");
          const open = `<xf numFmtId="${xf.numFmtId}" fontId="${xf.fontId}" fillId="${xf.fillId}" borderId="${xf.borderId}"${applied}`;
          const a = xf.alignment;
          if (!a) return `${open}/>`;
          const parts: string[] = [];
          if (a.horizontal) parts.push(`horizontal="${a.horizontal}"`);
          // Public/grid terminology uses "middle"; OOXML calls the same alignment "center".
          if (a.vertical) parts.push(`vertical="${a.vertical === "middle" ? "center" : a.vertical}"`);
          if (a.wrapText) parts.push(`wrapText="1"`);
          if (a.indent && a.indent > 0) parts.push(`indent="${Math.floor(a.indent)}"`);
          return `${open} applyAlignment="1"><alignment ${parts.join(" ")}/></xf>`;
        })
        .join("") +
      `</cellXfs>`;

    const cellStylesXml = `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>`;

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      numFmtsXml +
      fontsXml +
      fillsXml +
      bordersXml +
      cellStyleXfsXml +
      cellXfsXml +
      cellStylesXml +
      `</styleSheet>`
    );
  }
}
