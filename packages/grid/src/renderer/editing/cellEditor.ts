import { Column } from "../../column/column";
import { IRowNode } from "../../interfaces/iRowNode";
import type { IGridAPI } from "../../interfaces/iGridAPI";

// `TData` is the row type (default `any`); `row` is the edited row's node (data on `row.data`).
export interface ICellEditorParams<TData = any> {
  // Current (pre-edit) stored value of the cell.
  value: any;
  row: IRowNode<TData>;
  col: Column;
  // Column-level editor config (colDef.cellEditorParams).
  editorParams?: any;
  // The cell element the editor is mounted into (or over, in a popup). Rows are recycled, so while a
  // popup editor is open this element can come to show another row: do not keep it.
  eCell: HTMLElement;
  // The grid API. An editor that commits on its own (a click on an option) calls
  // `api.stopEditing()`; one that gives up calls `api.cancelEditing()`.
  api: IGridAPI<TData>;
  // Distinct non-null values of this column across the loaded rows (in first-seen order). Used by
  // the select editor's "fromRows" value source; computed lazily by the host.
  getDistinctColumnValues: () => any[];
  // True when this edit session was freshly started (edit begins on this cell), as opposed to a
  // refresh. Set on every mount today.
  cellStartedEdit?: boolean;
  // The printable character that opened the editor via edit-on-typing, or null when the edit was
  // started by double-click / F2 / Enter. Text-like editors seed themselves with it.
  charPress?: string | null;
}

/**
 * A cell editor mounted over a cell while editing. Mirrors ICellRenderer: created on edit start,
 * mounted via getGui(), committed by reading getValue(), destroyed on stop.
 */
export interface ICellEditor<TData = any> {
  /** Called once when the editor is created. */
  init(params: ICellEditorParams<TData>): void;
  /** Root element to mount into the cell. */
  getGui(): HTMLElement;
  /** The value to commit. */
  getValue(): unknown;
  /**
   * Whether getValue() is already the final typed value (skip the column's valueParser). Typed
   * editors (number/date/boolean/select) return true; text/textarea editors return false so their
   * string output still runs through valueParser. Defaults to false when omitted.
   */
  isParsed?(): boolean;
  /** Focus (and typically select) the editor after mounting. */
  focus?(): void;
  /** Return true to abort opening the editor (e.g. nothing editable). */
  isCancelBeforeStart?(): boolean;
  /**
   * Asked when the editor is about to commit (Enter, Tab, blur, `api.stopEditing()`): return true
   * to treat the commit as a cancel — the cell keeps its value and the editor closes, as Escape
   * would (e.g. a required field left empty, or a picker closed without a choice). Defaults to
   * false.
   */
  isCancelAfterEnd?(): boolean;
  /**
   * Asked on each commit attempt, after `isCancelAfterEnd`: return a non-empty message to refuse
   * the commit before it reaches the column's parser — the editor stays open with the cell marked
   * invalid (`pte-cell-invalid`, `aria-invalid="true"`) and the message shown and announced; the
   * next Enter/Tab/blur asks again, Escape cancels. Return null/undefined/"" to let the commit
   * proceed. Validation that belongs to the column rather than the editor is better placed in its
   * `valueParser` (return `reject("message")`) or in `onBeforeCellCommit`.
   */
  getValidationMessage?(): string | null | undefined;
  /**
   * Return true to open in a popup over the cell instead of inside it, for an editor that needs
   * more room than the cell has. Asked once, after `init`. The column's `cellEditorPopup` wins when
   * it is set. Defaults to false.
   */
  isPopup?(): boolean;
  destroy?(): void;
}

export type ICellEditorFn<TData = any> = (params: ICellEditorParams<TData>) => ICellEditor<TData>;
export type CellEditorClass<TData = any> = new () => ICellEditor<TData>;

/** An option in the select editor. A bare value is treated as both value and label. */
export type SelectEditorOption = { value: any; label?: string } | string | number | boolean;

export interface SelectValueAsyncParams {
  col: Column;
  row: IRowNode;
  signal: AbortSignal;
  success: (values: SelectEditorOption[]) => void;
  error: (err: any) => void;
}

/**
 * Where the select editor's options come from:
 *  - static array of options
 *  - "fromRows": distinct values of this column across the loaded rows (like the set filter)
 *  - async loader (may return a Promise or call success/error)
 */
export type SelectValueSource =
  | SelectEditorOption[]
  | "fromRows"
  | ((params: SelectValueAsyncParams) => void | Promise<void>);

/** cellEditorParams shape for the select editors (`"select"` and `"searchSelect"`). */
export interface SelectCellEditorParams {
  values?: SelectValueSource;
}

// A built-in editor selected by string alias, a custom class, or a factory function.
export type CellEditorAlias = "text" | "number" | "date" | "boolean" | "select" | "searchSelect" | "textarea";
export type CellEditor<TData = any> = CellEditorAlias | CellEditorClass<TData> | ICellEditorFn<TData>;
