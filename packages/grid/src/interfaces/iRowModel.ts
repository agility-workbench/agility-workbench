import { AggregateModel, AggregateScope } from "./aggregate";
import { Column } from "../column/column";
import { FilterModel } from "./filter";
import { IRowModelListener } from "./iRowModelListener";
import { IRowNode } from "./iRowNode";
import { SortModel } from "./sort";
import { GroupSortMode, GroupTotalRowPosition, QuickFilterMatchMode } from "./gridOptions";
import { PivotRequestState } from "./pivot";

export type RowModelType = "clientSide" | "serverSide";

/** Scope/behavior of a server-side data refresh (see IGridAPI.refreshServerSideData). */
export interface ServerSideRefreshOptions {
  /** Group path identifying the subtree to refresh (that parent's listing and every descendant
   * listing). Omitted = the whole store. Each entry is a grouped column key + raw group value. */
  groupKeys?: Array<{ key: string; value: any }>;
  /** Server-side tree data (`treeData: { mode: "server" }`) only: row id of the parent whose
   * subtree to refresh — its children listing and every listing below it. Omitted = the whole
   * store. Mutually exclusive with `groupKeys` (a store is either grouped or a tree), and carries
   * the same soft/purge semantics. */
  rowId?: string;
  /** True drops the affected rows and counts immediately (loading state, exact reload). False
   * (default) keeps current rows rendered while visible blocks refetch and swap in place;
   * off-screen blocks are dropped and lazily reload on scroll. */
  purge?: boolean;
}
export type RowDataChangeReason = "init" | "refresh" | "filter" | "quickFilter" | "sort" | "pagination" | "page" | "viewport" | "aggregateScope" | "aggregateModel" | "transaction" | "group" | "pivot";

/**
 * An incremental change to the rows: removals first, then in-place updates, then additions.
 *
 * On the server-side row model a transaction MIRRORS a change the application has already made on
 * the server — the grid tells the server nothing, and every later block fetch must agree with what
 * the transaction did. Only loaded rows can be updated or removed there (other ids are skipped and
 * not counted), and additions go into one loaded listing named by `route`.
 */
export interface RowTransaction<Row = any> {
  add?: Row[];
  /**
   * Zero-based position at which new rows are inserted. Omitted values append. The index is
   * evaluated after removals in the same transaction.
   *
   * Client-side: a position in the underlying row order; derived sorting, filtering, grouping, and
   * pagination may place the rows elsewhere in the displayed view.
   *
   * Server-side: a child index within the listing `route` names, in the server's own order. The
   * rows that follow shift down by the number added. A listing whose end is not yet known (no
   * `totalRows`, end not reached) cannot place an append or an index past its loaded frontier;
   * such an addition is skipped and not counted.
   */
  addIndex?: number;
  update?: { rowId: string; row: Row }[];
  remove?: string[];
  /**
   * Server-side row model only; ignored by the client-side model. Which listing `add` inserts
   * into. Omitted or empty = the root listing (the top-level group rows while grouping, the tree
   * roots in tree mode, the rows themselves otherwise).
   *
   * - Grouped data: the group values from the top level down to the parent group, as the rows
   *   carry them (or as their display keys — each entry goes through the grouping's blank and
   *   stringify rule). A path shorter than the grouping adds group rows at that level; a full path
   *   adds leaf rows.
   * - Tree data (`treeData: { mode: "server" }`): the parent row ids from the root down; the last
   *   entry names the parent whose children listing receives the rows.
   *
   * The listing must be loaded — an expanded (or cached) parent. Otherwise the additions are
   * skipped and not counted; the server returns them when the parent is next expanded.
   */
  route?: any[];
}

export interface RowTransactionResult {
  added: number;
  updated: number;
  removed: number;
}

/** Where `moveRows` puts the moved rows: directly before or after the row with id `overRowId`. */
export interface RowMoveTarget {
  overRowId: string;
  position: "before" | "after";
}

/** What a `moveRows` call did. `movedRowIds` is empty when the move changed nothing. */
export interface RowMoveResult {
  /** The rows that moved, in their new order (filtered-out and unknown ids are dropped). */
  movedRowIds: string[];
  /** Whether the move cleared the sort model (a move made while a sort was active). */
  sortCleared: boolean;
}

/**
 * A row-level diff of an incoming `rowData` array against the rows already in the model, so a new
 * array reference can be applied as a transaction instead of a wholesale replacement. See
 * `IRowModel.diffRows`.
 */
export interface RowDataDiff<Row = any> extends RowTransaction<Row> {
  /** Row ids in the order the incoming array supplied them — the display order when unsorted. */
  order: string[];
}

