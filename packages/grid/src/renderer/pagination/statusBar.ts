import type { GridCore } from "../../core/core";
import type { Column } from "../../column/column";
import { isCountAggregate } from "../../interfaces/aggregate";
import type { IRowNode } from "../../interfaces/iRowNode";
import {
  resolveStatusBarOptions,
  type GridOptions,
  type ResolvedStatusBarOptions,
  type StatusBarAggregate,
} from "../../interfaces/gridOptions";
import type { Unsubscribe } from "../../events/events";

/**
 * The footer status bar (`statusBar`): row count, selected-row count and the figures of the
 * selected range. Plain text spans in the footer's status zone, recomputed on the events that can
 * change them and painted on the next frame, so a range drag computes once per frame.
 */
export class StatusBarRenderer {
  private options: ResolvedStatusBarOptions;
  private unsubscribers: Unsubscribe[] = [];
  private frame: number | null = null;
  private numberFormat: Intl.NumberFormat | null = null;

  constructor(
    private readonly core: GridCore,
    private readonly zone: HTMLElement,
    option: GridOptions["statusBar"],
  ) {
    this.options = resolveStatusBarOptions(option);
    zone.setAttribute("role", "group");
    zone.setAttribute("aria-label", core.getLocaleText("statusBar"));
    const schedule = () => this.schedule();
    for (const event of ["modelUpdated", "rowsChanged", "selectionChanged", "cellsChanged", "columnsChanged"] as const) {
      this.unsubscribers.push(core.on(event, schedule));
    }
    this.paint();
  }

  isEnabled(): boolean {
    return this.options.enabled && this.options.panels.length > 0;
  }

  setOptions(option: GridOptions["statusBar"]): void {
    this.options = resolveStatusBarOptions(option);
    this.paint();
  }

  destroy(): void {
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private schedule(): void {
    if (!this.isEnabled() || this.frame != null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.paint();
    });
  }

  /** Repaint now (also what the scheduled frame runs). */
  paint(): void {
    this.zone.hidden = !this.isEnabled();
    if (!this.isEnabled()) {
      this.zone.replaceChildren();
      return;
    }
    const texts: Array<{ panel: string; text: string }> = [];
    for (const panel of this.options.panels) {
      if (panel === "rowCount") texts.push({ panel, text: this.rowCountText() });
      else if (panel === "selectedCount") {
        const text = this.selectedText();
        if (text) texts.push({ panel, text });
      } else {
        for (const text of this.rangeTexts()) texts.push({ panel, text });
      }
    }
    this.zone.replaceChildren(...texts.map(({ panel, text }) => {
      const el = document.createElement("span");
      el.className = `pte-status-item pte-status-${panel}`;
      el.textContent = text;
      return el;
    }));
  }

  private format(n: number): string {
    if (!this.numberFormat) {
      const lang = this.core.getOptions().defaultFormatterOptions?.locale
        || this.zone.closest("[lang]")?.getAttribute("lang") || undefined;
      try {
        this.numberFormat = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
      } catch {
        this.numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
      }
    }
    return this.numberFormat.format(n);
  }

  private rowCountText(): string {
    const model = this.core.getRowModel();
    if (model.getType() !== "clientSide") {
      return this.core.getLocaleText("statusRows", { count: this.format(model.getViewTotalCount()) });
    }
    const total = model.getRowCount();
    let shown = 0;
    model.forEachNodeAfterFilter(() => { shown++; });
    return shown < total
      ? this.core.getLocaleText("statusRowsFiltered", { shown: this.format(shown), total: this.format(total) })
      : this.core.getLocaleText("statusRows", { count: this.format(total) });
  }

  private selectedText(): string | null {
    const state = this.core.getRowSelectionState();
    const count = this.core.getSelectedRowIds().size;
    if (state.selectAll) {
      // A server-side select-all: every row but the exclusions, whether loaded or not.
      const total = this.core.getRowModel().getViewTotalCount();
      const selected = Math.max(0, total - (state.toggledRowIds?.length ?? 0));
      return this.core.getLocaleText("statusSelected", { count: this.format(selected) });
    }
    return count > 0 ? this.core.getLocaleText("statusSelected", { count: this.format(count) }) : null;
  }

  private rangeTexts(): string[] {
    const range = this.core.getSelectionRange();
    if (!range || range.rowEnd < range.rowStart) return [];
    const leaves = this.core.getColumnModel().getLeaves();
    const cols: Column[] = [];
    for (let c = range.colStart; c <= range.colEnd; c++) {
      const col = leaves[c];
      if (col && !col.isLeadingUtilityColumn() && !col.isAutoGroupColumn()) cols.push(col);
    }
    const model = this.core.getRowModel();
    const nodes: IRowNode[] = [];
    for (let r = range.rowStart; r <= range.rowEnd; r++) {
      const node = model.getRowNodeAtViewIndex(r);
      if (node) nodes.push(node);
    }
    if (cols.length * nodes.length < 2) return [];

    let count = 0;
    let numeric = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    const numericCols = new Set<Column>();
    let counts = false;
    for (const node of nodes) {
      for (const col of cols) {
        // Group and pivot rows hold aggregates, not leaf values.
        const value = node.isGroup ? node.aggregateValues?.[col.instanceID] : col.getValue(node);
        if (value == null || value === "") continue;
        count++;
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        numeric++;
        sum += value;
        if (value < min) min = value;
        if (value > max) max = value;
        numericCols.add(col);
        if (node.isGroup && isCountAggregate(this.core.getAggregateType(col))) counts = true;
      }
    }
    // One numeric column: its own formatter (currency, percent) says how the figures read. Counts
    // on group rows are not the column's values, so they stay plain numbers.
    const only = numericCols.size === 1 && !counts ? [...numericCols][0] : null;
    const formatValue = (value: number) => {
      if (only) {
        try {
          const text = only.formatValue(value, { data: {} } as IRowNode);
          if (text) return text;
        } catch {
          // A formatter that needs a real row: fall back to the plain number.
        }
      }
      return this.format(value);
    };
    const figures: Record<StatusBarAggregate, () => string | null> = {
      count: () => this.core.getLocaleText("statusCount", { value: this.format(count) }),
      sum: () => numeric > 0 ? this.core.getLocaleText("statusSum", { value: formatValue(sum) }) : null,
      avg: () => numeric > 0 ? this.core.getLocaleText("statusAvg", { value: formatValue(sum / numeric) }) : null,
      min: () => numeric > 0 ? this.core.getLocaleText("statusMin", { value: formatValue(min) }) : null,
      max: () => numeric > 0 ? this.core.getLocaleText("statusMax", { value: formatValue(max) }) : null,
    };
    return this.options.rangeAggregates.map(kind => figures[kind]()).filter((text): text is string => text != null);
  }
}
