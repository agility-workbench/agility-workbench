import { Column } from "../../column/column";
import { isInteractiveCellTarget } from "../../cellRenderers/interactiveTarget";
import { GridCore } from "../../core/core";
import type { SubtreeSelectionState } from "../../core/selectionModel";
import { isTrue } from "../../misc";
import { CellPos, CellRef, SelectionRange } from "../../interfaces/selection";
import type { GridEventCellClickedParams, GridEventRowClickedParams } from "../../events/events";
import { ActiveDescendantTracker, setAriaSelected } from "../aria";
import { ClipboardRenderer } from "../clipboard/clipboardRenderer";
import type { FillHandleController } from "../fill/fillHandleController";
import type { RowDragController } from "../rowDrag/rowDragController";
import { hasMod } from "../interaction/keyChord";
import { DragAutoScroller } from "../interaction/dragAutoScroll";
import { isRtl, mirrorHorizontal } from "../layout/direction";
import type { KeyboardBinding } from "../interaction/keyboardRouter";
import { RowPoolDef } from "../types";

interface SelectionRendererParams {
  core: GridCore;
  root: HTMLDivElement;
  activeDescendant: ActiveDescendantTracker;
  clipboard: () => ClipboardRenderer;
  /** The fill handle rides on the selection paint: it places its grip and drag preview per cell. */
  fill: () => FillHandleController;
  /** Presses on a row-drag grip start a row drag instead of a selection. */
  rowDrag?: () => RowDragController;
  rowPool: () => RowPoolDef[];
  startIndex: () => number;
  leafColumns: () => Column[];
  ensureCellVisible: (viewIdx: number, colIdx: number, rowPinned?: "top" | "bottom") => void;
  // Number of fully-visible rows in the viewport — used to size PageUp/PageDown moves.
  viewportRows: () => number;
  /** The body (vertical scroller) and the centre section (horizontal scroller): the range and fill
   * drags scroll them while the pointer is held near or past an edge. Absent = no auto-scroll. */
  scrollers?: () => { body: HTMLElement; center: HTMLElement | null };
}

type NavDir = "up" | "down" | "left" | "right";

/**
 * Pure-view selection renderer. Holds NO selection state — it reads the core's selection
 * (getSelectionRange / getSelectedColumnIds / isRowSelected) on the render hot path and
 * repaints when the core emits selectionChanged / focusChanged. User input is translated to
 * actions and dispatched to the core, which owns all selection logic.
 */
export class SelectionRenderer {
  // Transient input-gesture state (mouse drag in progress) — NOT selection state.
  private isSelecting = false;
  // The cell a press selected the row of (`enableClickSelection`): the range starts there only once
  // the drag reaches another cell, so a plain click leaves the row selected.
  private rowPressCell: CellPos | null = null;
  // Last pointer position of a range or fill drag, re-hit-tested after each auto-scroll step.
  private dragPointer: { x: number; y: number } | null = null;
  private readonly autoScroll: DragAutoScroller | null;

  constructor(private params: SelectionRendererParams) {
    const scrollers = params.scrollers;
    this.autoScroll = scrollers
      ? new DragAutoScroller(() => scrollers().body, () => this.onAutoScrollStep(), () => scrollers().center)
      : null;
  }

  // The cells under a still pointer changed: extend the range / move the fill target to whatever is
  // under it now. `false` ends the loop once neither gesture is held (mouseup, Escape on a fill).
  private onAutoScrollStep(): void | false {
    const fillDragging = this.params.fill().isDragging();
    if (!this.dragPointer || (!this.isSelecting && !fillDragging)) {
      this.dragPointer = null;
      return false;
    }
    const location = this.locationAtPoint(this.dragPointer.x, this.dragPointer.y);
    if (fillDragging) this.params.fill().updateDrag(location);
    else this.extendRangeTo(location);
  }

  // The body cell under a viewport point, the point clamped inside the body first, so a pointer past
  // the body's edge reads as the edge row/column. Null over no selectable cell.
  private locationAtPoint(x: number, y: number): ReturnType<SelectionRenderer["getCellLocation"]> {
    const body = this.params.scrollers?.().body;
    if (!body) return null;
    const rect = body.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const cx = Math.min(Math.max(x, rect.left + 1), rect.right - 2);
    const cy = Math.min(Math.max(y, rect.top + 1), rect.bottom - 2);
    const rootNode = this.params.root.getRootNode() as Document | ShadowRoot;
    const hitRoot = typeof (rootNode as Document).elementFromPoint === "function" ? rootNode : document;
    return this.getCellLocation((hitRoot as Document).elementFromPoint(cx, cy));
  }

  private extendRangeTo(location: ReturnType<SelectionRenderer["getCellLocation"]>): void {
    if (!location) return;
    const press = this.rowPressCell;
    if (press) {
      if (location.viewIdx === press.row && location.colIdx === press.colIdx && !location.rowPinned) return;
      this.rowPressCell = null;
      this.params.core.dispatch({ type: "rangeSelectSet", viewIdx: press.row, colIdx: press.colIdx, mode: "start" });
    }
    this.params.core.dispatch({
      type: "rangeSelectSet",
      viewIdx: location.viewIdx,
      colIdx: location.colIdx,
      rowPinned: location.rowPinned,
      mode: "extend",
    });
  }

  private trackDragPointer(e: MouseEvent): void {
    this.dragPointer = { x: e.clientX, y: e.clientY };
    this.autoScroll?.update(e.clientY, e.clientX);
  }

  private endDragPointer(): void {
    this.dragPointer = null;
    this.autoScroll?.stop();
  }