export interface IRowModelRequestParams {
  readonly id: number;
  readonly reason: RowDataChangeReason;
  readonly sortModel: SortModel;
  readonly filterModel: FilterModel;
  readonly paginate: boolean;
  readonly range: { start: number; end: number };
  readonly loadRange?: { start: number; end: number };
  readonly aggregateScope: AggregateScope;
  readonly aggregates: AggregateModel[];
  readonly aggregateReason?: "model" | "scope" | "rows" | "columns" | "dataSource";
  readonly leafColumns: Column[];
  // Columns the rows are grouped by, in grouping-level order. Empty = no grouping.
  readonly groupColumns: Column[];
  // Whether non-grouped sorts only order leaves within groups or also reorder the group buckets.
  readonly groupSortMode: GroupSortMode;
  // Footer rows of a grouped client-side view (the `groupTotalRow` / `grandTotalRow` options).
  // Undefined = none. The server-side model ignores both.
  readonly groupTotalRow?: GroupTotalRowPosition;
  readonly grandTotalRow?: GroupTotalRowPosition;
  // When present, this request is a pure expand/collapse — the model updates expansion state and
  // re-flattens the view once, without rebuilding the group tree. Target one node via `groupId`
  // (omitted `expanded` toggles), a batch via `groupIds`, or every group node via `all` (batch
  // forms require an explicit `expanded`).
  readonly groupExpansion?: {
    groupId?: string;
    groupIds?: string[];
    all?: boolean;
    expanded?: boolean;
  };
  // Quick-filter (global search) state. Applied by the client-side model as a second predicate
  // ANDed with the column filters. Empty text disables it. Ignored by the server-side model.
  readonly quickFilter?: QuickFilterState;
  // Pivot state. Present = pivot mode on (its `columns` may still be empty — the degenerate
  // grouped-aggregate view). While pivoted, `leafColumns` are the GENERATED leaves, whose
  // getValue on data rows is undefined — hence `quickFilterColumns` below.
  readonly pivot?: PivotRequestState;
  // Columns the quick filter searches. Needed while pivoted (source leaves, not generated ones);
  // omitted = fall back to `leafColumns`.
  readonly quickFilterColumns?: Column[];
  // The application's external filter (`isExternalFilterPresent` / `doesExternalFilterPass`):
  // present only while active. Applied by the client-side model to data rows, ANDed with the column
  // filters and the quick filter. Ignored by the server-side model.
  readonly externalFilter?: (node: IRowNode) => boolean;
}

export interface QuickFilterState {
  readonly text: string;
  readonly matchMode: QuickFilterMatchMode;
  readonly caseSensitive: boolean;
}

export interface IRowModel<Row = any> {
  readonly listener: IRowModelListener;

  getType(): RowModelType;
  isValid(): boolean;

  // data update
  setRows(rows: any[]): void;

  // Incremental add / update / remove of rows without a full data replacement. Node identity is
  // preserved for updated rows so renderers (e.g. change-flash) can detect deltas. Returns counts
  // of rows actually applied. The caller (core) is responsible for re-deriving the view afterwards
  // (a "transaction" request), which the server-side model answers without purging its store.
  // `order`, when given, is the full set of row ids in the order the nodes should end up in and
  // takes precedence over `tx.addIndex`; it is used when the caller supplied a whole ordered array.
  applyTransaction(tx: RowTransaction, order?: string[]): RowTransactionResult;

  /**
   * Client-side row model only: the id of every row in the store, filtered-out rows included. With
   * `sortModel`, the same rows ordered by it (stable, so ties keep store order); without, store
   * order. The rows a filter passes appear in it in the order the flat view displays them.
   */
  getRowOrder?(sortModel?: SortModel): string[];

  /**
   * Diff an incoming `rowData` array against the current nodes so a new array reference can be
   * applied as a transaction (preserving node identity, edit history and the page) instead of a
   * wholesale replacement. A row is "updated" only when its object reference differs — diffing
   * therefore assumes the caller produces new row objects for changed rows.
   *
   * Returns null when this model cannot diff and the caller must fall back to `setRows`: no stable
   * row id configured, or a data shape the diff does not cover. Pure — computes only, mutates
   * nothing.
   */
  diffRows?(rows: Row[]): RowDataDiff<Row> | null;

  // accessors for what the viewport needs
  getRowCount(): number;                    // total displayed (may be estimate)
  getViewCount(): number;                   // total in current view (after filter/sort/pagination)
  /**
   * Rows in the current view after filter/sort but BEFORE pagination — "how many rows are in this grid",
   * pages included. Both neighbours above answer something else: `getViewCount()` is one page and
   * `getRowCount()` is the raw node total, ignoring filtering. Needed because `aria-rowcount` must be the
   * full set while `aria-rowindex` counts absolutely across pages; a page size there puts row indices
   * past the declared count.
   */
  getViewTotalCount(): number;
  getRowNodeAt(index: number): IRowNode<Row> | undefined;
  getRowNodeAtViewIndex(displayIndex: number): IRowNode<Row> | undefined;

