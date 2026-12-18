import type { Column } from "../../column/column";
import type { GridEventRowDragCancelParams, RowDragTarget } from "../../events/events";
import type { IGridCore, GridId } from "../../interfaces/iGridCore";
import { pluralLocaleText } from "../../interfaces/locale";
import { DragAutoScroller } from "../interaction/dragAutoScroll";
import { portalOutOfRoot } from "../floating/portal";

export const ROW_DRAG_HANDLE_CLASS = "pte-row-drag-handle";
const ROW_DRAG_CELL_CLASS = "pte-cell-row-drag";

/** Pointer travel before a press on the grip becomes a drag (a click on it does nothing). */
const DRAG_SLOP_PX = 4;

/**
 * Put the row-drag grip at the start of `cell`, or take it away. Cell content is replaced on every
 * paint (`textContent` / `replaceChildren`), so the body cell renderer calls this after each one.
 * The grip is decorative to assistive technology: the keyboard route is Alt+Arrow Up/Down.
 */
export function syncRowDragHandle(cell: HTMLElement, show: boolean, title: string): void {
  const first = cell.firstElementChild;
  const existing = first?.classList.contains(ROW_DRAG_HANDLE_CLASS) ? first as HTMLElement : null;
  if (show) {
    if (!existing) {
      const handle = document.createElement("span");
      handle.className = `${ROW_DRAG_HANDLE_CLASS} icon-grip`;
      handle.setAttribute("aria-hidden", "true");
      handle.title = title;
      cell.insertBefore(handle, cell.firstChild);
    } else if (existing.title !== title) {
      existing.title = title;
    }
  } else {
    existing?.remove();
  }
  if (cell.classList.contains(ROW_DRAG_CELL_CLASS) !== show) cell.classList.toggle(ROW_DRAG_CELL_CLASS, show);
}

interface RowDragControllerParams {
  core: IGridCore;
  root: HTMLElement;
  /** The body's vertical scroller. */
  body: () => HTMLElement;
  /** The positioned frame around the body that carries overlays; the drop line lives here. */
  bodyFrame: () => HTMLElement;
  leafColumns: () => Column[];
  announce: (message: string) => void;
}

interface Press {
  rowId: GridId;
  /** The column whose grip was pressed; its value labels the ghost. */
  col: Column | undefined;
  startX: number;
  startY: number;
}

interface Drag {
  rowIds: GridId[];
  target: RowDragTarget | null;
  allowed: boolean;
  clientX: number;
  clientY: number;
}

/**
 * The row drag gesture: press a row's grip (`ColDef.rowDrag`), move past a few pixels, and the
 * rows (`core.getRowDragRowIds`) follow the pointer as a ghost while a line between rows shows
 * where they would land. Release drops them through `core.dropRows` (which moves them when
 * `rowDragManaged`), Escape or a release over nothing cancels. The body scrolls while the pointer
 * is near its top or bottom edge.
 *
 * The drop target is read from the DOM under the pointer, so row heights, compacted pinned rows
 * and the sticky overlay need no geometry of their own: a body row resolves through its view
 * index, a sticky mirror through its row id, a pinned band row is not a target.
 */
export class RowDragController {
  private press: Press | null = null;
  private drag: Drag | null = null;
  private ghost: HTMLDivElement | null = null;
  private ghostIcon: HTMLSpanElement | null = null;
  private unlinkGhost: (() => void) | null = null;
  private indicator: HTMLDivElement | null = null;
  private readonly autoScroll: DragAutoScroller;

  constructor(private readonly params: RowDragControllerParams) {
    this.autoScroll = new DragAutoScroller(params.body, () => this.retarget());
  }

