import { Column } from "../../column/column";
import { GridCore } from "../../core/core";
import { IRowNode } from "../../interfaces/iRowNode";
import { headerAriaRowCount, stampRowHierarchyAria } from "../aria";
import { RendererRecord } from "../renderer";
import { RowPoolDef } from "../types";
import { applyDynamicClasses, applyDynamicStyles } from "./dynamicStyle";
import { resolveColSpan } from "./colSpan";
import { ColumnWindow, computeColumnWindow, sameColumns } from "./columnWindow";
import { scrollStart } from "../layout/direction";
import { measureAutoHeightRow } from "./autoHeight";
import type { RowPresentation } from "../../interfaces/gridOptions";
import {
  mergeClassValues,
  mergeStyleValues,
  resolveRowPresentation,
} from "./rowPresentation";

interface BodyWindowRendererParams {
  core: GridCore;
  rowPool: () => RowPoolDef[];
  body: HTMLDivElement;
  centerSpacer: HTMLDivElement;
  leadingViewport: HTMLDivElement;
  leftViewport: HTMLDivElement;
  centerViewport: HTMLDivElement;
  rightViewport: HTMLDivElement;
  serverSidePendingRangeKeys: Set<string>;
  setStartIndex: (startIndex: number) => void;
  renderCell: (cell: HTMLDivElement, row: IRowNode, col: Column, cellRendererMap: Map<string, RendererRecord>, viewIndex: number, rowNumber: number, rowPresentation?: RowPresentation) => void;
  renderFullWidthCell: (slot: RowPoolDef, row: IRowNode, viewIndex: number, rowNumber: number, rowPresentation?: RowPresentation) => void;
  clearFullWidthCell: (slot: RowPoolDef) => void;
  /** Destroy the slot's per-column renderer instances and empty its (now hidden) per-column cells. */
  releaseCellRenderers: (slot: RowPoolDef) => void;
  /** Per-slot cell state that is painted, not rendered: selection classes and find highlights. */
  applyCellStateToSlot: (slot: RowPoolDef, viewIndex: number | null) => void;
  /** The grid's resolved inline direction (`GridRenderer.rtl`), for reading the centre scroll offset. */
  rtl: () => boolean;
  /** Centre leaf indexes that must stay rendered wherever the viewport is: an open editor's column. */
  keepCenterColumns: () => number[];
  /** Structural column-window change of one slot (BodyRowPoolRenderer.reconcileCenter). */
  reconcileCenter: (slot: RowPoolDef, cols: number[]) => Array<{ cell: HTMLDivElement; index: number }>;
  /** Re-seat the fill handle after cells were rendered outside the selection paint. */
  restoreFillHandle: () => void;
  /** Measured row heights (`autoHeight`) changed the body's content height: re-size the spacers
   * and whatever mirrors body rows (the sticky overlay). */
  onContentHeightChanged: () => void;
}

export class BodyWindowRenderer {
  /** Start index of the currently painted window; null until the first patch. */
  private lastStartIndex: number | null = null;
  /** The core's row-request failure count when the pending-range keys were last reconciled. */
  private seenRequestFailures = 0;

  constructor(private params: BodyWindowRendererParams) { }

  /**
   * The centre columns the viewport needs (column virtualization). Every column while the centre
   * section is unmeasured (clientWidth 0), when `columnVirtualization` is false, or when a centre
   * column defines colSpan.
   */
  computeColumnWindow(): ColumnWindow {
    const core = this.params.core;
    const leaves = core.getColumnModel().getCenterLeaves();
    const spacer = this.params.centerSpacer;
    const widths = new Array<number>(leaves.length);
    let hasColSpan = false;
    for (let i = 0; i < leaves.length; i++) {
      widths[i] = leaves[i].computedWidth;
      if (leaves[i].colSpan != null) hasColSpan = true;
    }
    return computeColumnWindow({
      widths,
      scrollStart: scrollStart(spacer, this.params.rtl()),
      clientWidth: spacer.clientWidth,
      overscan: core.options.overscanColumnCount ?? 2,
      enabled: core.options.columnVirtualization !== false,
      hasColSpan,
      keep: this.params.keepCenterColumns(),
    });
  }