  // iteration
  forEachNode(callback: (node: IRowNode, idx: number) => void): void;
  forEachNodeAfterFilter(callback: (node: IRowNode, idx: number) => void): void;
  forEachNodeAfterFilterAndSort(callback: (node: IRowNode, idx: number) => void): void;

  // All synthetic group nodes in the current grouping (empty when not grouping). Used e.g. to size
  // columns to their per-group aggregate values.
  getGroupNodes(): IRowNode<Row>[];
  /**
   * Root nodes of the current grouped/tree hierarchy, including data-bearing tree roots. The
   * server-side model returns a snapshot — clones of its loaded nodes, each expanded parent carrying
   * the loaded children of its listing — because its live nodes never own a `children` array.
   */
  getHierarchyRoots?(): IRowNode<Row>[];

  // identity
  getRowNode(id: string): IRowNode<Row> | undefined;

  /** Whether the total row count is exact. The server-side model returns false while any listing
   * contributing to the flattened count is open-ended (no `totalRows` reported and end not yet
   * reached). Absent = always known (client-side model). */
  isTotalRowCountKnown?(): boolean;

  /**
   * Index of a row in the whole displayed view — after filter/sort/grouping but BEFORE pagination —
   * or undefined when it has no slot there (unknown id, excluded by the filter, inside a collapsed
   * group, or not loaded). Deliberately not `node.viewIndex`, which is page-local on some models
   * and absolute on others, and goes stale for rows that lost their slot; a caller that must decide
   * WHICH page a row lives on needs a page-independent answer.
   */
  getViewIndexInFullView?(rowId: string): number | undefined;

  /**
   * Every DATA row in the order the grid would display it, descending into collapsed groups and
   * ignoring pagination — the order a user reads down the grid if everything were expanded and it
   * were one long page. Synthetic group nodes are not visited (they hold no cell values of their
   * own); tree-data rows are, since they are data rows that happen to have children.
   *
   * Deliberately distinct from `forEachNodeAfterFilterAndSort`, which walks the flat filtered/sorted
   * leaf order and therefore says nothing about where a row sits once grouping reorders the view.
   * Also distinct from the *view*, which omits collapsed subtrees: a quick-filter find must be able
   * to report — and then reveal — a match hidden inside a collapsed group.
   *
   * The walk order does not depend on expansion state, so a position in it stays valid across
   * expand/collapse. Absent on models that cannot enumerate their rows (server-side).
   */
  forEachDataNodeInDisplayOrder?(callback: (node: IRowNode<Row>) => void): void;

  /** View index of a group's last visible descendant (its own index when collapsed/empty),
   * answered from store metadata so it works when the rows themselves are not loaded. Absent on
   * models where every visible row is materialized (client-side) — callers scan rows instead. */
  getSubtreeEndViewIndex?(groupId: string): number | undefined;

  /** Root-first chain of loaded ancestor group nodes owning a view slot, excluding the slot's own
   * row. Works for server-side slots whose row data is not loaded (ancestors always are). Absent
   * on the client-side model. */
  getAncestorChainAtViewIndex?(viewIndex: number): IRowNode<Row>[];

  /** Server-side only: re-invoke the data source for the whole store or one group subtree.
   * `requestId` is a fresh core request id used for the resulting listener callbacks. */
  refreshServerSideData?(options: ServerSideRefreshOptions | undefined, requestId: number): Promise<boolean>;

  /** The renderer's drawn window, in view indices (page-local while paginating). The server-side
   * model keeps the blocks in it, and one block either side, out of `serverSideMaxBlocks`
   * eviction; without it the model goes by its newest viewport request. Absent on models that
   * hold every row. */
  setRenderedRange?(range: { start: number; end: number }): void;

  /** Whether the model can answer footer totals over the entire dataset (aggregate scope "all").
   * Absent means yes — the client-side model holds every row. The server-side model says yes only
   * while it has a server aggregation source to ask; without one the core keeps the scope at "page"
   * and the footer shows why. */
  canAggregateWholeDataset?(): boolean;

  // in-place cell edit: mutate a single field of a row's data (a dot-path key reaches a nested
  // value when the row has no literal property of that name). `write`, when given, replaces the
  // default write (a column's `valueSetter`) and returns whether the row changed. Returns true when
  // the row exists and was written.
  setCellValue(rowId: string, key: string, value: any, write?: (node: IRowNode<Row>) => boolean): boolean;

  applyRequest(params: IRowModelRequestParams): void;

  // aggregation
  setAggregateScope(scope: AggregateScope): void | Promise<void>;
  getAggregateValues(): Map<string, any>;

  // lifecycle
  destroy(): void;
}