  /** Whether `target` is (inside) a row-drag grip of a body row. */
  isHandleTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    const handle = target.closest(`.${ROW_DRAG_HANDLE_CLASS}`);
    return !!handle && this.params.root.contains(handle) && !handle.closest(".pte-pinned-row");
  }

  /** A press is held on a grip, or a drag is under way: pointer moves and the release are ours. */
  isActive(): boolean {
    return this.press !== null || this.drag !== null;
  }

  isDragging(): boolean {
    return this.drag !== null;
  }

  /** Pointer down on a grip. Returns whether the press was taken (the row may be dragged). */
  beginPress(target: EventTarget | null, clientX: number, clientY: number): boolean {
    this.cancel("interrupted");
    if (!(target instanceof Element)) return false;
    const rowEl = target.closest(".pte-row") as HTMLElement | null;
    const cellEl = target.closest(".pte-cell") as HTMLElement | null;
    if (!rowEl || rowEl.closest(".pte-pinned-row")) return false;
    const viewIdx = Number(rowEl.getAttribute("data-view-idx"));
    if (!Number.isFinite(viewIdx)) return false;
    const { core } = this.params;
    const rowId = core.getRowIdAtViewIndex(viewIdx);
    const node = rowId != null ? core.getRowModel().getRowNode(rowId) : undefined;
    if (rowId == null || !node || !core.isRowDraggable(node)) return false;
    const colIdx = Number(cellEl?.dataset.colIdx);
    const col = Number.isFinite(colIdx) ? this.params.leafColumns()[colIdx] : undefined;
    this.press = { rowId, col, startX: clientX, startY: clientY };
    document.addEventListener("keydown", this.onDocumentKeyDown, true);
    return true;
  }

  /** The pointer moved (anywhere on the page) while a press or drag is held. */
  move(clientX: number, clientY: number): void {
    if (this.press && !this.drag) {
      const dx = clientX - this.press.startX;
      const dy = clientY - this.press.startY;
      if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
      this.start(clientX, clientY);
    }
    const drag = this.drag;
    if (!drag) return;
    drag.clientX = clientX;
    drag.clientY = clientY;
    this.positionGhost();
    this.autoScroll.update(clientY);
    this.retarget();
  }

  /** The pointer was released: drop on the current target, or cancel when there is none. */
  release(): void {
    const drag = this.drag;
    if (!drag) {
      this.teardown();
      return;
    }
    // The last move may predate a scroll the auto-scroll or the wheel made: re-read the target.
    this.retarget();
    const target = drag.allowed ? drag.target : null;
    if (!target) {
      this.finish("noTarget");
      return;
    }
    const { core } = this.params;
    this.teardown();
    const ev = core.dropRows(drag.rowIds, target, "pointer");
    if (!ev) {
      core.emit("rowDragCancel", { rowIds: drag.rowIds, reason: "noTarget" });
      return;
    }
    if (ev.movedRowIds.length > 0) this.announceMove(ev.movedRowIds);
  }

  /** Abandon a press or drag without dropping (Escape, pointercancel, options, destroy). */
  cancel(reason: GridEventRowDragCancelParams["reason"] = "interrupted"): void {
    if (this.drag) this.finish(reason);
    else this.teardown();
  }

  destroy(): void {
    this.cancel("interrupted");
  }

  // ---------------- keyboard ----------------

  /** Whether the keyboard move applies at all: some displayed column paints grips (`ColDef.rowDrag`). */
  hasKeyboardMove(): boolean {
    return this.params.leafColumns().some(col => col.hasRowDrag());
  }

  /**
   * Alt+Arrow Up/Down: move the active cell's row (with `rowDragMultiRow`, every selected row when
   * it is selected) one row up or down, through the same drop as a drag — so `rowDragEnd` fires
   * with `source: "keyboard"` and a managed grid moves the rows. Returns false when the active row
   * cannot be moved (the key then keeps its other meanings); true once the key is handled, even at
   * the top or bottom where there is nowhere to go.
   */
  moveActiveRow(delta: -1 | 1): boolean {
    if (this.isActive()) return true;
    const { core } = this.params;
    const active = core.getActiveCell();
    if (!active || active.rowPinned) return false;
    const rowId = core.getRowIdAtViewIndex(active.row);
    const node = rowId != null ? core.getRowModel().getRowNode(rowId) : undefined;
    if (rowId == null || !node || !core.isRowDraggable(node)) return false;
    if (!this.params.leafColumns().some(col => col.showsRowDragHandle(node))) return false;

    const rowIds = core.getRowDragRowIds(rowId);
    const order: GridId[] = [];
    core.getRowModel().forEachNodeAfterFilterAndSort(n => order.push(n.id));
    const dragged = new Set(rowIds);
    const positions = order.flatMap((id, i) => (dragged.has(id) ? [i] : []));
    if (positions.length === 0) return false;
    const neighbour = delta < 0 ? positions[0] - 1 : positions[positions.length - 1] + 1;
    if (neighbour < 0 || neighbour >= order.length) return true;
    const ev = core.dropRows(rowIds, {
      overRowId: order[neighbour],
      position: delta < 0 ? "before" : "after",
    }, "keyboard");
    if (!ev) {
      this.params.announce(core.getLocaleText("rowMoveNotAllowed"));
      return true;
    }
    if (ev.movedRowIds.length > 0) this.announceMove(ev.movedRowIds);
    return true;
  }

  /** Announce where a move put the rows ("Moved to row 4 of 20"). */
  announceMove(movedRowIds: readonly GridId[]): void {
    const { core } = this.params;
    const model = core.getRowModel();
    const first = movedRowIds[0];
    const full = model.getViewIndexInFullView?.(String(first));
    if (full == null) return;
    this.params.announce(pluralLocaleText(core.getLocaleText.bind(core), "rowsMoved", movedRowIds.length, {
      row: full + 1,
      total: model.getViewTotalCount(),
    }));
  }

  // ---------------- internals ----------------

  private start(clientX: number, clientY: number): void {
    const press = this.press!;
    const { core } = this.params;
    const rowIds = core.getRowDragRowIds(press.rowId);
    this.drag = { rowIds, target: null, allowed: false, clientX, clientY };
    this.params.root.classList.add("pte-row-dragging");
    this.params.body().addEventListener("scroll", this.onBodyScroll);
    this.buildGhost(rowIds, press);
    const indicator = document.createElement("div");
    indicator.className = "pte-row-drop-indicator";
    this.params.bodyFrame().appendChild(indicator);
    this.indicator = indicator;
    core.emit("rowDragStart", { rowIds: rowIds.slice(), rowId: press.rowId });
  }

  private buildGhost(rowIds: GridId[], press: Press): void {
    const { core } = this.params;
    const ghost = document.createElement("div");
    ghost.className = "pte-row-drag-ghost";
    const icon = document.createElement("span");
    icon.className = "pte-row-drag-ghost-icon icon-drag";
    const label = document.createElement("span");
    label.className = "pte-row-drag-ghost-label";
    if (rowIds.length > 1) {
      label.textContent = pluralLocaleText(core.getLocaleText.bind(core), "rowDragRows", rowIds.length);
    } else {
      label.textContent = this.rowLabel(press);
    }
    ghost.append(icon, label);
    // Portaled out of the root (it follows the pointer across the page) but styled as if inside it,
    // like the column-drag ghost (floating/portal.ts).
    this.unlinkGhost = portalOutOfRoot(this.params.root, ghost);
    this.ghost = ghost;
    this.ghostIcon = icon;
    this.positionGhost();
  }

  /** The pressed row's text in the grip's column, else its first data column. */
  private rowLabel(press: Press): string {
    const node = this.params.core.getRowModel().getRowNode(press.rowId);
    if (!node) return "";
    const cols = [press.col, ...this.params.leafColumns()].filter((c): c is Column => !!c && !c.isInternal());
    for (const col of cols) {
      const text = col.formatValue(col.getValue(node), node);
      if (text !== "") return text;
    }
    return "";
  }

  private positionGhost(): void {
    if (!this.ghost || !this.drag) return;
    this.ghost.style.left = `${this.drag.clientX + 12}px`;
    this.ghost.style.top = `${this.drag.clientY + 12}px`;
  }

  /** Re-read the target under the last pointer position and repaint the line, ghost and cursor. */
  private retarget(): void {
    const drag = this.drag;
    if (!drag) return;
    const hit = this.hitTest(drag.clientX, drag.clientY);
    const target = hit?.target ?? null;
    const allowed = !!target && this.params.core.canDropRows(drag.rowIds, target);
    this.paintIndicator(allowed ? hit!.lineY : null);
    const changed = target?.overRowId !== drag.target?.overRowId
      || target?.position !== drag.target?.position
      || allowed !== drag.allowed;
    drag.target = target;
    drag.allowed = allowed;
    if (!changed) return;
    this.params.root.classList.toggle("pte-row-dragging-not-allowed", !allowed);
    if (this.ghostIcon) {
      this.ghostIcon.classList.toggle("icon-drag", allowed);
      this.ghostIcon.classList.toggle("icon-not-allowed", !allowed);
    }
    this.params.core.emit("rowDragMove", {
      rowIds: drag.rowIds.slice(),
      target: target ? { ...target } : null,
      allowed,
    });
  }

  /**
   * The drop target under (x, y), and the viewport Y of the line that shows it. Over the grid's
   * width the point is clamped into the body vertically (above or below it the auto-scroll runs and
   * the edge row is the target); beside the grid there is no target.
   */
  private hitTest(x: number, y: number): { target: RowDragTarget; lineY: number | null } | null {
    const { root, core } = this.params;
    const rootRect = root.getBoundingClientRect();
    if (x < rootRect.left || x > rootRect.right) return null;
    const body = this.params.body();
    const bodyRect = body.getBoundingClientRect();
    if (bodyRect.height <= 0) return null;
    const cx = clamp(x, bodyRect.left + 1, bodyRect.right - 2);
    const cy = clamp(y, bodyRect.top + 1, bodyRect.bottom - 2);
    const scope = root.getRootNode() as Document | ShadowRoot;
    const elements = typeof scope.elementsFromPoint === "function" ? scope.elementsFromPoint(cx, cy) : [];
    for (const el of elements) {
      if (!root.contains(el)) continue;
      const rowEl = el.closest(".pte-row") as HTMLElement | null;
      if (!rowEl || !root.contains(rowEl)) continue;
      const pinned = rowEl.closest(".pte-pinned-row") as HTMLElement | null;
      let rowId: GridId | null;
      if (pinned) {
        // A docked group row stands for its body row; an app-pinned band row is not a target.
        if (!pinned.classList.contains("pte-sticky-row")) return null;
        rowId = pinned.dataset.rowId ?? null;
      } else {
        const viewIdx = Number(rowEl.getAttribute("data-view-idx"));
        rowId = Number.isFinite(viewIdx) ? core.getRowIdAtViewIndex(viewIdx) : null;
      }
      if (rowId == null) return null;
      const rect = (pinned ?? rowEl).getBoundingClientRect();
      const position: RowDragTarget["position"] = cy < rect.top + rect.height / 2 ? "before" : "after";
      return { target: { overRowId: rowId, position }, lineY: position === "before" ? rect.top : rect.bottom };
    }
    // Below the last row (a short view): drop after it.
    return this.lastRowTarget();
  }

  private lastRowTarget(): { target: RowDragTarget; lineY: number | null } | null {
    const { core } = this.params;
    const count = core.getRowModel().getViewCount();
    if (count <= 0) return null;
    const rowId = core.getRowIdAtViewIndex(count - 1);
    if (rowId == null) return null;
    const rowEl = this.params.body().querySelector(`.pte-row[data-view-idx="${count - 1}"]`);
    const lineY = rowEl ? rowEl.getBoundingClientRect().bottom : null;
    return { target: { overRowId: rowId, position: "after" }, lineY };
  }

  private paintIndicator(lineY: number | null): void {
    const indicator = this.indicator;
    if (!indicator) return;
    if (lineY == null) {
      indicator.style.display = "none";
      return;
    }
    const frameRect = this.params.bodyFrame().getBoundingClientRect();
    const bodyRect = this.params.body().getBoundingClientRect();
    // Keep the line inside the visible body: a target row half scrolled out still shows its edge.
    const y = clamp(lineY, bodyRect.top, bodyRect.bottom) - frameRect.top;
    indicator.style.display = "block";
    indicator.style.transform = `translateY(${Math.round(y) - 1}px)`;
  }

  private finish(reason: GridEventRowDragCancelParams["reason"]): void {
    const rowIds = this.drag?.rowIds;
    this.teardown();
    if (rowIds) this.params.core.emit("rowDragCancel", { rowIds, reason });
  }

  private teardown(): void {
    this.press = null;
    const wasDragging = this.drag !== null;
    this.drag = null;
    document.removeEventListener("keydown", this.onDocumentKeyDown, true);
    if (!wasDragging) return;
    this.autoScroll.stop();
    this.params.body().removeEventListener("scroll", this.onBodyScroll);
    this.params.root.classList.remove("pte-row-dragging", "pte-row-dragging-not-allowed");
    this.unlinkGhost?.();
    this.unlinkGhost = null;
    this.ghost?.remove();
    this.ghost = null;
    this.ghostIcon = null;
    this.indicator?.remove();
    this.indicator = null;
  }

  private readonly onBodyScroll = () => this.retarget();

  private readonly onDocumentKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.isActive()) return;
    e.preventDefault();
    e.stopPropagation();
    this.cancel("escape");
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