  /**
   * Bring every pooled slot's rendered centre columns in line with the viewport. Cells that stay
   * are untouched; with `render`, the cells that entered are rendered for the rows the slots show
   * and the slot's painted cell state (selection, focus, find) is re-applied. Without it the caller
   * is about to patch every row anyway. Returns whether any slot changed.
   *
   * Runs on every window update (scroll, either axis), after every width pass and resize, and
   * synchronously from ensureColumnVisible so keyboard navigation lands on a rendered cell.
   */
  syncColumns(render = true): boolean {
    const rowPool = this.params.rowPool();
    if (rowPool.length === 0) return false;
    const target = this.computeColumnWindow();
    let changed = false;
    for (let i = 0; i < rowPool.length; i++) {
      const slot = rowPool[i];
      if (sameColumns(slot.centerCols, target.cols)) continue;
      changed = true;
      const entered = this.params.reconcileCenter(slot, target.cols);
      if (render) this.paintEnteredCells(slot, i, entered);
    }
    if (changed && render) this.params.restoreFillHandle();
    return changed;
  }

  private paintEnteredCells(slot: RowPoolDef, poolIndex: number, entered: Array<{ cell: HTMLDivElement; index: number }>) {
    if (this.lastStartIndex == null) return;
    if (slot.rowEl.style.display === "none") return;
    const core = this.params.core;
    const viewIndex = this.lastStartIndex + poolIndex;
    const row = core.getRowModel().getRowNodeAtViewIndex(viewIndex);
    if (!row || core.isBodyRowPinned(row.id)) return;
    // A full-width slot's per-column cells stay hidden under its host and hold no renderers.
    if (!slot.rowEl.classList.contains("pte-full-width-row") && entered.length > 0) {
      const leaves = core.getColumnModel().getCenterLeaves();
      const rowNumber = core.getRowNumberForViewIndex(viewIndex);
      const rowPresentation = resolveRowPresentation(core, row, viewIndex);
      for (const { cell, index } of entered) {
        const col = leaves[index];
        if (!col) continue;
        this.params.renderCell(cell, row, col, slot.cellRendererInstances, viewIndex, rowNumber, rowPresentation);
      }
    }
    this.params.applyCellStateToSlot(slot, viewIndex);
  }

  update(forcePatch: boolean, scrollSrc?: HTMLDivElement) {
    const rowModel = this.params.core.getRowModel();
    const total = rowModel.getViewCount();
    const scrollTop = scrollSrc?.scrollTop ?? this.params.body.scrollTop;

    const rowPool = this.params.rowPool();
    const startIndex = Math.max(
      0,
      this.params.core.rowHeights.indexAt(scrollTop) - this.params.core.options.overscanRowCount
    );
    const endIndex = Math.min(total, startIndex + rowPool.length);

    // The drawn window, so a capped server-side cache protects what is on screen even while no
    // row in it is missing (it otherwise learns the viewport only from missing-row requests).
    this.params.core.noteRenderedRowRange(startIndex, endIndex);
    this.requestMissingServerSideRows(startIndex, endIndex, total);

    // Scrolling within a row only moves the sections; the pooled rows still hold the right nodes, so
    // there is nothing to repaint until the window advances by a whole row. Every caller that
    // changes what a slot should show (data, columns, pool rebuild) passes forcePatch. The column
    // window is reconciled either way: a horizontal scroll changes it without moving the rows, and
    // then only the cells that entered are rendered. When the rows are about to be patched the
    // reconcile is structural only and patchRows renders every cell.
    const patch = forcePatch || startIndex !== this.lastStartIndex;
    this.syncColumns(!patch);
    if (!patch) {
      return;
    }

    this.lastStartIndex = startIndex;
    this.params.setStartIndex(startIndex);
    this.translateViewports(startIndex);
    this.patchRows(startIndex, total, rowPool);
    this.measureAutoHeights();
  }