  // ---------------- Hot path: per-row styling ----------------
  applySelectionToSlot(slot: RowPoolDef, viewIndex: number | null) {
    const fill = this.params.fill();
    fill.beginSlotPaint();
    const range = this.params.core.getSelectionRange();
    const selectedColumnIDs = this.params.core.getSelectedColumnIds();
    // The focused cell drives two independent things: the optional visual outline
    // (highlightActiveCell, off by default) and aria-activedescendant, which must track focus
    // in every configuration. So resolve focus unconditionally and gate only the class.
    const activeCell = this.params.core.getActiveCell();
    const highlight = !!this.params.core.options.highlightActiveCell || this.params.core.isDetachedCellCursor();
    // The cell this slot paints as focused, if any — claimed as the root's activedescendant
    // once both the per-column and full-width passes below have had their say.
    let focusedCellEl: HTMLElement | null = null;
    const rangeRow = !!range && viewIndex != null && viewIndex >= range.rowStart && viewIndex <= range.rowEnd;
    const lastRow = viewIndex != null ? viewIndex === this.params.core.getRowModel().getViewCount() - 1 : false;
    const hasBottomBand = this.params.core.getDisplayedPinnedRowCount("bottom") > 0;
    const leaves = this.params.leafColumns();
    const firstDataColIdx = leaves.findIndex(col => !col.isLeadingUtilityColumn());
    let lastDataColIdx = -1;
    for (let i = leaves.length - 1; i >= 0; i--) {
      if (!leaves[i].isLeadingUtilityColumn()) {
        lastDataColIdx = i;
        break;
      }
    }
    const rangeCoversAllDataColumns = !!range
      && firstDataColIdx >= 0
      && range.colStart <= firstDataColIdx
      && range.colEnd >= lastDataColIdx;

    const rowId = viewIndex != null
      ? this.params.core.getRowIdAtViewIndex(viewIndex)
      : null;
    // groupSelectsChildren: a subtree-selecting row (group or tree parent) shows the derived state
    // of its subtree on its checkbox — tick when all, dash when some. Null for every other row.
    const subtreeState = viewIndex != null
      ? this.params.core.getRowSelectionStateAtViewIndex(viewIndex)
      : null;
    const rowSelected = this.isViewIndexRowSelected(viewIndex);
    const prevRowSelected = this.isViewIndexRowSelected(viewIndex != null ? viewIndex - 1 : null);
    const nextRowSelected = this.isViewIndexRowSelected(viewIndex != null ? viewIndex + 1 : null);

    const apply = (cells: HTMLDivElement[] | undefined) => {
      if (!cells) return;
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        if (cell.style.display === "none") continue; // covered by a colSpan neighbour — nothing to paint
        const colIdxRaw = cell.dataset.colIdx;
        const colIdx = colIdxRaw == null ? NaN : Number(colIdxRaw);
        // A spanning cell covers the leaf-index interval [colIdx, colEnd]; a plain cell has colEnd = colIdx.
        //
        // KNOWN LIMITATION: the selection range is a rectangle in leaf-index space, but colSpan can
        // exist on some rows and not others, producing an L-shaped visual selection a rectangle can't
        // describe. E.g. select a cell that spans cols [2,3] on row 1, then drag to row 2 (where those
        // columns don't span): the range is [2,2], so row 1 paints across cols 2-3 (its own span) but
        // row 2's col 3 is outside the range and stays unbordered — leaving a gap under the spanned
        // portion. Fixing this would mean growing the range to absorb spans across all rows in the
        // selection (changing what is selected/copied); left as-is by design for now.
        const span = cell.dataset.colSpan ? Number(cell.dataset.colSpan) : 1;
        const colEnd = Number.isFinite(colIdx) ? colIdx + Math.max(1, span) - 1 : colIdx;
        const leafCol = Number.isFinite(colIdx) ? leaves[colIdx] : null;
        const colId = leafCol?.instanceID;
        const colSelected = colId ? selectedColumnIDs.has(colId) : false;

        // Range covers this cell if the range's column interval intersects [colIdx, colEnd].
        const rowNumberRangeSelected = !!leafCol?.isRowNumberColumn()
          && this.params.core.options.rowSelection
          && rangeCoversAllDataColumns
          && rangeRow;
        const rangeSelected = rowNumberRangeSelected
          || (!leafCol?.isLeadingUtilityColumn() && !!rangeRow && !!range && Number.isFinite(colIdx)
            && colIdx <= range.colEnd && colEnd >= range.colStart);
        const checkboxCell = !!leafCol?.isSelectionCheckboxColumn();
        // A subtree row's checkbox follows its subtree, not the row's own id: a tree parent that is
        // selected while a descendant is not shows the dash, though its data cells stay filled.
        const selected = rangeSelected || colSelected
          || (checkboxCell && subtreeState ? subtreeState === "all" : rowSelected);
        if (checkboxCell) paintSubtreeCheckbox(cell, subtreeState);

        const prevColSelected = this.neighborSelected(leaves, range, selectedColumnIDs, colIdx - 1);
        const nextColSelected = this.neighborSelected(leaves, range, selectedColumnIDs, colEnd + 1);

        // A range that continues into a pinned band (pinnedTop/pinnedBottom segment) is one
        // contiguous selection — the body edge facing the band draws no border, the band paints
        // the outer edge. Same for a selected column: with a bottom band, the column run closes
        // on the band's last row, not the body's.
        const isTop = rangeSelected
          ? (viewIndex === range?.rowStart && !range?.pinnedTop)
          : rowSelected
            ? !prevRowSelected
            : false;
        const isBottom = rangeSelected
          ? (viewIndex === range?.rowEnd && !range?.pinnedBottom)
          : rowSelected
            ? !nextRowSelected
            : (colSelected && lastRow && !hasBottomBand);
        const isLeft = rangeSelected
          ? (rowNumberRangeSelected
            || (colIdx <= (range?.colStart ?? 0) && (range?.colStart ?? 0) <= colEnd))
          : rowSelected
            ? colIdx === 0
            : (colSelected && !prevColSelected);
        const isRight = rangeSelected
          ? (!rowNumberRangeSelected
            && colIdx <= (range?.colEnd ?? 0) && (range?.colEnd ?? 0) <= colEnd)
          : rowSelected
            ? colEnd === leaves.length - 1
            : (colSelected && !nextColSelected);

        const isActive = !!activeCell && Number.isFinite(colIdx)
          && !activeCell.rowPinned
          && viewIndex === activeCell.row && activeCell.colIdx >= colIdx && activeCell.colIdx <= colEnd;
        if (isActive) focusedCellEl = cell;
        // Checkbox focus is a cell-cursor state, not checked-row state. It needs its own visual
        // class because `.selected` deliberately drives the checkmark and aria-selected. Unlike the
        // optional active-cell outline, this is always painted so keyboard navigation remains
        // visible under the default highlightActiveCell=false setting.
        const checkboxFocused = isActive && !!leafCol?.isSelectionCheckboxColumn();
        const rowNumberFocused = isActive && !!leafCol?.isRowNumberColumn();

        const cls = cell.classList;
        // ARIA mirrors the paint: `selected` is true for a cell inside the range, in a
        // selected column, or in a selected row — which is exactly "this cell is in the selection".
        // Read the class before toggling it to get the previous state, so the steady state (nothing
        // selected, scrolling) costs one class lookup per cell and no attribute writes at all.
        setAriaSelected(cell, selected, cls.contains("selected"));
        cls.toggle("selected", selected);
        cls.toggle("selected-top", selected && isTop);
        cls.toggle("selected-bottom", selected && isBottom);
        cls.toggle("selected-left", selected && isLeft);
        cls.toggle("selected-right", selected && isRight);
        cls.toggle("pte-active-cell", isActive && highlight);
        cls.toggle("pte-checkbox-cell-focused", checkboxFocused);
        cls.toggle("pte-row-number-cell-focused", rowNumberFocused);
        if (Number.isFinite(colIdx)) fill.paintCell(cell, slot, viewIndex, colIdx, colEnd);
      }
    };

    apply(slot.leadingCellEls);
    apply(slot.leftCellEls);
    apply(slot.cellEls);
    apply(slot.rightCellEls);

    focusedCellEl = this.applySelectionToFullWidthCell(slot, viewIndex, rangeRow, rowSelected, activeCell, highlight)
      ?? focusedCellEl;
    fill.endSlotPaint(slot);

    // Row-level selected state is net-new: row selection has always been painted per
    // cell, with no row element carrying it. It goes on the center fragment, which is the ARIA row.
    // Rows are never selected when rowSelection is off, so this needs no separate gate.
    setAriaSelected(slot.rowEl, rowSelected, slot.rowEl.getAttribute("aria-selected") === "true");

