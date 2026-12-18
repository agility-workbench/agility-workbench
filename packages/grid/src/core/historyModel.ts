import { CellRef } from "../interfaces/selection";
import type { GridId } from "../interfaces/iGridCore";
import type { SortDir } from "../interfaces/sort";

/** A single cell mutation, keyed by stable rowId + colId so it survives sort/filter/scroll. */
export interface CellEdit {
  cell: CellRef;
  oldValue: unknown;
  newValue: unknown;
}

/** One sort-model entry as history keeps it: a public colId (resolved again on replay) + direction. */
export interface HistorySortItem {
  colId: string;
  dir: SortDir;
}

/**
 * One recorded change inside an undo entry. Each kind stores both sides, so the same step undoes
 * (to `before` / `oldValue`) and redoes (to `after` / `newValue`):
 * - `cell`: one stored value.
 * - `rowOrder`: the client-side store's complete row order (every row, filtered ones included).
 * - `sortModel`: the complete sort model, in priority order.
 */
export type HistoryStep =
  | ({ kind: "cell" } & CellEdit)
  | { kind: "rowOrder"; before: GridId[]; after: GridId[] }
  | { kind: "sortModel"; before: HistorySortItem[]; after: HistorySortItem[] };

/** Wrap a cell edit as a history step. */
export function cellStep(edit: CellEdit): HistoryStep {
  return { kind: "cell", cell: edit.cell, oldValue: edit.oldValue, newValue: edit.newValue };
}

/**
 * One undoable step: everything one user action changed. A single edit records one `cell` step,
 * a paste or cut many, a row move a `rowOrder` step (plus a `sortModel` step when the move cleared
 * the sort). Undo and redo apply the whole entry.
 */
export interface HistoryEntry {
  steps: HistoryStep[];
  /** How the step was produced. Informational — every label undoes identically. */
  label: "edit" | "paste" | "cut" | "clear" | "fill" | "api" | "group" | "rowMove";
}

/** Snapshot of the undo/redo stacks, for toolbar enablement and depth read-outs. */
export interface GridHistoryState {
  canUndo: boolean;
  canRedo: boolean;
  /** Number of steps that can still be undone. */
  undoDepth: number;
  /** Number of undone steps that can be redone. */
  redoDepth: number;
}

/**
 * Undo/redo stacks. Holds no grid state — the core records committed changes here (cell values,
 * row order, sort model; each with both sides) and asks it for the next entry to undo/redo. Applying the
 * entry (writing values, emitting events) is the core's job; this model is pure bookkeeping.
 *
 * Granularity is per commit action: one editCommit or one cellsCommit batch = one entry. Any new
 * commit clears the redo stack. The core can widen or drop that granularity around a scope
 * (`runInHistoryScope`) — coalescing many commits into one entry, or recording none — which is why
 * the core, not this model, decides what reaches `push`.
 */
export class HistoryModel {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  // Bounds memory; oldest entries are dropped past this.
  private limit: number;

  constructor(limit = 100) {
    this.limit = limit;
  }

  /**
   * Record a committed step and clear the redo stack. No-op for an entry with no steps, and a no-op
   * entirely when the limit is 0 (history disabled). Returns whether the stacks changed, so the
   * caller knows when to announce a `historyChanged`.
   */
  push(entry: HistoryEntry): boolean {
    if (this.limit <= 0 || entry.steps.length === 0) return false;
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    return true;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getState(): GridHistoryState {
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoDepth: this.undoStack.length,
      redoDepth: this.redoStack.length,
    };
  }

  /** Pop the next entry to undo, moving it onto the redo stack. Returns null when nothing to undo. */
  popUndo(): HistoryEntry | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push(entry);
    return entry;
  }

  /** Pop the next entry to redo, moving it back onto the undo stack. Returns null when nothing to redo. */
  popRedo(): HistoryEntry | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    return entry;
  }

  /** Drop both stacks. Returns whether anything was actually discarded. */
  clear(): boolean {
    if (this.undoStack.length === 0 && this.redoStack.length === 0) return false;
    this.undoStack = [];
    this.redoStack = [];
    return true;
  }
}