  /**
   * `autoHeight`: measure the drawn rows and lay the body out from what they need. Every row is read
   * before anything is written (one forced layout per pass). Rows that grew above the viewport would
   * push what the user is looking at down, so the scroll offset moves with them: the row at the top
   * of the viewport stays where it was. A changed layout can move the window to another start row,
   * whose newly drawn rows are measured in the next pass; a few passes settle any scroll position.
   *
   * Runs after every window patch, and from the renderer after cell repaints, width changes, theme
   * and font changes. A no-op without an `autoHeight` column.
   */
  measureAutoHeights(): void {
    const core = this.params.core;
    const heights = core.rowHeights;
    if (!heights.measuresContent()) return;
    const model = core.getRowModel();
    for (let pass = 0; pass < 4 && this.lastStartIndex != null; pass++) {
      const start = this.lastStartIndex;
      const rowPool = this.params.rowPool();
      const readings: Array<{ node: IRowNode; viewIndex: number; required: number; slot: RowPoolDef }> = [];
      for (let i = 0; i < rowPool.length; i++) {
        const slot = rowPool[i];
        if (slot.rowEl.style.display === "none" || slot.rowEl.classList.contains("pte-full-width-row")) continue;
        const viewIndex = start + i;
        const node = model.getRowNodeAtViewIndex(viewIndex);
        if (!node || core.isBodyRowPinned(node.id)) continue;
        const required = measureAutoHeightRow([slot.leadingRowEl, slot.leftRowEl, slot.rowEl, slot.rightRowEl]);
        if (required != null) readings.push({ node, viewIndex, required, slot });
      }
      const body = this.params.body;
      const scrollTop = body.scrollTop;
      const anchor = heights.indexAt(scrollTop);
      const anchorTop = heights.topOf(anchor);
      let changed = false;
      for (const reading of readings) {
        if (heights.setMeasured(reading.node, reading.required, reading.viewIndex)) changed = true;
      }
      if (!changed) return;
      for (const reading of readings) this.setSlotHeight(reading.slot, heights.heightOfNode(reading.node));
      this.params.onContentHeightChanged();
      const shift = heights.topOf(anchor) - anchorTop;
      if (shift !== 0 && scrollTop > 0) body.scrollTop = scrollTop + shift;
      const next = Math.max(0, heights.indexAt(body.scrollTop) - core.options.overscanRowCount);
      if (next === start) {
        this.translateViewports(start);
        return;
      }
      this.lastStartIndex = next;
      this.params.setStartIndex(next);
      this.translateViewports(next);
      this.patchRows(next, model.getViewCount(), rowPool);
    }
  }


  private requestMissingServerSideRows(startIndex: number, endIndex: number, total: number) {
    const rowModel = this.params.core.getRowModel();
    if (rowModel.getType() !== "serverSide" || endIndex <= startIndex) return;

    // A failed request emits no rowsChanged, so its key would stay pending forever. Any failure
    // releases every key: a block that is in fact still in flight is deduped by the row model.
    const failures = this.params.core.getRowRequestFailureCount();
    if (failures !== this.seenRequestFailures) {
      this.seenRequestFailures = failures;
      this.params.serverSidePendingRangeKeys.clear();
    }

    let firstMissingRow = -1;
    for (let i = startIndex; i < endIndex; i++) {
      if (!rowModel.getRowNodeAtViewIndex(i)) {
        firstMissingRow = i;
        break;
      }
    }

    if (firstMissingRow < 0) return;

    const blockSize = Math.max(1, this.params.core.options.serverSideBlockSize);
    const blockStart = Math.floor(firstMissingRow / blockSize) * blockSize;
    const blockEnd = Math.min(total, blockStart + blockSize);
    const key = `${blockStart}:${blockEnd}`;
    if (this.params.serverSidePendingRangeKeys.has(key)) return;
    this.params.serverSidePendingRangeKeys.add(key);
    this.params.core.refreshRows("viewport", { start: blockStart, end: blockEnd });
  }

  private translateViewports(startIndex: number) {
    // Application-pinned model rows are removed from the body's flow (sticky group ancestors are
    // not — they stay in the flow and are mirrored by the overlay). Account for every removed row
    // before the virtual window so the compacted offset holds as the pool advances.
    const offsetY = this.params.core.rowHeights.topOf(startIndex);
    this.params.leadingViewport.style.transform = `translateY(${offsetY}px)`;
    this.params.leftViewport.style.transform = `translateY(${offsetY}px)`;
    this.params.centerViewport.style.transform = `translateY(${offsetY}px)`;
    this.params.rightViewport.style.transform = `translateY(${offsetY}px)`;
  }