    // A slot releases only the pointer it still owns, so slots that lost the active cell cannot
    // undo the claim of the slot that gained it, whatever order the pool is walked in.
    if (focusedCellEl) this.params.activeDescendant.claim(focusedCellEl, slot);
    else this.params.activeDescendant.release(slot);
  }

  // Paint the single full-width host cell (group full-width rows, or isFullWidthRow rows). Column
  // position is meaningless for a one-cell row, so selection is purely row-scoped: the host is
  // "selected" when the row is row-selected or the active cell / cell-range falls on this view row.
  // When the host isn't shown (normal row) or carries no colIdx (non-group full-width row, which is
  // not cell-selectable), all selection classes are cleared.
  // Returns the host when it holds the focused cell, so the caller can name it as the root's
  // aria-activedescendant — in full-width layout it is the row's only visible cell.
  private applySelectionToFullWidthCell(
    slot: RowPoolDef,
    viewIndex: number | null,
    rangeRow: boolean,
    rowSelected: boolean,
    activeCell: { row: number; colIdx: number; rowPinned?: "top" | "bottom" } | null,
    highlight: boolean,
  ): HTMLElement | null {
    const host = slot.fullWidthCellEl;
    const cls = host.classList;
    const cellSelectable = host.style.display !== "none" && host.dataset.colIdx != null;
    if (!cellSelectable) {
      cls.remove("selected-top", "selected-bottom", "selected-left", "selected-right", "pte-active-cell");
      // Row selection still applies to a non-cell-selectable host (e.g. a full-width row selected via
      // the row-number checkbox); keep just the row-scoped "selected" fill.
      const fill = host.style.display !== "none" && rowSelected;
      setAriaSelected(host, fill, cls.contains("selected"));
      cls.toggle("selected", fill);
      return null;
    }

    const selected = rowSelected || rangeRow;
    const isActive = !!activeCell && !activeCell.rowPinned && viewIndex === activeCell.row;
    setAriaSelected(host, selected, cls.contains("selected"));
    cls.toggle("selected", selected);
    // A one-cell row is bordered on all four sides whenever selected.
    cls.toggle("selected-top", selected);
    cls.toggle("selected-bottom", selected);
    cls.toggle("selected-left", selected);
    cls.toggle("selected-right", selected);
    cls.toggle("pte-active-cell", isActive && highlight);
    return isActive ? host : null;
  }

  // Whether the row at `viewIndex` paints as row-selected. A group row is never stored in the
  // selection, so under groupSelectsChildren it reads as selected exactly when its whole subtree is.
  // Asked per row rather than read from the id set: under a server-side select-all the set would
  // have to be rebuilt from every loaded row, and a row that loads later must paint selected too.
  private isViewIndexRowSelected(viewIndex: number | null): boolean {
    if (viewIndex == null || viewIndex < 0) return false;
    const core = this.params.core;
    const id = core.getRowIdAtViewIndex(viewIndex);
    if (!!id && core.isRowSelected(id)) return true;
    return !!core.getRowModel().getRowNodeAtViewIndex(viewIndex)?.isGroup
      && core.getRowSelectionStateAtViewIndex(viewIndex) === "all";
  }


  private neighborSelected(leaves: Column[], range: SelectionRange | null, selectedColumnIDs: Set<string>, colIdx: number): boolean {
    if (!Number.isFinite(colIdx) || colIdx < 0) return false;
    const col = leaves[colIdx];
    if (!col || col.isLeadingUtilityColumn()) return false;
    if (range && colIdx >= range.colStart && colIdx <= range.colEnd) return true;
    return !!col && selectedColumnIDs.has(col.instanceID);
  }

  refreshSelectionStyles() {
    const rowPool = this.params.rowPool();
    const total = this.params.core.getRowModel().getViewCount();
    const startIndex = this.params.startIndex();
    for (let i = 0; i < rowPool.length; i++) {
      const viewIndex = startIndex + i;
      const slot = rowPool[i];
      if (viewIndex >= total) {
        this.applySelectionToSlot(slot, null);
        continue;
      }
      this.applySelectionToSlot(slot, viewIndex);
    }
  }

  applyColumnSelectionStyles() {
    const columnModel = this.params.core.getColumnModel();
    const selectedColumnIDs = this.params.core.getSelectedColumnIds();
    const leaves = columnModel.getLeaves();
    const leafIndexMap = new Map<string, number>();
    const selectedLeafIdx = new Set<number>();
    leaves.forEach((c, idx) => {
      leafIndexMap.set(c.instanceID, idx);
      if (selectedColumnIDs.has(c.instanceID)) selectedLeafIdx.add(idx);
    });

    const getRange = (col: Column | null): [number, number] | null => {
      if (!col || col.hidden) return null;
      if (!col.children || col.children.length === 0) {
        const idx = leafIndexMap.get(col.instanceID);
        return idx == null ? null : [idx, idx];
      }
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      const visit = (c: Column) => {
        if (isTrue(c.hidden)) return;
        if (!c.children || c.children.length === 0) {
          const idx = leafIndexMap.get(c.instanceID);
          if (idx == null) return;
          min = Math.min(min, idx);
          max = Math.max(max, idx);
          return;
        }
        for (const child of c.children) visit(child);
      };
      visit(col);
      if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
      return [min, max];
    };

    const headers = this.params.root.querySelectorAll<HTMLElement>(".pte-hcell");
    headers.forEach(h => {
      const col = columnModel.getById(h.id);
      const selected = !!col && selectedColumnIDs.has(col.instanceID);
      const range = col ? getRange(col) : null;
      const leftSelected = !!range && selectedLeafIdx.has(range[0] - 1);
      const rightSelected = !!range && selectedLeafIdx.has(range[1] + 1);

      let parent = false;
      if (selected && col) {
        const tree = columnModel.getAncestors(col.instanceID);
        if (tree.length > 1) {
          parent = selectedColumnIDs.has(tree[tree.length - 2].instanceID);
        }
      }

      h.classList.toggle("selected", selected);
      h.classList.toggle("selected-left", selected && !leftSelected);
      h.classList.toggle("not-selected-left", selected && leftSelected);
      h.classList.toggle("selected-right", selected && !rightSelected);
      h.classList.toggle("not-selected-right", selected && rightSelected);
      h.classList.toggle("selected-top", selected && !parent);
      h.classList.toggle("not-selected-top", selected && parent);

      const content = h.querySelector<HTMLElement>(".pte-hcell-content");
      if (content) content.classList.toggle("selected", selected);
    });
  }

  // ---------------- Event-driven repaint ----------------
  /** Called when core emits selectionChanged — repaint body + header. */
  onSelectionChanged() {
    this.refreshSelectionStyles();
    this.applyColumnSelectionStyles();
  }

  /** Called when core emits focusChanged — scroll the active cell into view and repaint so the
   * outline (when enabled) and the root's aria-activedescendant follow the focused cell. The
   * repaint is unconditional: with highlightActiveCell off there is nothing to draw, but the
   * ARIA pointer still has to move, and the paint pass is what re-derives it. */
  onFocusChanged(viewIdx?: number, colIdx?: number, rowPinned?: "top" | "bottom") {
    if (viewIdx == null || colIdx == null) return;
    this.params.ensureCellVisible(viewIdx, colIdx, rowPinned);
    this.refreshSelectionStyles();
  }

  // ---------------- DOM resolution ----------------
  getCellLocation(target: EventTarget | null): {
    viewIdx: number;
    colIdx: number;
    rowPinned?: "top" | "bottom";
  } | null {
    const cell = (target as HTMLElement | null)?.closest(".pte-cell") as HTMLDivElement | null;
    if (!cell || !this.params.root.contains(cell)) return null;
    if (cell.classList.contains("pte-row-number-cell")) return null;
    if (cell.classList.contains("pte-checkbox-cell")) return null;

    const rowEl = cell.closest(".pte-row") as HTMLDivElement | null;
    if (!rowEl) return null;
    // Group-row cells are only selectable when groupRowsSelectable is enabled — except while
    // pivoted, where the group rows ARE the data and cell selection always works. When disabled,
    // clicking a group cell resolves to no location (the click clears/keeps selection like empty
    // space). The chevron toggle is handled earlier in onCellMouseDown either way. Editing is
    // always blocked on group rows in the core's editStart.
    if (
      !rowEl.dataset.rowPinned
      && !this.params.core.options.groupRowsSelectable
      && !this.params.core.getPivotMode()
      && rowEl.classList.contains("pte-group-row")
    ) return null;

    const viewIdx = Number(rowEl.getAttribute("data-view-idx"));
    const colIdx = Number(cell.dataset.colIdx);
    if (!Number.isFinite(viewIdx) || !Number.isFinite(colIdx)) return null;
    const rowPinned = rowEl.dataset.rowPinned;
    return {
      viewIdx,
      colIdx,
      rowPinned: rowPinned === "top" || rowPinned === "bottom" ? rowPinned : undefined,
    };
  }

  // ---------------- Keyboard bindings (translate → dispatch) ----------------

  /**
   * The body cursor's keymap, registered into the router's `bodyCursor` scope. The editor and
   * embedded-control guards that used to open this handler are now blocking scopes ahead of it, so
   * nothing here runs underneath an open editor or a focused filter input.
   *
   * Modifier policy per chord: a modifier this handler *reads* is declared `"any"`, one it does not
   * must be absent. Alt is absent everywhere — the grid used to consume Alt+Arrow as a plain arrow,
   * which silently overrode the browser's back/forward gesture and gave nothing back.
   */
  keyboardBindings(): KeyboardBinding[] {
    const core = this.params.core;
    const activeCell = () => core.getActiveCell();
    const activeColumn = () => {
      const active = activeCell();
      return active ? core.getColumnModel().getLeaves()[active.colIdx] : undefined;
    };
    // Shift extends a data-cell range, but utility cells are cursor/row-selection controls rather
    // than range endpoints. From one of those cells Shift+Arrow remains ordinary navigation.
    const extend = (e: KeyboardEvent) => e.shiftKey
      && !!core.options.rangeSelection
      && !activeColumn()?.isLeadingUtilityColumn();
    // Read per keystroke from the root's resolved `dir` (an attribute, not a style flush): the
    // bindings are built before the root is attached, when an inherited direction is not yet known.
    const rtl = () => isRtl(this.params.root);
    const utilityActivation = (test: (col: Column) => boolean) => (): boolean => {
      const active = activeCell();
      const col = activeColumn();
      return !!active && !active.rowPinned && !!col && test(col);
    };

    return [
      // The optional fixed tree-navigation mode switch. A `grid` binding: it configures the grid
      // rather than acting on a cell, so it works wherever the cursor is. It briefly lived at
      // `bodyCursor` scope because the header's Space family also claimed mod+shift+space; the
      // header keymap gave that chord up to Space/Ctrl+Space, so this is global again.
      {
        id: "treeNavigationMode",
        chord: "mod+shift+space",
        scope: "grid",
        label: core.getLocaleText("shortcutSwitchTreeNavigationMode"),
        when: () => core.options.treeData?.enableKeyboardNavigationModeSwitch === true,
        run: () => {
          const next = core.getKeyboardNavigationMode() === "grid" ? "hierarchy" : "grid";
          core.dispatch({ type: "keyboardNavigationModeSet", mode: next, source: "shortcut" });
        },
      },

      // Hierarchy mode replaces Ctrl/Cmd block navigation only inside the generated hierarchy
      // column; every other column is untouched, so this declines and the block jump below runs.
      ...(["arrowleft", "arrowright", "arrowup"] as const).map(key => ({
        id: `treeNavigate.${key}`,
        chord: `mod+${key}`,
        scope: "bodyCursor" as const,
        label: core.getLocaleText("shortcutTreeNavigation"),
        when: () => core.getKeyboardNavigationMode() === "hierarchy",
        run: (): boolean | void => {
          const hierarchy = core.getColumnModel().getHierarchyColumn();
          if (!hierarchy || activeColumn()?.instanceID !== hierarchy.instanceID) return false;
          // Expand points towards the inline end, where the children's indent goes: ArrowLeft in RTL.
          const towards = key === "arrowup" ? "up" : mirrorHorizontal(key === "arrowright" ? "right" : "left", rtl());
          core.dispatch({
            type: "treeNavigate",
            command: towards === "right" ? "expand" : towards === "left" ? "collapse" : "parent",
          });
        },
      })),

      // A focused selection-checkbox cell is an interactive keyboard control. Enter and Space use
      // the same additive row toggle as a pointer click, while keeping the cursor in the cell so the
      // user can continue vertically and select more rows. Focus alone never checks the box.
      // Bare chords only: the toggle is always additive, so no modifier has a meaning to add here.
      ...["enter", "space"].map(key => ({
        id: `checkboxToggle.${key}`,
        chord: key,
        scope: "bodyCursor" as const,
        label: core.getLocaleText("shortcutToggleRowSelection"),
        when: utilityActivation(col => col.isSelectionCheckboxColumn()),
        run: () => {
          core.dispatch({
            type: "rowSelectSet",
            viewIdx: activeCell()!.row,
            mode: "toggle",
            preserveFocus: true,
            reason: "keyboard",
          });
        },
      })),

      // Row-number cells mirror their pointer gesture: plain activation replaces, Ctrl/Cmd toggles,
      // and Shift extends from the row anchor. The cursor is independent of the selected rows and
      // remains in the utility cell so vertical keyboard navigation can continue.
      ...["enter", "space"].map(key => ({
        id: `rowNumberSelect.${key}`,
        chord: { key, mod: "any" as const, shift: "any" as const },
        scope: "bodyCursor" as const,
        label: core.getLocaleText("shortcutSelectRow"),
        when: () => !!core.options.rowSelection
          && utilityActivation(col => col.isRowNumberColumn())(),
        run: (e: KeyboardEvent) => {
          core.dispatch({
            type: "rowSelectSet",
            viewIdx: activeCell()!.row,
            mode: e.shiftKey ? "range" : hasMod(e) ? "toggle" : "replace",
            preserveFocus: true,
            reason: "keyboard",
          });
        },
      })),

      // Shift+F2 — open the ActionFrame on the focused cell (Excel/Sheets "edit comment"
      // convention). Core no-ops when the column has no ActionFrame component; a group row only
      // takes the cursor when it can also host a frame, so the two gates agree.
      {
        id: "openActionFrame",
        chord: "shift+f2",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutOpenActionFrame"),
        run: () => {
          const cell = this.activeCellRef();
          if (cell) core.dispatch({ type: "actionFrameOpen", cell, source: "keyboard" });
        },
      },

      // Rows selected by clicking anywhere (`enableClickSelection`): Space on a data cell toggles its
      // row and Shift+Space selects from the last picked row, the cursor staying where it is. A
      // chord, so it wins over type-to-edit; without the option Space still opens the editor.
      {
        id: "rowSelect.space",
        chord: { key: "space", shift: "any" as const },
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutToggleRowSelection"),
        when: () => !!core.options.rowSelection && core.options.rowSelectionOnClick
          && utilityActivation(col => !col.isLeadingUtilityColumn())(),
        run: (e: KeyboardEvent) => {
          core.dispatch({
            type: "rowSelectSet",
            viewIdx: activeCell()!.row,
            mode: e.shiftKey ? "range" : "toggle",
            preserveFocus: true,
            reason: "keyboard",
          });
        },
      },

      // F2 / Enter — begin editing the focused cell. (Core no-ops if the column isn't editable.)
      // A modified Enter (Ctrl+Enter, Shift+Enter) has no editing meaning and is left for the page.
      ...["f2", "enter"].map(key => ({
        id: `editStart.${key}`,
        chord: key,
        scope: "bodyCursor" as const,
        label: core.getLocaleText("shortcutEditCell"),
        // Disabled by suppressKeyboardEdit, which declines the chord rather than consuming it.
        when: () => !core.options.suppressKeyboardEdit,
        run: (): boolean | void => {
          const cell = this.activeCellRef();
          if (!cell) return false;
          core.dispatch({ type: "editStart", cell, source: "keyboard" });
        },
      })),

      {
        id: "selectAll",
        chord: "mod+a",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutSelectAllCells"),
        run: () => core.dispatch({ type: "selectAll" }),
      },
      // `command` ties each binding to the body-menu item that performs the same action, so the
      // menu renders the chord beside the item and the two cannot drift.
      {
        id: "copy",
        chord: "mod+c",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutCopy"),
        command: "body.copy",
        run: () => this.params.clipboard().copy(),
      },
      {
        id: "cut",
        chord: "mod+x",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutCut"),
        command: "body.cut",
        run: () => this.params.clipboard().cut(),
      },
      {
        id: "paste",
        chord: "mod+v",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutPaste"),
        command: "body.paste",
        // Leave the key to the browser so it fires a `paste` event at the root, which carries the
        // clipboard text without the async-clipboard permission; the clipboard renderer falls
        // back to readText when no event arrives.
        preventDefault: false,
        run: () => this.params.clipboard().pasteFromShortcut(),
      },
      // Fill down / right: the spreadsheet chords for copying the selection's first row / column
      // across it. Declined while the fill handle is off (or that axis is), so the browser keeps
      // its own meaning for the key.
      // Move the active row (or the selected rows, with rowDragMultiRow) one row up / down: the
      // keyboard route for row drag. Declined without a ColDef.rowDrag column or on a row that
      // cannot be dragged. Up and down are not mirrored under RTL.
      ...([["moveRowUp", "alt+arrowup", -1], ["moveRowDown", "alt+arrowdown", 1]] as const).map(
        ([id, chord, delta]): KeyboardBinding => ({
          id,
          chord,
          scope: "bodyCursor",
          label: core.getLocaleText(id === "moveRowUp" ? "shortcutMoveRowUp" : "shortcutMoveRowDown"),
          when: () => !!this.params.rowDrag?.().hasKeyboardMove(),
          run: () => {
            const handled = this.params.rowDrag!().moveActiveRow(delta);
            if (!handled) return false;
            const active = core.getActiveCell();
            if (active) this.params.ensureCellVisible(active.row, active.colIdx, active.rowPinned);
          },
        }),
      ),
      {
        id: "fillDown",
        chord: "mod+d",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutFillDown"),
        command: "body.fillDown",
        when: () => this.params.fill().options()?.direction !== "x" && this.params.fill().isEnabled(),
        // The controller reports a count for the API; a binding's run() answers boolean | void.
        run: () => { this.params.fill().fillDown(); },
      },
      {
        id: "fillRight",
        chord: "mod+r",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutFillRight"),
        command: "body.fillRight",
        when: () => this.params.fill().options()?.direction !== "y" && this.params.fill().isEnabled(),
        run: () => { this.params.fill().fillRight(); },
      },
      {
        id: "undo",
        chord: "mod+z",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutUndo"),
        run: () => core.dispatch({ type: "undo" }),
      },
      // Shift is the redo modifier, so the two Z chords are separate bindings rather than one that
      // reads Shift; Ctrl+Y is the Windows alias.
      ...["mod+shift+z", "mod+y"].map((chord, index) => ({
        id: `redo.${index}`,
        chord,
        scope: "bodyCursor" as const,
        label: core.getLocaleText("shortcutRedo"),
        run: () => core.dispatch({ type: "redo" }),
      })),

      // Clear the editable cells in the current selection. Bare only: Shift and Ctrl carry
      // OS-level delete meanings that the grid has no business claiming.
      ...["delete", "backspace"].map(key => ({
        id: `clearContents.${key}`,
        chord: key,
        scope: "bodyCursor" as const,
        label: core.getLocaleText("shortcutClearCells"),
        run: () => this.params.clipboard().clearContents(),
      })),

      // Home / End — horizontal edge; with Ctrl/Cmd — jump to a grid corner. Both modifiers are
      // read below; Alt is not, so Alt+Home stays the browser's.
      ...(["home", "end"] as const).map(key => ({
        id: `edge.${key}`,
        chord: { key, mod: "any" as const, shift: "any" as const },
        scope: "bodyCursor" as const,
        label: key === "home" ? "Row start / grid start" : "Row end / grid end",
        run: (e: KeyboardEvent) => {
          if (hasMod(e)) {
            core.dispatch({
              type: "navigateCorner",
              corner: key === "home" ? "topLeft" : "bottomRight",
              extend: extend(e),
            });
            return;
          }
          core.dispatch({
            type: "navigate",
            dir: key === "home" ? "left" : "right",
            extend: extend(e),
            jump: "edge",
          });
        },
      })),

      // PageUp / PageDown — move by one viewport of rows. Shift extends; Mod has no meaning here and
      // is left to the browser, where Ctrl+PageUp/PageDown switches tabs.
      ...(["pageup", "pagedown"] as const).map(key => ({
        id: `page.${key}`,
        chord: { key, shift: "any" as const },
        scope: "bodyCursor" as const,
        label: key === "pageup" ? "Page up" : "Page down",
        run: (e: KeyboardEvent) => core.dispatch({
          type: "navigate",
          dir: key === "pageup" ? "up" : "down",
          extend: extend(e),
          jump: "page",
          pageRows: this.params.viewportRows(),
        }),
      })),

      // The application's say on Tab outside an editor (`tabToNextCell`). Declines unless it names a
      // cell, so by default Tab goes on to leave the grid.
      {
        id: "tabToNextCell",
        chord: { key: "tab", shift: "any" as const },
        scope: "bodyCursor" as const,
        unlisted: true,
        when: () => core.options.tabToNextCell != null,
        run: (e: KeyboardEvent): boolean => {
          const previousCell = core.getActiveCellRef();
          if (!previousCell) return false;
          const target = core.options.tabToNextCell!({
            previousCell,
            nextCell: core.getNextTabCell(previousCell, e.shiftKey, false),
            backwards: e.shiftKey,
            editing: false,
          });
          return target ? core.focusCellRef(target) : false;
        },
      },

      // The application's say on plain arrows (`navigateToNextCell`), ahead of the header and
      // navigation bindings below; `undefined` hands the key on to them.
      ...(["up", "down", "left", "right"] as const).map(direction => ({
        id: `navigateToNextCell.${direction}`,
        chord: `arrow${direction}`,
        scope: "bodyCursor" as const,
        unlisted: true,
        when: () => core.options.navigateToNextCell != null,
        run: (event: KeyboardEvent): boolean => {
          const previousCell = core.getActiveCellRef();
          if (!previousCell) return false;
          const target = core.options.navigateToNextCell!({
            previousCell,
            nextCell: core.getAdjacentCell(previousCell, mirrorHorizontal(direction, rtl())),
            direction,
            event,
          });
          if (target === undefined) return false;
          if (target) core.focusCellRef(target);
          return true;
        },
      })),

      // ArrowUp off the top row moves to the column header, row 0 of the grid. Not while extending a
      // range: Shift+ArrowUp is a selection gesture and the header holds nothing selectable. Declines
      // when there is no header to enter, handing the key to the navigation binding below.
      {
        id: "enterHeader",
        chord: "arrowup",
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutMoveToHeader"),
        run: (): boolean | void => {
          if (!core.tryEnterHeaderFromTop()) return false;
        },
      },

      // Arrow navigation. Mod jumps a block, Shift extends a range; Alt belongs to the browser.
      // ArrowLeft/ArrowRight move towards the visual left/right, so in RTL ArrowLeft steps to the
      // NEXT column; the model's "left"/"right" are previous/next, hence the mirror.
      ...(Object.entries({
        arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right",
      } as const)).map(([key, dir]) => ({
        id: `navigate.${key}`,
        chord: { key, mod: "any" as const, shift: "any" as const },
        scope: "bodyCursor" as const,
        label: core.getLocaleText(({ up: "shortcutMoveUp", down: "shortcutMoveDown", left: "shortcutMoveLeft", right: "shortcutMoveRight" } as const)[dir]),
        run: (e: KeyboardEvent) => core.dispatch({
          type: "navigate",
          dir: mirrorHorizontal(dir, rtl()),
          extend: extend(e),
          jump: hasMod(e) ? "block" : undefined,
        }),
      })),

      // Edit-on-typing: a printable character on the focused cell opens the editor seeded with that
      // character. A pattern rather than a chord, so every literal chord above wins over it.
      {
        id: "typeToEdit",
        pattern: (e: KeyboardEvent) => !hasMod(e) && !e.altKey && isPrintableKey(e.key),
        scope: "bodyCursor",
        label: core.getLocaleText("shortcutTypeToEdit"),
        when: () => !core.options.suppressKeyboardEdit && !core.options.suppressTypeToEdit,
        run: (e: KeyboardEvent): boolean | void => {
          const cell = this.activeCellRef();
          if (!cell) return false;
          core.dispatch({ type: "editStart", cell, source: "keyboard", charPress: e.key });
        },
      },
    ];
  }

  onCellMouseDown(e: MouseEvent) {
    if (e.button !== 0) return;

    // A row-drag grip starts a row drag, not a selection (and keeps the text from being selected).
    const rowDrag = this.params.rowDrag?.();
    if (rowDrag?.isHandleTarget(e.target)) {
      e.preventDefault();
      if (rowDrag.beginPress(e.target, e.clientX, e.clientY)) return;
    }

    // The fill handle sits inside the selection's corner cell: pressing it starts a fill drag, not
    // a new selection, and the cell under it keeps its place as the range's corner.
    if (this.params.fill().isHandleTarget(e.target)) {
      e.preventDefault();
      if (this.params.fill().beginDrag()) this.params.root.focus();
      return;
    }

    // Clicking a group row's expand/collapse chevron toggles that group and consumes the event so
    // it doesn't also start a cell-range selection.
    const toggle = (e.target as HTMLElement | null)?.closest(".pte-group-toggle") as HTMLElement | null;
    if (toggle && this.params.root.contains(toggle)) {
      const rowEl = toggle.closest(".pte-row") as HTMLElement | null;
      const cellEl = toggle.closest(".pte-cell") as HTMLElement | null;
      const groupId = toggle.getAttribute("data-group-id")
        ?? rowEl?.getAttribute("data-group-id");
      if (groupId) {
        e.preventDefault();
        this.params.core.dispatch({ type: "groupToggleExpand", groupId, source: "user" });
        // The chevron consumes mousedown so it does not start a drag/range gesture. For tree data,
        // still make its hierarchy cell the active keyboard target after the synchronous reflow;
        // otherwise the subsequent mode-toggle / hierarchy keys are sent outside the grid or act
        // on a previously-focused cell. Only while cell selection is on: with it off there is no
        // body cursor for the seed to serve, and the toggle must not conjure one.
        if (this.params.core.options.cellSelection === true
          && (this.params.core.options.treeData || rowEl?.dataset.rowPinned) && rowEl && cellEl) {
          const viewIdx = Number(rowEl.getAttribute("data-view-idx"));
          const colIdx = Number(cellEl.dataset.colIdx);
          if (Number.isFinite(viewIdx) && Number.isFinite(colIdx)) {
            this.params.core.dispatch({
              type: "focusSet",
              viewIdx,
              colIdx,
              rowPinned: rowEl.dataset.rowPinned === "top" || rowEl.dataset.rowPinned === "bottom"
                ? rowEl.dataset.rowPinned
                : undefined,
              reason: "mouse",
            });
          }
        }
        this.params.root.focus();
        return;
      }
    }

    // Checkbox cell: always additive — click toggles just this row, Shift+click selects a range
    // from the row anchor. Never clears the rest of the selection (that's the checkbox contract).
    const checkboxCell = (e.target as HTMLElement | null)?.closest(".pte-checkbox-cell") as HTMLDivElement | null;
    if (checkboxCell && this.params.root.contains(checkboxCell) && this.params.core.options.rowSelection) {
      const rowEl = checkboxCell.closest(".pte-row") as HTMLDivElement | null;
      const viewIdx = rowEl ? Number(rowEl.getAttribute("data-view-idx")) : NaN;
      if (!Number.isFinite(viewIdx)) return;
      e.preventDefault();
      this.params.core.dispatch({
        type: "rowSelectSet",
        viewIdx,
        mode: e.shiftKey ? "rangeAdd" : "toggle",
      });
      return;
    }

    const rowNumberCell = (e.target as HTMLElement | null)?.closest(".pte-row-number-cell") as HTMLDivElement | null;
    if (rowNumberCell && this.params.root.contains(rowNumberCell)) {
      // With row selection disabled the gutter is display-only: do not reinterpret its click as an
      // empty-body click and clear an unrelated cell/range selection.
      if (!this.params.core.options.rowSelection) return;
      const rowEl = rowNumberCell.closest(".pte-row") as HTMLDivElement | null;
      const viewIdx = rowEl ? Number(rowEl.getAttribute("data-view-idx")) : NaN;
      const colIdx = Number(rowNumberCell.dataset.colIdx);
      if (!Number.isFinite(viewIdx) || !Number.isFinite(colIdx) || rowEl?.dataset.rowPinned) return;
      e.preventDefault();
      const mode: "replace" | "toggle" | "range" = e.shiftKey
        ? "range"
        : (e.ctrlKey || e.metaKey)
          ? "toggle"
          : "replace";
      this.params.core.dispatch({ type: "focusSet", viewIdx, colIdx, reason: "mouse" });
      const focused = this.params.core.getActiveCell()?.row === viewIdx
        && this.params.core.getActiveCell()?.colIdx === colIdx;
      if (focused) {
        this.params.core.dispatch({ type: "rowSelectSet", viewIdx, mode, preserveFocus: true });
        this.params.root.focus();
      }
      return;
    }

    const rowClick = this.selectRowFromClick(e);

    // Grid cell selection is only active when cellSelection === true. When it is false ("inert") or
    // "text" (native browser text selection), clicks neither select nor focus a cell — and we return
    // BEFORE preventDefault so the browser's own text selection can start in "text" mode. An
    // empty-space click can still clear an existing selection (e.g. one set via the API).
    if (this.params.core.options.cellSelection !== true) {
      if (!rowClick && !this.getCellLocation(e.target)) this.clearSelectionFromEmptyBody();
      return;
    }

    const location = this.getCellLocation(e.target);
    if (!location) {
      if (rowClick) {
        e.preventDefault();
        this.params.root.focus();
      } else {
        this.clearSelectionFromEmptyBody();
      }
      return;
    }
    e.preventDefault();
    // A modified click is about the rows alone: no range drag, no editor.
    if (rowClick && (e.shiftKey || hasMod(e))) {
      this.params.root.focus();
      return;
    }
    // Only arm drag-to-extend when range selection is allowed. The "start" dispatch collapses the
    // selection to this single cell either way.
    this.isSelecting = this.params.core.options.rangeSelection;
    this.rowPressCell = rowClick ? { row: location.viewIdx, colIdx: location.colIdx } : null;
    if (!rowClick) {
      this.params.core.dispatch({
        type: "rangeSelectSet",
        viewIdx: location.viewIdx,
        colIdx: location.colIdx,
        rowPinned: location.rowPinned,
        mode: "start",
      });
    }
    this.params.root.focus();

    // Single-click editing: the same click that selects the cell also opens the editor. Core no-ops
    // for non-editable columns / group rows, so this is safe to always dispatch when enabled.
    // An editable boolean checkbox, a link or an editable rating star handles its own click;
    // opening the editor would replace it before the click lands.
    if (this.params.core.options.editTrigger === "singleClick" && !isInteractiveCellTarget(e.target)) {
      const cell = this.cellRefFromLocation(location.viewIdx, location.colIdx, location.rowPinned);
      if (cell) this.params.core.dispatch({ type: "editStart", cell, source: "mouse" });
    }
  }

  /**
   * `rowSelection.enableClickSelection`: a press on any cell of a body row selects the row — alone,
   * toggled with Ctrl/Cmd, or as a range with Shift — and leaves the cell cursor on the pressed cell
   * when cell selection is on. Returns whether the press was handled as a row gesture; false means
   * it goes on as an ordinary cell press (option off, a pinned band, a row that cannot be selected).
   */
  private selectRowFromClick(e: MouseEvent): boolean {
    const core = this.params.core;
    if (!core.options.rowSelection || !core.options.rowSelectionOnClick) return false;
    const target = e.target as HTMLElement | null;
    const rowEl = target?.closest(".pte-cell")?.closest(".pte-row") as HTMLElement | null | undefined;
    if (!rowEl || !this.params.root.contains(rowEl) || rowEl.dataset.rowPinned) return false;
    const viewIdx = Number(rowEl.getAttribute("data-view-idx"));
    if (!Number.isFinite(viewIdx)) return false;

    const location = core.options.cellSelection === true ? this.getCellLocation(target) : null;
    const modified = e.shiftKey || hasMod(e);
    // A link, a rating star or a boolean box acts on its own click, and a modified click on a row
    // that cannot be selected has nothing to add: both move the cursor and keep the selected rows.
    const interactive = isInteractiveCellTarget(target);
    if (interactive || !core.isRowSelectableAtViewIndex(viewIdx)) {
      if (!interactive && !modified) return false;
      if (location) core.dispatch({ type: "focusSet", ...location, reason: "mouse" });
      return true;
    }
    // Without cell selection the press keeps its default action (text selection), except that
    // Shift would stretch the browser's text selection over the rows.
    if (e.shiftKey) e.preventDefault();
    core.dispatch({
      type: "rowSelectSet",
      viewIdx,
      mode: e.shiftKey && core.options.rowSelectionMode !== "single" ? "range" : hasMod(e) ? "toggle" : "set",
      focus: location ? { row: location.viewIdx, colIdx: location.colIdx } : undefined,
    });
    return true;
  }

  /** Empty-body clicks retain checkbox-owned row selection. Row-number selection keeps its legacy
   * clear-on-empty behavior, as do cell/range/column selections and API-owned rows when the
   * checkbox column is not enabled. */
  private clearSelectionFromEmptyBody() {
    if (!this.params.core.options.clearSelectionOnBodyClick) return;
    if (
      this.params.core.options.rowSelectionCheckboxes
      && this.params.core.hasRowSelection()
    ) return;
    this.params.core.dispatch({ type: "selectionClear", what: "all" });
  }

  /**
   * Body double-click → the fill handle's fill-to-adjacent-block, or (editTrigger "doubleClick") an
   * inline edit; when neither consumed the gesture, emit rowDoubleClicked and, on a real data cell,
   * cellDoubleClicked. The target is resolved before any cellSelection gate so read-only grids still
   * get the events.
   */
  onCellDoubleClick(e: MouseEvent) {
    if (e.button !== 0) return;
    const cellSelection = this.params.core.options.cellSelection === true;
    // A double-click on the fill handle fills down to the end of the data beside the selection; it
    // is not a request to edit the corner cell.
    if (cellSelection && this.params.fill().isHandleTarget(e.target)) {
      e.preventDefault();
      this.params.fill().fillToAdjacentBlock(e);
      return;
    }
    const target = this.resolveClickTarget(e);
    if (cellSelection && this.params.core.options.editTrigger === "doubleClick") {
      const location = this.getCellLocation(e.target);
      const cell = location && this.cellRefFromLocation(location.viewIdx, location.colIdx, location.rowPinned);
      if (cell) {
        e.preventDefault();
        this.params.core.dispatch({ type: "editStart", cell, source: "mouse" });
        // The core alone decides per-cell editability, so "did the editor open here" is the test
        // for whether the gesture was consumed. The emitted ref carries the public colId, the
        // dispatched one the instance id.
        const editing = this.params.core.getEditingCell();
        const col = this.params.leafColumns()[location.colIdx];
        if (editing && editing.rowId === cell.rowId && editing.colId === col?.colId) return;
      }
    }
    if (!target) return;
    const { cell, ...row } = target;
    this.params.core.emit("rowDoubleClicked", { ...row, event: e });
    if (cell) this.params.core.emit("cellDoubleClicked", { ...row, ...cell, event: e });
  }

  // Resolve a view-index/leaf-index cell position to a stable { rowId, colId } reference.
  private cellRefFromLocation(
    viewIdx: number,
    colIdx: number,
    rowPinned?: "top" | "bottom",
  ): CellRef | null {
    const rowId = rowPinned
      ? this.params.core.getDisplayedPinnedRow(rowPinned, viewIdx)?.id ?? null
      : this.params.core.getRowIdAtViewIndex(viewIdx);
    const col = this.params.leafColumns()[colIdx];
    if (!rowId || !col) return null;
    return { rowId, colId: col.instanceID, rowPinned };
  }

  private activeCellRef(): CellRef | null {
    const active = this.params.core.getActiveCell();
    if (!active) return null;
    return this.cellRefFromLocation(active.row, active.colIdx, active.rowPinned);
  }

  onCellMouseMove(e: MouseEvent) {
    const rowDrag = this.params.rowDrag?.();
    if (rowDrag?.isActive()) {
      rowDrag.move(e.clientX, e.clientY);
      return;
    }
    if (this.params.fill().isDragging()) {
      this.trackDragPointer(e);
      this.params.fill().updateDrag(this.dragLocation(e));
      return;
    }
    if (!this.isSelecting) return;
    this.trackDragPointer(e);
    this.extendRangeTo(this.dragLocation(e));
  }

  // The cell a drag move is over: the event's own cell, or — with the pointer outside every cell
  // (past the body's edge, over a gutter) — the cell at the clamped pointer position, so the range
  // or fill keeps following it to the edge while the auto-scroll brings more cells in.
  private dragLocation(e: MouseEvent): ReturnType<SelectionRenderer["getCellLocation"]> {
    return this.getCellLocation(e.target) ?? this.locationAtPoint(e.clientX, e.clientY);
  }

  onCellMouseUp(e: MouseEvent) {
    const rowDrag = this.params.rowDrag?.();
    if (rowDrag?.isActive()) {
      rowDrag.release();
      return;
    }
    if (this.params.fill().isDragging()) {
      this.endDragPointer();
      this.params.fill().endDrag(e);
      return;
    }
    if (!this.isSelecting) return;
    this.endDragPointer();
    this.isSelecting = false;
    this.rowPressCell = null;
  }

  /**
   * Body click → emit rowClicked (for any body row, including group rows) and, when the click landed
   * on a real data cell, cellClicked. These are notification-only events (they don't drive
   * selection, which happens on mousedown); consumers subscribe via api.on or the onRowClicked /
   * onCellClicked options. Fires regardless of cellSelection mode so plain-table / read-only grids
   * still get click callbacks.
   */
  onCellClick(e: MouseEvent) {
    if (e.button !== 0) return;
    const target = this.resolveClickTarget(e);
    if (!target) return;
    const { cell, ...row } = target;
    this.params.core.emit("rowClicked", { ...row, event: e });
    if (cell) this.params.core.emit("cellClicked", { ...row, ...cell, event: e });
  }

  // The row (and, when the pointer is on a real data cell, the cell) a click or double-click landed
  // on, shaped as the event payload minus `event`. `cell` is absent for the row-number / checkbox
  // utility cells.
  private resolveClickTarget(e: MouseEvent): ClickTarget | null {
    const rowEl = (e.target as HTMLElement | null)?.closest(".pte-row") as HTMLDivElement | null;
    if (!rowEl || !this.params.root.contains(rowEl)) return null;
    const viewIdx = Number(rowEl.getAttribute("data-view-idx"));
    if (!Number.isFinite(viewIdx)) return null;
    const rowPinned = rowEl.dataset.rowPinned === "top" || rowEl.dataset.rowPinned === "bottom"
      ? rowEl.dataset.rowPinned
      : undefined;
    const pinnedNode = rowPinned
      ? this.params.core.getDisplayedPinnedRow(rowPinned, viewIdx)
      : null;
    const rowId = pinnedNode?.id ?? this.params.core.getRowIdAtViewIndex(viewIdx);
    if (!rowId) return null;
    const rowNode = pinnedNode ?? this.params.core.getRowModel().getRowNode(rowId);
    const isGroup = !!rowNode?.isGroup;
    const target: ClickTarget = { rowId, viewIdx, data: rowNode?.data, isGroup, node: rowNode };

    const cell = (e.target as HTMLElement | null)?.closest(".pte-cell") as HTMLDivElement | null;
    if (!cell || cell.classList.contains("pte-row-number-cell") || cell.classList.contains("pte-checkbox-cell")) {
      return target;
    }
    const colIdx = Number(cell.dataset.colIdx);
    if (!Number.isFinite(colIdx)) return target;
    const col = this.params.leafColumns()[colIdx];
    if (!col) return target;
    const value = !rowNode
      ? undefined
      : this.params.core.getNodeCellValue(col, rowNode);
    target.cell = { colId: col.colId, colInstanceId: col.instanceID, colIdx, value };
    return target;
  }
}