  private patchRows(startIndex: number, total: number, rowPool: RowPoolDef[]) {
    const rowModel = this.params.core.getRowModel();
    let painted = 0;
    for (let i = 0; i < rowPool.length; i++) {
      const viewIndex = startIndex + i;
      const slot = rowPool[i];

      if (viewIndex >= total) {
        this.applyFullWidthLayout(slot, null);
        this.hideSlot(slot);
        this.clearSlotIdentity(slot);
        this.clearRowStyling(slot);
        this.params.applyCellStateToSlot(slot, null);
        continue;
      }

      this.showSlot(slot);
      const row = rowModel.getRowNodeAtViewIndex(viewIndex);
      if (!row) {
        this.applyFullWidthLayout(slot, null);
        this.clearSlotIdentity(slot);
        this.clearRowStyling(slot);
        this.params.applyCellStateToSlot(slot, null);
        // A server-side row whose block is still loading keeps its place as a placeholder row
        // (blank cells under a pulsing bar) instead of leaving a gap; it repaints when the block
        // arrives. Anywhere else a missing row is simply not drawn.
        if (rowModel.getType() === "serverSide") this.paintLoadingSlot(slot, viewIndex);
        else this.hideSlot(slot);
        continue;
      }
      this.setLoadingSlot(slot, false);
      if (this.params.core.isBodyRowPinned(row.id)) {
        // The node has transitioned to the top/bottom row section. Keep its model index stable for
        // sorting/group ancestry, but remove every body fragment immediately so it cannot be
        // painted, hit-tested, or focused twice during the transition. translateViewports retains
        // the same compacted offset after this source slot leaves the virtual pool.
        this.applyFullWidthLayout(slot, null);
        this.hideSlot(slot);
        this.clearSlotIdentity(slot);
        this.clearRowStyling(slot);
        this.params.applyCellStateToSlot(slot, null);
        continue;
      }

      slot.rowEl.setAttribute("row-id", row.id);
      slot.rowEl.setAttribute("data-view-idx", String(viewIndex));
      this.setSlotHeight(slot, this.params.core.rowHeights.heightOfNode(row));

      if (slot.leadingRowEl) {
        slot.leadingRowEl.setAttribute("data-view-idx", String(viewIndex));
      }
      if (slot.leftRowEl) {
        slot.leftRowEl.setAttribute("data-view-idx", String(viewIndex));
      }
      if (slot.rightRowEl) {
        slot.rightRowEl.setAttribute("data-view-idx", String(viewIndex));
      }

      const isAltRow = this.params.core.options.zebraRows && viewIndex % 2 === 1;
      for (const el of [slot.rowEl, slot.leadingRowEl, slot.leftRowEl, slot.rightRowEl]) {
        el?.classList.toggle("pte-row-alt", isAltRow);
      }

      const rowNumber = this.params.core.getRowNumberForViewIndex(viewIndex);
      // Dataset-scoped ARIA row index: the header row is 1 (and the floating filter row 2 while
      // shown), body rows follow their absolute display number. Only the center fragment carries it
      // — one write per row.
      slot.rowEl.setAttribute("aria-rowindex", String(rowNumber + headerAriaRowCount(this.params.core.options)));
      const rowPresentation = this.applyRowStyling(slot, row, viewIndex);
      this.markGroupRow(slot, row);

      const fullWidth = this.params.core.isFullWidthNode(row);
      if (fullWidth) {
        // Full-width rows own their layout: no per-column cells, one host cell spanning the body.
        this.applyFullWidthLayout(slot, row, viewIndex);
        this.params.renderFullWidthCell(slot, row, viewIndex, rowNumber, rowPresentation);
      } else {
        this.applyFullWidthLayout(slot, null);
        this.patchCells(slot, row, viewIndex, rowNumber, rowPresentation);
      }
      this.params.applyCellStateToSlot(slot, viewIndex);
      painted++;
    }
    // Latched in the core: only the first paint that shows a row emits `firstDataRendered`.
    if (painted > 0) this.params.core.noteBodyRowsPainted(painted);
  }

  /** Size every fragment of a slot to its row's height (`getRowHeight`). Written only on change:
   * with uniform rows every slot already has the height it was built with. */
  private setSlotHeight(slot: RowPoolDef, height: number) {
    const px = `${height}px`;
    for (const el of [slot.rowEl, slot.leadingRowEl, slot.leftRowEl, slot.rightRowEl]) {
      if (el && el.style.height !== px) el.style.height = px;
    }
  }

  /** Marks the pinned/leading fragments of a slot in full-width layout (a blank, themeable band). */
  static readonly FULL_WIDTH_FRAGMENT_CLASS = "pte-full-width-fragment";

  /**
   * Re-applies the width of every slot currently in full-width layout: a groupRows heading takes the
   * centre columns' total width, a user full-width row the centre section's current client width.
   * Called by the column-layout and resize paths; the width is otherwise read only when a slot is
   * patched, so it went stale on every resize, and at mount it was read before the pinned sections
   * were laid out (gap findings A3.7 / A3.13). Writes widths only; nothing is re-rendered.
   */
  refreshFullWidthWidths(): void {
    let groupWidth: number | null = null;
    let userWidth: number | null = null;
    for (const slot of this.params.rowPool()) {
      if (!slot.rowEl.classList.contains("pte-full-width-row")) continue;
      let width: number;
      if (slot.rowEl.classList.contains("pte-group-row")) {
        width = groupWidth ??= this.centerTotalWidth();
      } else {
        width = userWidth ??= this.params.centerSpacer.clientWidth;
      }
      const px = `${width}px`;
      if (slot.rowEl.style.width !== px) slot.rowEl.style.width = px;
      if (slot.fullWidthCellEl.style.width !== px) slot.fullWidthCellEl.style.width = px;
    }
  }

  // Switch a slot between full-width and normal layout. Passing a non-null `row` (a full-width node)
  // blanks the three pinned section rows, hides every center data cell, shows the sticky full-width
  // host, and tags the center row. Group rows are constrained to the center columns' total width;
  // user-defined full-width rows continue to span the visible center body. Passing `null` reverses
  // all of that so a recycled slot returns to normal per-column rendering with the correct width.
  private applyFullWidthLayout(slot: RowPoolDef, row: IRowNode | null, viewIndex?: number) {
    if (row) {
      // Only on the transition into full-width layout: the hidden cells below the host would
      // otherwise keep the previous leaf's renderer instances alive. A slot already full-width
      // holds none (and its host instance is refreshed, not released).
      if (!slot.rowEl.classList.contains("pte-full-width-row")) {
        this.params.releaseCellRenderers(slot);
      }
      slot.rowEl.classList.add("pte-full-width-row");
      // A groupRows heading describes the rendered columns, so do not stretch its background into
      // empty body space when the columns are narrower than the viewport. Other full-width rows
      // retain their documented viewport-spanning behaviour.
      const width = row.isGroup ? this.centerTotalWidth() : this.params.centerSpacer.clientWidth;
      slot.rowEl.style.width = `${width}px`;
      for (const cell of slot.cellEls) cell.style.display = "none";
      slot.fullWidthCellEl.style.display = "flex";
      slot.fullWidthCellEl.style.width = `${width}px`;
      // A group full-width row is cell-selectable (gated by groupRowsSelectable) exactly like the
      // old sticky-label cell was: stamp the host with its nominal column so a click, menu or frame
      // resolves to a real cell location. A non-group full-width row stays non-cell-selectable, so
      // it carries neither stamp (getCellLocation returns null on the NaN path).
      const nominal = row.isGroup ? this.nominalColumnStamp() : null;
      if (nominal) {
        slot.fullWidthCellEl.dataset.colIdx = String(nominal.colIdx);
        slot.fullWidthCellEl.dataset.colId = nominal.colId;
      } else {
        delete slot.fullWidthCellEl.dataset.colIdx;
        delete slot.fullWidthCellEl.dataset.colId;
      }
      // A group row whose checkbox selects its subtree (groupSelectsChildren) keeps that checkbox:
      // it is the row's only selection control. The selection renderer paints its tri-state and a
      // click routes by the fragment's data-view-idx like any checkbox cell.
      const keepCheckbox = row.isGroup && viewIndex != null && this.params.core.isSubtreeSelectionRow(viewIndex);
      // The pinned/leading fragments keep their place and height: the sections lay their rows out
      // in flow, so removing a fragment would lift every pinned row below it by one row (A3.13).
      // Their cells are hidden instead, so no pinned value bleeds through beside the host, and a
      // blank fragment is hidden from AT (the host already spans the whole ARIA column range). A
      // checkbox in the centre section stays under the host: only a pinned one can be kept.
      const rowHeight = slot.rowEl.style.height;
      let checkboxKept = false;
      for (const [el, cells] of this.pinnedFragments(slot)) {
        el.classList.add(BodyWindowRenderer.FULL_WIDTH_FRAGMENT_CLASS);
        el.style.height = rowHeight;
        // A fragment holding the kept checkbox keeps its other cells' boxes, invisible, so the
        // checkbox stays in its column's x position (display: none would slide it left).
        const exposed = keepCheckbox && cells.some(cell => cell.classList.contains("pte-checkbox-cell"));
        for (const cell of cells) {
          const isCheckbox = cell.classList.contains("pte-checkbox-cell");
          cell.style.display = exposed ? "" : "none";
          cell.style.visibility = exposed && !isCheckbox ? "hidden" : "";
        }
        if (exposed) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", "true");
        checkboxKept ||= exposed;
      }
      // The host spans the full ARIA column range — or, beside a kept checkbox, the range after it.
      const columnCount = this.params.core.getColumnModel().leafColumnLookup.size;
      const checkboxIndex = checkboxKept ? this.checkboxColumnIndex() : null;
      const hostStart = checkboxIndex != null ? checkboxIndex + 1 : 0;
      slot.fullWidthCellEl.setAttribute("aria-colindex", String(hostStart + 1));
      slot.fullWidthCellEl.setAttribute("aria-colspan", String(Math.max(1, columnCount - hostStart)));
      return;
    }

    if (!slot.rowEl.classList.contains("pte-full-width-row") && slot.fullWidthCellEl.style.display === "none") {
      return; // already in normal layout — nothing to undo
    }
    slot.rowEl.classList.remove("pte-full-width-row");
    slot.fullWidthCellEl.style.display = "none";
    delete slot.fullWidthCellEl.dataset.colIdx;
    delete slot.fullWidthCellEl.dataset.colId;
    slot.fullWidthCellEl.removeAttribute("aria-colindex");
    slot.fullWidthCellEl.removeAttribute("aria-colspan");
    this.params.clearFullWidthCell(slot);
    for (const cell of slot.cellEls) cell.style.display = "";
    for (const [el, cells] of this.pinnedFragments(slot)) {
      el.classList.remove(BodyWindowRenderer.FULL_WIDTH_FRAGMENT_CLASS);
      el.removeAttribute("aria-hidden");
      // patchSection re-hides any colSpan-covered cell on the next patch.
      for (const cell of cells) {
        cell.style.display = "";
        cell.style.visibility = "";
      }
    }
    slot.rowEl.style.width = `${this.centerTotalWidth()}px`;
    // Section-row display is owned by showSlot/hideSlot; full-width layout never changes it.
  }