type ClickTarget = Omit<GridEventRowClickedParams, "event"> & {
  cell?: Pick<GridEventCellClickedParams, "colId" | "colInstanceId" | "colIdx" | "value">;
};

// A KeyboardEvent.key that represents a single printable character (letters, digits, punctuation,
// space). Named keys like "Enter", "Tab", "ArrowUp" are multi-character, so length === 1 excludes
// them; space (" ") is treated as printable so it can seed/replace a cell value.
function isPrintableKey(key: string): boolean {
  return key.length === 1;
}

/**
 * Paint a checkbox cell's subtree tri-state (groupSelectsChildren): the box's dash for a partial
 * subtree and `aria-checked` on the cell (true / mixed / false). A row checked as itself (`state`
 * null) clears both — pool cells are recycled across row kinds. The tick itself is the cell's
 * `selected` class, set by the caller. Shared with the sticky mirrors, which paint the same cell.
 */
export function paintSubtreeCheckbox(cell: HTMLElement, state: SubtreeSelectionState | null): void {
  cell.querySelector(".pte-checkbox")?.classList.toggle("pte-checkbox-indeterminate", state === "some");
  const checked = state === "all" ? "true" : state === "some" ? "mixed" : state ? "false" : null;
  if (checked == null) {
    if (cell.hasAttribute("aria-checked")) cell.removeAttribute("aria-checked");
    return;
  }
  if (cell.getAttribute("aria-checked") !== checked) cell.setAttribute("aria-checked", checked);
  // The cell renderer paints the disabled gate from the app predicate on the row itself; a
  // subtree checkbox is disabled only when nothing under it is selectable, so it wins here.
  const disabled = state === "empty";
  cell.classList.toggle("pte-checkbox-cell-disabled", disabled);
  if (disabled) cell.setAttribute("aria-disabled", "true");
  else cell.removeAttribute("aria-disabled");
}