  // Global leaf index of the row-selection checkbox column, or null when there is none.
  private checkboxColumnIndex(): number | null {
    const model = this.params.core.getColumnModel();
    const col = model.getLeaves().find(leaf => leaf.isSelectionCheckboxColumn());
    const meta = col ? model.leafColumnLookup.get(col.instanceID) : undefined;
    return meta ? meta.globalIndex : null;
  }

  private pinnedFragments(slot: RowPoolDef): Array<[HTMLDivElement, HTMLDivElement[]]> {
    const fragments: Array<[HTMLDivElement, HTMLDivElement[]]> = [];
    if (slot.leadingRowEl) fragments.push([slot.leadingRowEl, slot.leadingCellEls ?? []]);
    if (slot.leftRowEl) fragments.push([slot.leftRowEl, slot.leftCellEls]);
    if (slot.rightRowEl) fragments.push([slot.rightRowEl, slot.rightCellEls]);
    return fragments;
  }

  // The full-width group host's column identity: the nominal leaf's instance id and global index.
  private nominalColumnStamp(): { colId: string; colIdx: number } | null {
    const model = this.params.core.getColumnModel();
    const nominal = model.getFullWidthNominalLeaf();
    const meta = nominal ? model.leafColumnLookup.get(nominal.instanceID) : undefined;
    return nominal && meta ? { colId: nominal.instanceID, colIdx: meta.globalIndex } : null;
  }

  // Sum of the non-hidden center leaf columns' computed widths — the correct center row width to
  // restore when a slot leaves full-width layout (mirrors columnLayout.applyCenterColumnWidths).
  private centerTotalWidth(): number {
    let total = 0;
    for (const col of this.params.core.getColumnModel().getCenterLeaves()) {
      if (col.hidden) continue;
      total += col.computedWidth;
    }
    return total;
  }

  // Mark a slot as a group row (or clear the mark) across all four section row elements, and stamp
  // the group id so the chevron click handler can resolve which group to toggle.
  // Footer rows (groupTotalRow / grandTotalRow) are group rows too, and carry their own classes
  // for the theme's subtotal treatment.
  private markGroupRow(slot: RowPoolDef, row: IRowNode) {
    const isGroup = !!row.isGroup;
    for (const el of [slot.rowEl, slot.leadingRowEl, slot.leftRowEl, slot.rightRowEl]) {
      if (!el) continue;
      el.classList.toggle("pte-group-row", isGroup);
      el.classList.toggle("pte-row-footer", !!row.footer);
      el.classList.toggle("pte-row-grand-total", !!row.grandTotal);
      if (isGroup) el.setAttribute("data-group-id", row.id);
      else el.removeAttribute("data-group-id");
    }
    // Only the center fragment is the ARIA row, so hierarchy state goes there alone.
    stampRowHierarchyAria(slot.rowEl, row);
  }

  /**
   * Re-apply row-level styling for a single already-rendered slot. Called after a targeted cell
   * refresh (e.g. a transaction update) so getRowClass/getRowStyle reflect the new row data without
   * a full window repaint. No-op when neither option is set.
   */
  refreshRowStyling(slot: RowPoolDef, row: IRowNode, viewIndex: number) {
    return this.applyRowStyling(slot, row, viewIndex);
  }

  // Apply the user-supplied getRowClass / getRowStyle to every fragment of this row. No-op (fast
  // path) when neither option is set. Applied to all four section rows so pinned columns match.
  private applyRowStyling(slot: RowPoolDef, row: IRowNode, viewIndex: number) {
    const { getRowClass, getRowStyle } = this.params.core.options;
    const params = { data: row.data, rowId: row.id, rowIndex: viewIndex, isGroup: !!row.isGroup, node: row };
    const presentation = resolveRowPresentation(this.params.core, row, viewIndex);
    const cls = mergeClassValues(
      getRowClass ? getRowClass(params) : null,
      presentation?.rowClass,
    );
    const style = mergeStyleValues(
      getRowStyle ? getRowStyle(params) : null,
      presentation?.rowStyle,
    );
    for (const el of [slot.rowEl, slot.leadingRowEl, slot.leftRowEl, slot.rightRowEl]) {
      if (!el) continue;
      applyDynamicClasses(el, cls);
      applyDynamicStyles(el, style);
    }
    this.applyRowAccessibility(slot, presentation);
    return presentation;
  }

  private applyRowAccessibility(slot: RowPoolDef, presentation?: RowPresentation) {
    const accessibility = presentation?.accessibility;
    const description = accessibility?.description;
    if (description != null && String(description).length > 0) {
      slot.descriptionEl.textContent = String(description);
      // Keep descriptive text outside the row's owned-cell sequence. It is attached lazily so
      // grids that do not use row descriptions retain exactly the original viewport DOM.
      if (!slot.descriptionEl.isConnected) this.params.centerViewport.appendChild(slot.descriptionEl);
      slot.rowEl.setAttribute("aria-describedby", slot.descriptionEl.id);
    } else {
      slot.descriptionEl.textContent = "";
      slot.descriptionEl.remove();
      slot.rowEl.removeAttribute("aria-describedby");
    }
    if (accessibility?.busy) slot.rowEl.setAttribute("aria-busy", "true");
    else slot.rowEl.removeAttribute("aria-busy");
  }

  // Clear any previously-applied dynamic row class/style from a slot being hidden/recycled, so a
  // reused empty slot never carries stale styling.
  private clearRowStyling(slot: RowPoolDef) {
    for (const el of [slot.rowEl, slot.leadingRowEl, slot.leftRowEl, slot.rightRowEl]) {
      if (!el) continue;
      applyDynamicClasses(el, null);
      applyDynamicStyles(el, null);
    }
    this.applyRowAccessibility(slot, undefined);
  }

  // Placeholder for a row the server has not delivered yet: no identity (it cannot be hit-tested,
  // selected or focused), no cell content, the row's slot height, and `pte-row-loading` on every
  // section fragment so the theme draws the pulsing bars.
  private paintLoadingSlot(slot: RowPoolDef, viewIndex: number) {
    if (!this.isLoadingSlot(slot)) this.params.releaseCellRenderers(slot);
    this.setLoadingSlot(slot, true);
    this.setSlotHeight(slot, this.params.core.rowHeights.heightAt(viewIndex));
  }

  private isLoadingSlot(slot: RowPoolDef): boolean {
    return slot.rowEl.classList.contains("pte-row-loading");
  }

  private setLoadingSlot(slot: RowPoolDef, loading: boolean) {
    if (!loading && !this.isLoadingSlot(slot)) return;
    for (const el of [slot.rowEl, slot.leadingRowEl, slot.leftRowEl, slot.rightRowEl]) {
      if (!el) continue;
      el.classList.toggle("pte-row-loading", loading);
      if (loading) el.setAttribute("aria-busy", "true");
      else el.removeAttribute("aria-busy");
    }
  }

  private hideSlot(slot: RowPoolDef) {
    this.setLoadingSlot(slot, false);
    slot.rowEl.style.display = "none";
    if (slot.leadingRowEl) slot.leadingRowEl.style.display = "none";
    if (slot.leftRowEl) slot.leftRowEl.style.display = "none";
    if (slot.rightRowEl) slot.rightRowEl.style.display = "none";
  }

  private clearSlotIdentity(slot: RowPoolDef) {
    for (const element of [slot.rowEl, slot.leadingRowEl, slot.leftRowEl, slot.rightRowEl]) {
      if (!element) continue;
      element.removeAttribute("row-id");
      element.removeAttribute("data-view-idx");
      element.removeAttribute("data-group-id");
      element.removeAttribute("aria-rowindex");
      // markGroupRow is skipped for emptied slots, so hierarchy state has to be cleared here or a
      // blank slot keeps claiming to be an expanded group.
      element.removeAttribute("aria-expanded");
      element.removeAttribute("aria-level");
      element.classList.remove("pte-group-row", "pte-row-footer", "pte-row-grand-total");
    }
  }

  private showSlot(slot: RowPoolDef) {
    slot.rowEl.style.display = "flex";
    if (slot.leadingRowEl) slot.leadingRowEl.style.display = "flex";
    if (slot.leftRowEl) slot.leftRowEl.style.display = "flex";
    if (slot.rightRowEl) slot.rightRowEl.style.display = "flex";
  }

  private patchCells(slot: RowPoolDef, row: IRowNode, viewIndex: number, rowNumber: number, rowPresentation?: RowPresentation) {
    const columnModel = this.params.core.getColumnModel();

    const leadingLeaves = columnModel.getLeadingLeaves();
    if (leadingLeaves.length > 0 && slot.leadingCellEls) {
      slot.leadingRowEl?.setAttribute("row-id", row.id);
      this.patchSection(slot.leadingCellEls, leadingLeaves, slot, row, viewIndex, rowNumber, rowPresentation);
    }

    const leftLeaves = columnModel.getLeftLeaves();
    if (leftLeaves.length > 0 && slot.leftCellEls) {
      slot.leftRowEl?.setAttribute("row-id", row.id);
      this.patchSection(slot.leftCellEls, leftLeaves, slot, row, viewIndex, rowNumber, rowPresentation);
    }

    // The centre renders the slot's column window: cellEls[c] shows centre leaf centerCols[c].
    const centerLeaves = columnModel.getCenterLeaves();
    const renderedLeaves = slot.centerCols.length === centerLeaves.length
      ? centerLeaves
      : slot.centerCols.map((index) => centerLeaves[index]);
    this.patchSection(slot.cellEls, renderedLeaves, slot, row, viewIndex, rowNumber, rowPresentation);

    const rightLeaves = columnModel.getRightLeaves();
    if (rightLeaves.length > 0 && slot.rightCellEls) {
      slot.rightRowEl?.setAttribute("row-id", row.id);
      this.patchSection(slot.rightCellEls, rightLeaves, slot, row, viewIndex, rowNumber, rowPresentation);
    }
  }

  // Render one section's cells, applying per-cell colSpan. `cellEls` and `leaves` are aligned
  // one-to-one (both exclude hidden columns). When no column in the section defines colSpan (or the
  // row is a group row), takes the plain fast path (no per-cell width writes). Otherwise a spanning
  // cell widens to cover the next `span-1` leaves in this section (clamped to the section end) and
  // those covered cells are hidden; recycled non-spanning cells are restored to their column width.
  private patchSection(
    cellEls: HTMLDivElement[],
    leaves: Column[],
    slot: RowPoolDef,
    row: IRowNode,
    viewIndex: number,
    rowNumber: number,
    rowPresentation?: RowPresentation,
  ) {
    const spanning = !row.isGroup && leaves.some((l) => l.colSpan != null);

    if (!spanning) {
      for (let c = 0; c < leaves.length; c++) {
        const cell = cellEls[c];
        if (!cell) continue;
        this.resetSpanGeometry(cell, leaves[c]);
        this.params.renderCell(cell, row, leaves[c], slot.cellRendererInstances, viewIndex, rowNumber, rowPresentation);
      }
      return;
    }

    let c = 0;
    while (c < leaves.length) {
      const col = leaves[c];
      const cell = cellEls[c];
      if (!cell) { c++; continue; }

      this.params.renderCell(cell, row, col, slot.cellRendererInstances, viewIndex, rowNumber, rowPresentation);

      const raw = col.colSpan
        ? col.colSpan({ value: col.getValue(row), data: row.data, rowId: row.id, rowIndex: viewIndex, colDef: col.col })
        : 1;
      const span = resolveColSpan(raw, leaves.length - c);

      if (span > 1) {
        let width = col.computedWidth;
        for (let k = 1; k < span; k++) {
          const covered = cellEls[c + k];
          width += leaves[c + k].computedWidth;
          if (covered) {
            covered.style.display = "none";
            if (covered.dataset.colSpan) {
              delete covered.dataset.colSpan;
              covered.removeAttribute("aria-colspan");
            }
          }
        }
        cell.style.flex = "0 0 auto";
        cell.style.width = `${width}px`;
        cell.style.display = "";
        cell.dataset.colSpan = String(span);
        cell.setAttribute("aria-colspan", String(span));
        c += span;
      } else {
        this.resetSpanGeometry(cell, col);
        c++;
      }
    }
  }

  // Restore a cell to its own column's width and clear any span marker / hidden state left over from
  // a previous (spanning or covered) render on the recycled slot.
  private resetSpanGeometry(cell: HTMLDivElement, col: Column) {
    if (cell.dataset.colSpan) {
      delete cell.dataset.colSpan;
      cell.removeAttribute("aria-colspan");
      cell.style.flex = "0 0 auto";
      cell.style.width = `${col.computedWidth}px`;
    }
    if (cell.style.display === "none") cell.style.display = "";
  }
}
