import { ColDef, ColumnSection, NON_DEFAULTABLE_COLDEF_KEYS } from "../interfaces/column";
import { Column } from "./column";
import { ITextMeasurer, TextMeasureParams } from "../interfaces/iTextMeasure";
import { IRowNode } from "../interfaces/iRowNode";
import { IColumnModel } from "../interfaces/iColumnModel";
import { GridViewColumnGroupState } from "../interfaces/gridView";
import { ColumnState } from "../interfaces/iGridCore";
import { InternalGridOptions } from "../interfaces/gridOptions";
import { isNullOrUndefined, isTrue } from "../misc";
import { resolveLocaleText } from "../interfaces/locale";
import { ColumnMove } from "./columnMove";
import { isTreeAggregateCell } from "../core/groupCellValue";
import { distributeFlexWidths, normalizeFlex } from "./flexColumns";

interface BaselineWidthDef {
  width: number;
  totalChildrenWidth: number;
}

interface ColumnReuseContext {
  byColId: Map<string, Column[]>;
  byKey: Map<string, Column[]>;
  used: Set<Column>;
}

const ROW_NUMBER_COL_ID = "__pte_row_number__";
const ROW_NUMBER_COLUMN_DEF = {
  colId: ROW_NUMBER_COL_ID,
  key: ROW_NUMBER_COL_ID,
  label: "",
  width: 52,
  minWidth: 52,
  maxWidth: 52,
  pinned: "left",
  sortable: false,
  filter: false,
  groupable: false,
  aggregatable: false,
  pivotable: false,
  resizable: false,
  movable: false,
  hideable: false,
  exportable: false,
  __internalRole: "rowNumber",
} satisfies ColDef & { __internalRole: "rowNumber" };

const CHECKBOX_COL_ID = "__pte_checkbox__";
// Selection checkbox column (rowSelection: { checkboxes: true }). Its initial pin and whether that
// pin can subsequently change are grid options. The checkbox visual is CSS-driven off the cell's
// "selected" class, so body cells carry no per-cell listeners or state.
const CHECKBOX_COLUMN_DEF = {
  colId: CHECKBOX_COL_ID,
  key: CHECKBOX_COL_ID,
  label: "",
  width: 44,
  minWidth: 44,
  maxWidth: 44,
  sortable: false,
  filter: false,
  groupable: false,
  aggregatable: false,
  pivotable: false,
  resizable: false,
  movable: false,
  hideable: false,
  exportable: false,
  __internalRole: "selectionCheckbox",
} satisfies ColDef & { __internalRole: "selectionCheckbox" };

const AUTO_GROUP_COL_ID = "__pte_group__";
// Base def for the synthesized auto-group column (shown in "singleColumn" display mode). The
// chevron + indented label are painted by the body cell renderer, which branches on
// col.isAutoGroupColumn() + row.isGroup — the column itself carries no cellRenderer so the core
// stays free of any renderer dependency. It gets no special treatment beyond that: by default it is
// an unpinned, movable, resizable, sortable column, and clients tune it via
// gridOptions.groupColumnDef (layered over these defaults in buildAutoGroupColDef).
const AUTO_GROUP_COLUMN_DEF = {
  colId: AUTO_GROUP_COL_ID,
  key: AUTO_GROUP_COL_ID,
  label: "Group",
  width: 240,
  minWidth: 120,
  sortable: true,
  filter: false,
  groupable: false,
  aggregatable: false,
  pivotable: false,
  resizable: true,
  movable: true,
  hideable: false,
  exportable: false,
  __internalRole: "autoGroup",
} satisfies ColDef & { __internalRole: "autoGroup" };

const TREE_COLUMN_DEF = {
  colId: "__pte_tree__",
  key: "__pte_tree__",
  label: "Hierarchy",
  width: 240,
  minWidth: 120,
  sortable: true,
  filter: true,
  groupable: false,
  aggregatable: false,
  pivotable: false,
  resizable: true,
  movable: true,
  hideable: true,
  exportable: true,
  __treeColumn: true,
} satisfies ColDef & { __treeColumn: true };

/** The layout a set of column definitions declares (see `ColumnModel.setColumnDefs`). */
type DeclaredLayout = {
  order: string[];
  props: Map<string, { pinned: string | null; hidden: boolean }>;
};

type LiveLayout = {
  props: Map<string, { pinned: Column["pinned"]; hidden: boolean }>;
  order: { colId: string; order: number }[];
};

/** Whether the columns in both lists appear in the same relative order in each. */
function sameSurvivorOrder(previous: string[], next: string[]): boolean {
  const inNext = new Set(next);
  const inPrevious = new Set(previous);
  const a = previous.filter((id) => inNext.has(id));
  const b = next.filter((id) => inPrevious.has(id));
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Whether the declared layout moved: columns added or removed, order, pinned or hidden. */
function declaredLayoutChanged(previous: DeclaredLayout, next: DeclaredLayout): boolean {
  if (previous.order.length !== next.order.length) return true;
  if (previous.order.some((id, i) => id !== next.order[i])) return true;
  if (previous.props.size !== next.props.size) return true;
  for (const [id, was] of previous.props) {
    const now = next.props.get(id);
    if (!now || now.pinned !== was.pinned || now.hidden !== was.hidden) return true;
  }
  return false;
}

export class ColumnModel implements IColumnModel {
  private originalColDefs: ColDef[] = [];
  // Whether definitions have been applied yet: the first ones apply their declared layout as given.
  private hasDefs = false;
  private lastDefsChangedLayout = true;
  private rowNumberColumn?: Column;
  private checkboxColumn?: Column;
  // Last synthesized auto-group column, kept so layouts that momentarily drop it (pivot exit)
  // reuse the same instance — see getAutoGroupColumn.
  private keptAutoGroupColumn?: Column;
  // Synthesized auto-group columns, in grouping-level order. Empty unless grouping is active in
  // "singleColumn" (one column) or "multipleColumns" (one per level) display mode.
  private autoGroupColumns: Column[] = [];

  private columnsById: Map<string, Column> = new Map();
  private columnsByColId: Map<string, Column> = new Map();
  private columnsByKey: Map<string, Column> = new Map();

  // Pivot display state. While active, `columns` holds the pivot layout (auto-group column +
  // generated pivot columns) and the SOURCE user columns live in `pivotSourceStash` — never
  // destroyed, `hidden` never mutated, so exiting pivot restores them exactly. The registry maps
  // generated colId → live Column and persists for the session: a pivot value that vanishes under
  // a filter and returns keeps its width and any live SortModel reference.
  private pivotDisplayActive = false;
  // Whether the live pivot has any role filled; drives the blank-canvas layout (rebuildPivotLayout).
  private pivotConfigured = false;
  private pivotSourceStash: Column[] = [];
  private pivotResultRegistry: Map<string, Column> = new Map();
  private pivotResultRoots: Column[] = [];
  private pivotLayoutSignature: string | null = null;
  private pivotResolutionCache: Map<string, string> = new Map();
  // Manual arrangement of the generated columns (leaf order by colId; null = canonical layout).
  // Survives re-discoveries and pivot off/on; the core clears it on explicit role edits.
  private pivotLeafOrder: string[] | null = null;

  private columns: Column[] = [];
  private leadingColumns: Column[] = [];
  private leftColumns: Column[] = [];
  private rightColumns: Column[] = [];
  private centerColumns: Column[] = [];

  private leaves: Column[] = [];
  private leadingLeaves: Column[] = [];
  private leftLeaves: Column[] = [];
  private rightLeaves: Column[] = [];
  private centerLeaves: Column[] = [];

  private maxDepth: number = 1;

  private _leafColumnLookup: Map<string, { section: ColumnSection; globalIndex: number; localIndex: number }> = new Map();

  private baselineWidths: Map<string, BaselineWidthDef> = new Map();

  // The centre viewport width flex columns are laid out against (`ColDef.flex`), as the renderer
  // last measured it; 0 until it has measured one (detached, SSR, tests without layout), and flex
  // columns are then sized like any other column.
  private flexViewportWidth = 0;

  constructor(private options: InternalGridOptions) { }

  /**
   * Replace the column definitions. Columns are matched to the current ones by colId (else key)
   * and reused, so runtime state carries over; what new definitions do to the user's layout:
   *
   * - **Declared changes win; an unchanged declaration keeps the live layout.** For a column that
   *   stays, `pinned` and `hidden` are taken from the new definition only when its declared value
   *   differs from the previous definitions'; otherwise the column keeps what the user (or the API)
   *   set. The order follows the same rule as a whole: when the surviving columns are declared in
   *   the same relative order as before, they keep their live order and new columns appear at their
   *   declared place; when the application reordered its definitions, the declared order applies.
   *   Widths, sort and filters are kept regardless (see `Column.updateFromColDef`).
   * - The first definitions, and `reset()`, apply the declared layout as given.
   *
   * So re-sending identical definitions (a React parent re-rendering an inline `columnDefs` array)
   * changes nothing the user did, while an application that edits `pinned`, `hidden` or the order
   * of its definitions still sees the edit applied. `lastDefsChangedLayout` records whether the
   * declared layout moved at all, for the column panel's Reset point.
   */
  setColumnDefs(colDefs: ColDef[], opts: { keepLiveLayout?: boolean } = {}): void {
    const keepLive = (opts.keepLiveLayout ?? true) && this.hasDefs;
    const previousDeclared = this.hasDefs ? this.declaredLayout(this.originalColDefs) : null;
    const live = keepLive ? this.captureLiveLayout() : null;
    this.hasDefs = true;
    this.originalColDefs = colDefs.map((c) => this.deepCopyColDef(c));
    const nextDeclared = this.declaredLayout(this.originalColDefs);
    const built = this.buildColumns(colDefs, undefined, "", this.createReuseContext());
    const keepOrder = previousDeclared != null && sameSurvivorOrder(previousDeclared.order, nextDeclared.order);
    this.lastDefsChangedLayout = previousDeclared == null || declaredLayoutChanged(previousDeclared, nextDeclared);
    if (live && previousDeclared) this.restoreLivePinnedAndHidden(built, live, previousDeclared, nextDeclared);
    if (this.pivotDisplayActive) {
      // While pivoted the user columns live in the stash; the visible pivot layout stays until
      // the follow-up re-derive reconciles the generated columns against the new sources. Lookup
      // maps refresh immediately so group/aggregate/filter reconciliation resolves new instances.
      // The OUTGOING stash has to come out first: those reconciles run within this same defs swap,
      // and an instance left behind in the lookups reads to them as a column that still exists, so
      // a role on a column the new defs dropped would survive pointing at a dead instance.
      this.unregisterPivotStashLookups();
      this.pivotSourceStash = this.applyLockOrder(built);
      this.registerPivotStashLookups();
    } else {
      this.updateColumns(this.withInternalColumns(built));
    }
    if (live && keepOrder) this.restoreLiveOrder(live.order, nextDeclared);
  }

  /** Whether the last `setColumnDefs` changed the declared layout: the first definitions, a column
   * added or removed, or a declared order, `pinned` or `hidden` change. */
  didLastDefsChangeLayout(): boolean {
    return this.lastDefsChangedLayout;
  }

  /** The layout the definitions declare: leaf colIds in order, and each column's declared
   * `pinned` / `hidden` (defaultColDef merged), by colId. Ids are normalized as `buildColumns`
   * normalizes them. */
  private declaredLayout(colDefs: ColDef[]): DeclaredLayout {
    const order: string[] = [];
    const props = new Map<string, { pinned: string | null; hidden: boolean }>();
    const walk = (defs: ColDef[], prefix: string) => defs.forEach((raw, i) => {
      const def = this.mergeColDef(raw);
      const colId = def.colId || def.key || `col_${prefix}${i + 1}`;
      if (!props.has(colId)) props.set(colId, { pinned: def.pinned || null, hidden: isTrue(def.hidden) });
      if (def.children && def.children.length > 0) walk(def.children, `${prefix}${i + 1}.`);
      else order.push(colId);
    });
    walk(colDefs, "");
    return { order, props };
  }

  /** The live pinned / hidden of every user column by colId (first instance of a split group), and
   * the live leaf order. */
  private captureLiveLayout(): LiveLayout {
    const props = new Map<string, { pinned: Column["pinned"]; hidden: boolean }>();
    this.walkColumns((col) => {
      if (col.isInternal() || props.has(col.colId)) return;
      props.set(col.colId, { pinned: col.pinned, hidden: col.hidden });
    }, this.pivotDisplayActive ? this.pivotSourceStash : this.columns);
    const order = this.getColumnState()
      .filter((s) => s.order != null)
      .map((s) => ({ colId: s.colId, order: s.order! }));
    return { props, order };
  }

  /** Put back the live pinned / hidden on columns whose declaration of them did not change. Runs
   * before the columns are bucketed into sections, so a kept pin lands in its section. */
  private restoreLivePinnedAndHidden(
    built: Column[],
    live: LiveLayout,
    previous: DeclaredLayout,
    next: DeclaredLayout,
  ): void {
    this.walkColumns((col) => {
      const was = previous.props.get(col.colId);
      const now = next.props.get(col.colId);
      const kept = live.props.get(col.colId);
      if (!was || !now || !kept) return;
      if (was.pinned === now.pinned) col.pinned = kept.pinned;
      if (was.hidden === now.hidden) col.hidden = kept.hidden;
    }, built);
  }

  /**
   * Re-apply the live order of the surviving leaves; new leaves keep their declared place. Built on
   * the new declared order: the slots surviving leaves occupy there are refilled with those same
   * leaves in their live order, so a removed column leaves no gap and an added one stays where it
   * was declared.
   */
  private restoreLiveOrder(liveOrder: { colId: string; order: number }[], next: DeclaredLayout): void {
    const liveRank = new Map(liveOrder.map((s) => [s.colId, s.order]));
    const survivorsInLiveOrder = next.order
      .filter((id) => liveRank.has(id))
      .sort((a, b) => liveRank.get(a)! - liveRank.get(b)!);
    if (survivorsInLiveOrder.length === 0) return;
    let k = 0;
    const target = next.order.map((id) => (liveRank.has(id) ? survivorsInLiveOrder[k++] : id));
    if (target.every((id, i) => id === next.order[i])) return;
    this.applyColumnState(target.map((colId, order) => ({ colId, order })));
  }

  /**
   * Append a single column (or group subtree) to the model without re-evaluating
   * every existing column. Only the new subtree is measured, comparator-prepared,
   * and registered; existing columns are untouched.
   *
   * The added column is transient: it lives in `this.columns` (so it survives
   * imperative mutations like hide/move/reorder) but is NOT written to
   * `originalColDefs`, so `reset()` and any subsequent `setColumnDefs()` drop it.
   * This is intended for user-added derived columns such as sparklines.
   *
   * When `measureCtx`/`params`/`rows` are supplied, the new leaves are sized to
   * their content and given comparators so they are immediately sortable.
   */
  addColumnDef(rawColDef: ColDef, section: ColumnSection = "center", measureCtx?: ITextMeasurer, params?: TextMeasureParams, rows: IRowNode[] = []): string {
    const colDef = this.mergeColDef(rawColDef);
    // Normalize colId
    colDef.colId = colDef.colId || colDef.key || `col_${crypto.randomUUID()}`;

    // Dedup: if a column with this colId already exists, return it rather than
    // adding a duplicate (which would clobber the lookup maps and double up leaves).
    const existing = this.columnsByColId.get(colDef.colId);
    if (existing) return existing.instanceID;

    const col = new Column(colDef, colDef.colId, rawColDef);
    if (colDef.children && colDef.children.length > 0) {
      this.buildColumns(colDef.children, col, `${colDef.colId}.`);
    }

    // Append to the top-level columns list and section list
    this.columns.push(col);
    const sectionArray = this.getSectionArray(section);
    sectionArray.push(col);

    // Register the new subtree into the existing leaves array
    const sectionLeaves = this.getSectionLeavesArray(section);
    this.registerColumns(sectionArray.slice(-1), sectionLeaves, section == "center");

    // Rebuild the flat leaves array
    this.leaves = [this.leadingLeaves, this.leftLeaves, this.centerLeaves, this.rightLeaves].flat();

    // Update leaf lookup (global indices may have shifted for later columns)
    this.updateLeafColumnLookup();

    // Propagate properties from children to parent
    col.updatePropsByChildren();

    // Set expanders on the new subtree
    this.setExpandersForColumns([col]);

    // Prepare the new subtree's leaves. Only the new column is evaluated — existing
    // columns keep their widths and comparators.
    const newLeaves = col.getLeaves();

    // Comparators only need row data, so identify them whenever rows are available
    // (mirrors identifyComparators over the full leaf set).
    for (const leaf of newLeaves) {
      this.identifyComparator(leaf, rows);
    }

    // Content-based width requires a measurement context.
    if (measureCtx && params) {
      for (const leaf of newLeaves) {
        this.computeColumnWidth(leaf, measureCtx, params, rows, { honourDeclaredWidth: true });
      }
    }

    // Roll leaf widths up into the group header. No-op for a plain leaf.
    if (col.children.length > 0) {
      this.updateParentColumnWidth(col);
    }

    return col.instanceID;
  }

  private updateColumns(cols: Column[]) {
    // Every structural change funnels through here, so this is where `lockPosition` is enforced:
    // drag, the column panel, the API, applyColumnState, saved views and setColumnDefs all get
    // locked columns put back at their edge before the sections are bucketed.
    this.columns = this.applyLockOrder(this.withInternalColumns(cols));
    this.columns.forEach(c => c.updatePropsByChildren());
    // Only the row-number gutter owns the permanently-leading section. The checkbox utility column
    // follows its live pinned state so its header menu can move it like users expect.
    this.leadingColumns = this.columns.filter((c) => c.isRowNumberColumn());
    this.leftColumns = this.columns.filter((c) => c.pinned === "left" && !c.isRowNumberColumn());
    this.rightColumns = this.columns.filter((c) => c.pinned === "right");
    this.centerColumns = this.columns.filter((c) => c.pinned == null);

    this.leaves = [];
    this.leadingLeaves = [];
    this.leftLeaves = [];
    this.centerLeaves = [];
    this.rightLeaves = [];
    this.maxDepth = 1;
    this.columnsById.clear();
    this.columnsByColId.clear();
    this.columnsByKey.clear();

    this.computeHeaderDepth();
    this.updateLeafColumnLookup();
    this.setExpanders();
    // The stashed source columns stay resolvable (by instanceID / colId / key) while the pivot
    // layout is displayed — the group model, aggregate model, and filters all address them.
    if (this.pivotDisplayActive) this.registerPivotStashLookups();
  }

  // Mirror of registerPivotStashLookups: drop the stashed source columns from the lookups. Entries
  // are removed only when they still point at the instance being retired, so a re-registration that
  // already claimed the id (same colId in the incoming defs) is never clobbered.
  private unregisterPivotStashLookups(): void {
    this.walkColumns((col) => {
      if (this.columnsById.get(col.instanceID) === col) this.columnsById.delete(col.instanceID);
      if (this.columnsByColId.get(col.colId) === col) this.columnsByColId.delete(col.colId);
      if (this.columnsByKey.get(col.key) === col) this.columnsByKey.delete(col.key);
    }, this.pivotSourceStash);
  }

  private registerPivotStashLookups(): void {
    this.walkColumns((col) => {
      this.columnsById.set(col.instanceID, col);
      if (!col.isInternal()) {
        this.columnsByColId.set(col.colId, col);
        this.columnsByKey.set(col.key, col);
      }
    }, this.pivotSourceStash);
  }

  /**
   * `ColDef.lockPosition`, applied: a stable partition of each sibling list (top level and every
   * group's children) into left-locked, unlocked, right-locked. Sections are filtered out of the
   * top-level list in order, so this holds a locked column at its edge of whichever section it is
   * pinned to. The row-number and selection-checkbox columns rank before everything: they lead
   * their section whatever is locked. Children lists are replaced, never mutated in place, since
   * split group copies share them.
   */
  private applyLockOrder(cols: Column[]): Column[] {
    const rank = (col: Column) => col.isLeadingUtilityColumn() ? -1
      : col.lockPosition === "left" ? 0
        : col.lockPosition === "right" ? 2
          : 1;
    const sortLevel = (list: Column[]): Column[] => {
      for (const col of list) {
        if (col.children.length > 1) col.children = sortLevel(col.children);
      }
      if (!list.some(col => col.lockPosition != null)) return list;
      return list
        .map((col, index) => ({ col, index, rank: rank(col) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(entry => entry.col);
    };
    return sortLevel(cols);
  }

  /** Whether a column is held in place by its own `lockPosition`. */
  isPositionLocked(colId: string): boolean {
    return this.resolve(colId)?.lockPosition != null;
  }

  private getSectionArray(section: ColumnSection): Column[] {
    if (section === "left") return this.leftColumns;
    if (section === "right") return this.rightColumns;
    return this.centerColumns;
  }

  private getSectionLeavesArray(section: ColumnSection): Column[] {
    if (section === "left") return this.leftLeaves;
    if (section === "right") return this.rightLeaves;
    return this.centerLeaves;
  }

  /**
   * Register columns into an existing leaves array (append mode).
   * Updates lookup maps, resolves visibility, computes depth, and assigns centralPosition.
   */
  private registerColumns(cols: Column[], appendTo: Column[], reassignCentralColumns: boolean = false): void {
    const traverse = (col: Column, depth: number, openState: "open" | "closed" | null = null, ignoreGroupShow: boolean = false) => {
      this.columnsById.set(col.instanceID, col);
      if (!col.isInternal()) {
        this.columnsByColId.set(col.colId, col);
        this.columnsByKey.set(col.key, col);
      }
      col.columnGroupVisible = ignoreGroupShow || col.columnGroupShow === "always" || (openState !== null && openState === col.columnGroupShow);
      // Resolve group-controlled visibility even for manually hidden leaves. Consumers such as the
      // column panel need to distinguish "hidden by the user" from "inactive for this group state",
      // while the latter must remain owned by the column model.
      if (col.hidden) return;
      if (col.columnGroupVisible) {
        if (col.children.length > 0) {
          const uniformToggle = this.hasUniformToggle(col);
          for (const child of col.children) {
            traverse(child, depth + 1, col.groupExpandState, uniformToggle);
          }
          col.depth = col.children.reduce((max, c) => Math.max(max, c.depth || 1), 1) + 1;
        } else {
          col.depth = 1;
          appendTo.push(col);
        }
        if (col.depth > this.maxDepth) {
          this.maxDepth = col.depth;
        }
      } else {
        col.depth = 0;
      }
    };

    for (const col of cols) {
      traverse(col, 1);
    }

    // Reassign centralPosition for center leaves
    if (reassignCentralColumns) {
      for (let i = 0; i < this.centerLeaves.length; i++) {
        this.centerLeaves[i].centralPosition = i;
      }
    }
  }

  private buildColumns(colDefs: ColDef[], parentCol?: Column, idxPrefix: string = "", reuseContext?: ColumnReuseContext): Column[] {
    return colDefs.map((rawColDef, i) => {
      const idx = `${idxPrefix}${i + 1}`;
      const colDef = this.mergeColDef(rawColDef);
      colDef.colId = colDef.colId || colDef.key || `col_${idx}`;
      const col = this.claimReusableColumn(colDef, reuseContext);
      if (col) {
        col.children = [];
        col.updateFromColDef(colDef, idx, true, rawColDef);
      }
      const nextCol = col || new Column(colDef, idx, rawColDef);
      if (parentCol) {
        parentCol.children.push(nextCol);
      }
      if (colDef.children && colDef.children.length > 0) {
        this.buildColumns(colDef.children, nextCol, `${idxPrefix}${i + 1}.`, reuseContext);
      }
      return nextCol;
    });
  }

  private createReuseContext(): ColumnReuseContext {
    const context: ColumnReuseContext = {
      byColId: new Map(),
      byKey: new Map(),
      used: new Set(),
    };

    const add = (col: Column) => {
      if (col.isInternal()) return;
      this.addReusableColumn(context.byColId, col.colId, col);
      this.addReusableColumn(context.byKey, col.key, col);
    };
    // While pivot display is active the reusable user columns are the stashed sources, not the
    // displayed pivot layout.
    this.walkColumns(add, this.pivotDisplayActive ? this.pivotSourceStash : this.columns);

    return context;
  }

  private addReusableColumn(map: Map<string, Column[]>, key: string | undefined, col: Column): void {
    if (!key) return;
    const cols = map.get(key);
    if (cols) {
      cols.push(col);
    } else {
      map.set(key, [col]);
    }
  }

  private claimReusableColumn(colDef: ColDef, context?: ColumnReuseContext): Column | undefined {
    if (!context) return undefined;
    return this.claimReusableColumnFromMap(context.byColId, colDef.colId, context.used)
      ?? this.claimReusableColumnFromMap(context.byKey, colDef.key, context.used);
  }

  private claimReusableColumnFromMap(map: Map<string, Column[]>, key: string | undefined, used: Set<Column>): Column | undefined {
    if (!key) return undefined;
    const cols = map.get(key);
    if (!cols) return undefined;
    const col = cols.find(candidate => !used.has(candidate));
    if (!col) return undefined;
    used.add(col);
    return col;
  }

  reset(): void {
    this.setColumnDefs(this.originalColDefs, { keepLiveLayout: false });
  }

  getById(id: string): Column | undefined {
    return this.columnsById.get(id);
  }

  getByColId(colId: string): Column | undefined {
    return this.columnsByColId.get(colId);
  }

  getByKey(key: string): Column | undefined {
    return this.columnsByKey.get(key);
  }

  /**
   * Tolerant lookup: accepts an internal instance id, a public ColDef colId, or a key — in that
   * order. Instance id wins because it is unique (public colIds can be shared by split/moved
   * duplicates, where getByColId returns whichever registered last). Use this for every id that
   * crosses the public boundary (actions, API arguments, CellRefs).
   */
  resolve(id: string): Column | undefined {
    return this.columnsById.get(id) ?? this.columnsByColId.get(id) ?? this.columnsByKey.get(id);
  }

  getColumns(): Column[] {
    return this.columns;
  }

  getSourceColumns(): Column[] {
    // The stash is the user's tree while pivoted; otherwise the section lists, whose concatenation
    // is display order (the leading section holds only the utility columns).
    const roots = this.pivotDisplayActive
      ? this.pivotSourceStash
      : [...this.leftColumns, ...this.centerColumns, ...this.rightColumns];
    return roots.filter(col => !col.isInternal());
  }

  getLeaves(): Column[] {
    return this.leaves;
  }

  getLeadingColumns(): Column[] {
    return this.leadingColumns;
  }

  getLeftColumns(): Column[] {
    return this.leftColumns;
  }

  getCenterColumns(): Column[] {
    return this.centerColumns;
  }

  getRightColumns(): Column[] {
    return this.rightColumns;
  }

  getLeadingLeaves(): Column[] {
    return this.leadingLeaves;
  }

  /**
   * The leaf a full-width group row's single host cell stands in for: selection, clicks, menus
   * and the ActionFrame all key off it. It is the first non-leading leaf (the first left-pinned
   * leaf when there is one, else the first center leaf); null when there is none.
   */
  getFullWidthNominalLeaf(): Column | null {
    return this.leaves[this.leadingLeaves.length] ?? null;
  }

  getLeftLeaves(): Column[] {
    return this.leftLeaves;
  }

  getCenterLeaves(): Column[] {
    return this.centerLeaves;
  }

  getRightLeaves(): Column[] {
    return this.rightLeaves;
  }

  getLeavesBySection(section: ColumnSection): Column[] {
    if (section == "left") return this.getLeftLeaves();
    if (section == "center") return this.getCenterLeaves();
    return this.getRightLeaves();
  }

  get maxHeaderDepth(): number {
    return this.maxDepth;
  }

  get leafColumnLookup(): Map<string, { section: ColumnSection; globalIndex: number; localIndex: number }> {
    return this._leafColumnLookup;
  }

  private computeHeaderDepth() {
    this.registerColumns(this.leadingColumns, this.leadingLeaves);
    this.registerColumns(this.centerColumns, this.centerLeaves, true);
    this.registerColumns(this.leftColumns, this.leftLeaves);
    this.registerColumns(this.rightColumns, this.rightLeaves);
    this.leaves = [this.leadingLeaves, this.leftLeaves, this.centerLeaves, this.rightLeaves].flat();
  }

  private setExpandersForColumns(cols: Column[]) {
    const setExpanderRec = (col: Column) => {
      col.showExpander = false;
      if (col.children.length > 0) {
        let groupToggle = "";
        for (const child of col.children) {
          if (child.hidden) continue;
          if (groupToggle == "" ) {
            groupToggle = child.columnGroupShow;
          } else if (groupToggle != child.columnGroupShow) {
            groupToggle = "mixed";
          }
          setExpanderRec(child);
        }
        col.showExpander = groupToggle === "mixed";
      } else {
        col.showExpander = false;
      }
    };

    for (const col of cols) {
      setExpanderRec(col);
    }
  }

  /**
   * True when every non-hidden child carries the same non-"always" `columnGroupShow`. Such a
   * group could only ever toggle between "all children" and "no children", so its expand state
   * is ignored: the children render as always visible (see registerColumns) and no expander is
   * shown (a uniform value can never make groupToggle "mixed" in setExpandersForColumns).
   */
  private hasUniformToggle(col: Column): boolean {
    let show = "";
    for (const child of col.children) {
      if (child.hidden) continue;
      if (show === "") {
        show = child.columnGroupShow;
      } else if (show !== child.columnGroupShow) {
        return false;
      }
    }
    return show !== "" && show !== "always";
  }

  private setExpanders() {
    this.setExpandersForColumns(this.columns);
  }

  private updateLeafColumnLookup() {
    this._leafColumnLookup = new Map();

    const addCols = (cols: Column[], section: ColumnSection) => {
      for (const col of cols) {
        if (col.hidden) continue;
        this._leafColumnLookup.set(col.instanceID, { section, globalIndex, localIndex: localIndex });
        globalIndex++;
        localIndex++;
      }
    };

    let globalIndex = 0;
    let localIndex = 0;
    addCols(this.leadingLeaves, "left");
    localIndex = 0;
    addCols(this.leftLeaves, "left");
    localIndex = 0;
    addCols(this.centerLeaves, "center");
    localIndex = 0;
    addCols(this.rightLeaves, "right");
  }

  private deepCopyColDef(colDef: ColDef): ColDef {
    const copy: ColDef = { ...colDef };
    if (colDef.children) {
      copy.children = colDef.children.map((child) => this.deepCopyColDef(child));
    }
    return copy;
  }

  /**
   * Layer the grid-level `defaultColDef` *under* a column's own definition: every field the column
   * omits falls back to `defaultColDef`, while an explicit value on the column always wins (shallow
   * merge — a nested object on the column replaces the default's, not deep-merged). The identity /
   * structural fields (`colId`, `key`, `label`, `children`) never inherit; a column keeps its own.
   * Applied per level, so group children each inherit in turn.
   */
  private mergeColDef(colDef: ColDef): ColDef {
    const merged = this.mergeDefaultColDef(colDef);
    const formatterDefaults = this.options.defaultFormatterOptions;
    return formatterDefaults
      ? { ...merged, __formatterDefaults: formatterDefaults } as ColDef
      : merged;
  }

  private mergeDefaultColDef(colDef: ColDef): ColDef {
    const dflt = this.options.defaultColDef;
    if (!dflt) return colDef;
    // Start from the inheritable defaults, dropping any per-column identity/structure keys. The type
    // (DefaultColDef) already forbids them, but a plain-JS caller could still pass one — strip
    // defensively so a stray `colId`/`label` in defaultColDef can never clobber a real column.
    const merged: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(dflt)) {
      if (!(NON_DEFAULTABLE_COLDEF_KEYS as readonly string[]).includes(k)) merged[k] = v;
    }
    // A field explicitly set to `undefined` on the column means "not specified" and must not clobber
    // the inherited default — only defined column values override.
    for (const [k, v] of Object.entries(colDef)) {
      if (v !== undefined) merged[k] = v;
    }
    return merged as unknown as ColDef;
  }

  private withInternalColumns(cols: Column[]): Column[] {
    // The auto-group column is an ordinary movable/pinnable column once synthesized, so when `cols`
    // already carries auto-group instances they keep their in-place position. A move rebuilds the
    // dragged column as a duplicate instance (ColumnMove.duplicate), so adopt whatever `cols`
    // carries as the canonical list. Auto-group columns absent from `cols` (fresh grouping,
    // setColumnDefs rebuild) lead the user columns instead — the historical default position.
    const presentAuto = cols.filter((col) => col.isAutoGroupColumn());
    if (presentAuto.length > 0) this.autoGroupColumns = presentAuto;
    const missingAuto = this.autoGroupColumns.filter((col) => !presentAuto.includes(col));
    const body = cols.filter((col) => !col.isLeadingUtilityColumn());
    const leading: Column[] = [];
    if (this.options.rowNumbers) {
      const rowNumberColumn = this.getRowNumberColumn();
      rowNumberColumn.pinned = "left";
      rowNumberColumn.hidden = false;
      leading.push(rowNumberColumn);
    }
    if (this.options.rowSelectionCheckboxes) {
      const checkboxColumn = this.getCheckboxColumn();
      checkboxColumn.hidden = false;
      leading.push(checkboxColumn);
    }
    return [...leading, ...missingAuto, ...body];
  }

  private createTreeColumn(): Column {
    const treeData = this.options.treeData!;
    const clientDef = treeData.columnDef ?? {};
    const valueGetter = clientDef.valueGetter ?? ((node: IRowNode) => {
      const row = node?.data;
      const custom = treeData.getLabel?.(row);
      if (custom != null) return custom;
      if (treeData.mode === "path") {
        const path = treeData.getPath(row);
        if (path.length > 0) return path[path.length - 1];
      }
      return row?.name ?? row?.label ?? node?.id ?? "";
    });
    return new Column({
      ...TREE_COLUMN_DEF,
      label: resolveLocaleText(this.options, "hierarchyColumn"),
      ...clientDef,
      valueGetter,
      // These capabilities have no meaningful operation in tree mode.
      groupable: false,
      aggregatable: false,
      pivotable: false,
      __treeColumn: true,
    } as ColDef & { __treeColumn: true }, "tree");
  }

  // Reconfigure the columns for the current grouping, then rebuild the column layout so sections /
  // leaf lookup / widths stay consistent. `groupColumns` is the ordered list of user columns being
  // grouped by; `mode` selects how the group label is surfaced:
  //  - "singleColumn": one synthesized auto column renders every level (indented). Default.
  //  - "multipleColumns": no synthesized column — each real grouped column shows the group value in
  //    place, tagged with its grouping level.
  //  - "groupRows": no auto column (the label spans the row).
  setRowGroupColumns(
    groupColumns: Column[],
    mode: "singleColumn" | "multipleColumns" | "groupRows",
    treeData: boolean = false,
  ): void {
    if (this.pivotDisplayActive) {
      // Pivot display forces the singleColumn auto column (the other display modes surface group
      // values on columns that are hidden while pivoted). Level tags on the stashed sources are
      // cleared; the requested mode reapplies when pivot display exits and this runs again.
      const clearTags = (cols: Column[]) => {
        for (const col of cols) {
          if (!col.isAutoGroupColumn()) col.groupLevel = undefined;
          if (col.children.length > 0) clearTags(col.children);
        }
      };
      clearTags(this.pivotSourceStash);
      this.rebuildPivotLayout();
      return;
    }
    // Clear any prior per-column group-level tags before re-tagging for the new grouping.
    this.walkColumns((c) => { if (!c.isAutoGroupColumn()) c.groupLevel = undefined; });

    const next: Column[] = [];
    if (!treeData && groupColumns.length > 0 && mode === "singleColumn") {
      next.push(this.getAutoGroupColumn());
    } else if (groupColumns.length > 0 && mode === "multipleColumns") {
      // Tag the real grouped columns so the renderer shows each level's value under its own column.
      groupColumns.forEach((gc, level) => { gc.groupLevel = level; });
    }
    this.autoGroupColumns = next;
    // Rebuild from the current user columns (dropping auto columns from any previous grouping). A
    // surviving auto-group column keeps its runtime position, like the tree hierarchy column.
    const userColumns = this.columns.filter(
      (c) => !c.isLeadingUtilityColumn() && (!c.isAutoGroupColumn() || next.includes(c)),
    );
    if (treeData) {
      const existingTreeColumn = userColumns.find(c => c.isTreeColumn());
      this.updateColumns(existingTreeColumn ? userColumns : [this.createTreeColumn(), ...userColumns]);
    } else {
      this.updateColumns(userColumns.filter(c => !c.isTreeColumn()));
    }
  }

  getAutoGroupColumns(): Column[] {
    return this.autoGroupColumns;
  }

  /**
   * The live auto-group column for a public colId. Internal columns are registered by instanceID
   * only (see `registerColumns`), and the auto-group instance carries a fresh UUID per grid, so its
   * colId is the only durable handle a saved view has on it — while sorting it is an ordinary,
   * capturable user gesture. Resolved against the columns actually in the layout, so a state
   * captured under `singleColumn` grouping restores nothing under `groupRows` / `multipleColumns`,
   * where no such column exists. Sibling of `getPivotResultLeaf`, which exists for the same reason.
   */
  getAutoGroupColumnByColId(colId: string): Column | undefined {
    return this.autoGroupColumns.find(col => col.colId === colId);
  }

  isPivotDisplayActive(): boolean {
    return this.pivotDisplayActive;
  }

  /** The stashed source user columns while pivot display is active (empty otherwise). */
  getPivotSourceColumns(): Column[] {
    return this.pivotSourceStash.slice();
  }

  /**
   * Visible leaf descendants of the stashed source columns — what quick filter searches. Visible
   * means what the user can actually see: `hidden` *and* the `columnGroupShow` collapse state,
   * so a quick filter cannot match a row on a value no expanded group is showing.
   */
  getPivotSourceLeaves(): Column[] {
    return this.pivotSourceStash.flatMap(col => col.getVisibleLeaves());
  }

  /** Current generated pivot column roots (empty when pivot display is off). */
  getPivotResultRoots(): Column[] {
    return this.pivotResultRoots.slice();
  }

  /**
   * The live generated value leaf carrying this generated colId, or undefined when pivot display
   * is off or the current discovery has no such column. Generated columns are internal, so they
   * never enter the public colId lookups — this is the only way a `pv:` id (a captured sort, an
   * API argument) reaches its live instance, and it deliberately resolves nothing once the pivot
   * layout is gone. Canonical roots, not the displayed tree: a manual arrangement only reorders
   * these same leaf instances.
   */
  getPivotResultLeaf(colId: string): Column | undefined {
    const find = (cols: Column[]): Column | undefined => {
      for (const col of cols) {
        if (col.children.length > 0) {
          const hit = find(col.children);
          if (hit) return hit;
        } else if (col.colId === colId) return col;
      }
      return undefined;
    };
    return find(this.pivotResultRoots);
  }

  /**
   * Reconcile the generated pivot columns against freshly-discovered defs and swap the layout to
   * pivot display (stashing the source columns on first activation). Instances are reused from
   * the session registry by colId, so widths and live SortModel references survive
   * re-discoveries. Returns generated leaf colId → instanceID plus whether the layout actually
   * changed — an identical discovery (same ids and labels) is a no-op, so per-request reconciles
   * don't thrash the header. `force` rebuilds anyway: the signature cannot see what generated
   * columns inherit from their sources (formatter, formatter options, type), so a source column
   * redefined in place takes it.
   */
  setPivotResultColumns(defs: ColDef[], force = false): { resolution: Map<string, string>; changed: boolean } {
    if (!this.pivotDisplayActive) this.enterPivotDisplay();
    const signature = this.pivotDefsSignature(defs);
    if (!force && signature === this.pivotLayoutSignature) {
      return { resolution: new Map(this.pivotResolutionCache), changed: false };
    }

    const context: ColumnReuseContext = { byColId: new Map(), byKey: new Map(), used: new Set() };
    for (const col of this.pivotResultRegistry.values()) {
      this.addReusableColumn(context.byColId, col.colId, col);
    }
    // claimReusableColumn skips internal columns only through createReuseContext; the registry
    // context feeds buildColumns directly, so generated (internal) instances are reclaimed here.
    const roots = this.buildColumns(defs, undefined, "pv", context);

    const resolution = new Map<string, string>();
    const register = (col: Column) => {
      this.pivotResultRegistry.set(col.colId, col);
      if (col.children.length === 0) resolution.set(col.colId, col.instanceID);
      else col.children.forEach(register);
    };
    roots.forEach(register);

    this.pivotResultRoots = roots;
    this.pivotLayoutSignature = signature;
    this.pivotResolutionCache = new Map(resolution);
    this.rebuildPivotLayout();
    return { resolution, changed: true };
  }

  /**
   * Enter (bare, before any discovery) or exit pivot display. Exiting restores the stashed source
   * columns exactly; the caller re-runs setRowGroupColumns afterwards so the group display mode
   * (and its auto columns) resynthesize for the non-pivot world.
   */
  setPivotDisplay(active: boolean): void {
    if (active === this.pivotDisplayActive) return;
    if (active) {
      this.enterPivotDisplay();
      this.rebuildPivotLayout();
      return;
    }
    this.pivotDisplayActive = false;
    this.pivotResultRoots = [];
    this.pivotLayoutSignature = null;
    this.pivotResolutionCache = new Map();
    // Drop the pivot-forced auto column from the layout; the caller re-runs setRowGroupColumns
    // right after, which resynthesizes it (same instance — see getAutoGroupColumn) if grouping is
    // still active in a display mode that wants one.
    this.autoGroupColumns = [];
    const restore = this.pivotSourceStash;
    this.pivotSourceStash = [];
    this.updateColumns(restore);
  }

  private enterPivotDisplay(): void {
    this.pivotDisplayActive = true;
    this.pivotSourceStash = this.columns.filter(
      (c) => !c.isLeadingUtilityColumn() && !c.isAutoGroupColumn() && !c.isPivotResultColumn(),
    );
    this.pivotResultRoots = [];
    this.pivotLayoutSignature = null;
    this.pivotResolutionCache = new Map();
  }

  /**
   * Whether the pivot has any role filled (see GridCore.isPivotConfigured). An unconfigured pivot
   * displays no columns at all, so the flag has to reach the layout build. Returns whether the
   * layout was rebuilt, so the core knows when to announce the column change.
   */
  setPivotConfigured(configured: boolean): boolean {
    if (configured === this.pivotConfigured) return false;
    this.pivotConfigured = configured;
    if (!this.pivotDisplayActive) return false;
    this.rebuildPivotLayout();
    return true;
  }

  // A configured pivot display always shows the singleColumn auto-group column: it labels the
  // row-group tree, including the synthesized "Total" row of an ungrouped pivot. With no role
  // filled there is no tree to label and no generated column to sit beside it, so the layout is
  // empty — the blank canvas a fresh pivot opens on. The displayed generated tree is DERIVED per
  // rebuild — canonical roots, or the manual arrangement laid over them — so the canonical
  // `pivotResultRoots` instances are never mutated by arranging.
  private rebuildPivotLayout(): void {
    // Generated columns are themselves proof the pivot has values, so the flag only decides the
    // roles that generate nothing (row groups, and pivot columns with no measure yet). Reading
    // both keeps a model driven without a core — the model-level tests — out of the blank state.
    if (!this.pivotConfigured && this.pivotResultRoots.length === 0) {
      this.autoGroupColumns = [];
      this.updateColumns([]);
      return;
    }
    const auto = this.getAutoGroupColumn();
    this.autoGroupColumns = [auto];
    this.updateColumns([auto, ...this.arrangedPivotRoots()]);
  }

  /**
   * Replace the manual arrangement of the generated pivot columns (displayed leaf order by
   * generated colId; null = canonical). Persisted for the session and re-applied over every
   * re-discovery — the core clears it on explicit role edits.
   */
  setPivotLeafOrder(order: string[] | null): boolean {
    const next = order && order.length > 0 ? order.slice() : null;
    const same = (next == null && this.pivotLeafOrder == null)
      || (next != null
        && this.pivotLeafOrder != null
        && next.length === this.pivotLeafOrder.length
        && next.every((id, i) => id === this.pivotLeafOrder![i]));
    if (same) return false;
    this.pivotLeafOrder = next;
    if (this.pivotDisplayActive) this.rebuildPivotLayout();
    return true;
  }

  getPivotLeafOrder(): string[] | null {
    return this.pivotLeafOrder ? this.pivotLeafOrder.slice() : null;
  }

  /** The displayed generated pivot leaf colIds, in display order (empty when pivot display is off). */
  getDisplayedPivotLeafOrder(): string[] {
    const out: string[] = [];
    this.walkColumns((col) => {
      if (col.children.length === 0 && col.isPivotResultColumn()) out.push(col.colId);
    });
    return out;
  }

  // The generated tree to display: canonical roots, or — with a manual arrangement — a derived
  // split tree. The arrangement is only a LEAF order; the tree falls out of it by wrapping each
  // contiguous run of leaves that share a canonical ancestor path in duplicated group columns
  // (leaf instances ride along by reference, so widths/sorts/aggregate stamping are untouched).
  private arrangedPivotRoots(): Column[] {
    if (!this.pivotLeafOrder) return this.pivotResultRoots;

    // Canonical leaves with their ancestor chains, in canonical order.
    const canonical: Array<{ leaf: Column; ancestors: Column[] }> = [];
    const collect = (col: Column, chain: Column[]) => {
      if (col.children.length > 0) {
        for (const child of col.children) collect(child, [...chain, col]);
        return;
      }
      canonical.push({ leaf: col, ancestors: chain });
    };
    for (const root of this.pivotResultRoots) collect(root, []);
    if (canonical.length === 0) return this.pivotResultRoots;

    const byColId = new Map(canonical.map(entry => [entry.leaf.colId, entry]));

    // Known leaves in arranged order; leaves the (possibly stale) order list doesn't know are
    // inserted after their nearest canonical predecessor that made it in (front if none) — a new
    // discovery lands at its canonical position relative to its surviving neighbors.
    const ordered: Array<{ leaf: Column; ancestors: Column[] }> = [];
    const placed = new Set<string>();
    for (const colId of this.pivotLeafOrder) {
      const entry = byColId.get(colId);
      if (!entry || placed.has(colId)) continue;
      ordered.push(entry);
      placed.add(colId);
    }
    for (let i = 0; i < canonical.length; i++) {
      const entry = canonical[i];
      if (placed.has(entry.leaf.colId)) continue;
      let insertAt = 0;
      for (let j = i - 1; j >= 0; j--) {
        const at = ordered.findIndex(candidate => candidate.leaf.colId === canonical[j].leaf.colId);
        if (at >= 0) { insertAt = at + 1; break; }
      }
      ordered.splice(insertAt, 0, entry);
      placed.add(entry.leaf.colId);
    }

    if (ordered.every((entry, i) => entry.leaf.colId === canonical[i].leaf.colId)) {
      return this.pivotResultRoots;
    }

    // Wrap runs: one duplicated group per contiguous stretch that shares the canonical ancestor
    // at each level. `openFragments[k]` is the current fragment for ancestor level k.
    const roots: Column[] = [];
    let previousAncestors: Column[] = [];
    let openFragments: Column[] = [];
    for (const { leaf, ancestors } of ordered) {
      let level = 0;
      while (
        level < ancestors.length
        && level < previousAncestors.length
        && previousAncestors[level].instanceID === ancestors[level].instanceID
        && openFragments[level] != null
      ) level++;
      openFragments = openFragments.slice(0, level);
      for (let k = level; k < ancestors.length; k++) {
        const fragment = ancestors[k].duplicate();
        fragment.children = [];
        if (k === 0) roots.push(fragment);
        else openFragments[k - 1].children.push(fragment);
        openFragments[k] = fragment;
      }
      if (ancestors.length === 0) roots.push(leaf);
      else openFragments[ancestors.length - 1].children.push(leaf);
      previousAncestors = ancestors;
    }
    return roots;
  }

  // Pre-order (colId, label) walk — labels participate so a formatter change repaints headers.
  private pivotDefsSignature(defs: ColDef[]): string {
    const parts: string[] = [];
    const walk = (def: ColDef) => {
      parts.push(`${def.colId}\u0000${def.label ?? ""}`);
      def.children?.forEach(walk);
    };
    defs.forEach(walk);
    return parts.join("\u0001");
  }

  // The singleColumn auto-group column def: the client's gridOptions.groupColumnDef layered over
  // the defaults. Identity and the grouping machinery stay grid-owned regardless of the client def
  // (filtering/grouping/aggregating the synthesized column has no meaningful operation).
  private buildAutoGroupColDef(): ColDef {
    return {
      ...AUTO_GROUP_COLUMN_DEF,
      label: resolveLocaleText(this.options, "groupColumn"),
      ...this.options.groupColumnDef,
      colId: AUTO_GROUP_COL_ID,
      key: AUTO_GROUP_COL_ID,
      children: undefined,
      groupable: false,
      aggregatable: false,
      pivotable: false,
      filter: false,
      __internalRole: "autoGroup",
    } as ColDef;
  }

  // Synthesize the auto-group column, reusing the live instance across regroups. Reuse keeps the
  // instanceID stable, so an active sort on the group column (and its user-resized width) survives
  // grouping changes and colDef swaps; def-driven props (label, width, pinned, flags) re-apply.
  private getAutoGroupColumn(): Column {
    // `keptAutoGroupColumn` carries the instance across layouts that momentarily drop it (the
    // pivot-display exit), so its instanceID — and any sort or resize state addressed by it —
    // survives a pivot roundtrip exactly like it survives regroups.
    const existing = this.autoGroupColumns[0] ?? this.keptAutoGroupColumn;
    if (existing) {
      existing.updateFromColDef(this.buildAutoGroupColDef(), "auto-group");
      this.keptAutoGroupColumn = existing;
      return existing;
    }
    this.keptAutoGroupColumn = new Column(this.buildAutoGroupColDef(), "auto-group");
    return this.keptAutoGroupColumn;
  }

  getHierarchyColumn(): Column | undefined {
    return this.columns.find(col => col.isTreeColumn()) ?? this.autoGroupColumns[0];
  }

  private getRowNumberColumn(): Column {
    if (this.rowNumberColumn) {
      this.rowNumberColumn.updateFromColDef({ ...ROW_NUMBER_COLUMN_DEF }, "row-number");
      return this.rowNumberColumn;
    }
    this.rowNumberColumn = new Column({ ...ROW_NUMBER_COLUMN_DEF }, "row-number");
    return this.rowNumberColumn;
  }

  private getCheckboxColumn(): Column {
    // Keep the live pinned state across every layout rebuild. The checkbox definition is static;
    // reapplying it here would silently snap a user-unpinned/right-pinned checkbox back to left.
    if (this.checkboxColumn) return this.checkboxColumn;
    this.checkboxColumn = new Column({
      ...CHECKBOX_COLUMN_DEF,
      pinned: this.options.rowSelectionCheckboxColumnPinned ?? undefined,
      __pinnable: this.options.rowSelectionCheckboxColumnPinnable,
      showColumnMenu: this.options.rowSelectionCheckboxColumnPinnable,
      columnContextMenu: this.options.rowSelectionCheckboxColumnPinnable,
    } as ColDef, "checkbox");
    return this.checkboxColumn;
  }

  /** Reconcile the optional selection-checkbox column without recreating user columns. */
  updateSelectionCheckboxColumn(): void {
    if (this.checkboxColumn) {
      this.checkboxColumn.pinned = this.options.rowSelectionCheckboxColumnPinned;
      this.checkboxColumn.pinnable = this.options.rowSelectionCheckboxColumnPinnable;
      this.checkboxColumn.showColumnMenu = this.options.rowSelectionCheckboxColumnPinnable;
      this.checkboxColumn.columnContextMenu = this.options.rowSelectionCheckboxColumnPinnable;
    }
    // withInternalColumns removes the old utility-column occurrence and conditionally inserts the
    // same instance again, preserving every user column and its runtime state.
    this.updateColumns(this.columns);
  }

  private computeBaselineWidths(measureCtx: ITextMeasurer, params: TextMeasureParams): void {
    const walk = (columns: Column[]): number => {
      let totalWidth = 0;
      for (const col of columns) {
        if (col.children.length === 0) {
          totalWidth += col.computedWidth;
          continue;
        }
        const totalChildrenWidth = walk(col.getVisibleChildren());
        col.computedWidth = this.getColumnContentWidth(col, measureCtx, params);
        const colWidth = Math.max(col.computedWidth, totalChildrenWidth);
        this.baselineWidths.set(col.instanceID, { width: col.computedWidth, totalChildrenWidth });
        totalWidth += colWidth;
      }
      return totalWidth;
    }
    walk(this.columns);
  }

  computeColumnWidths(measureCtx: ITextMeasurer, params: TextMeasureParams, rows: IRowNode[]): void {
    for (const col of this.leaves) {
      this.computeColumnWidth(col, measureCtx, params, rows, { honourDeclaredWidth: true });
    }
    this.computeBaselineWidths(measureCtx, params);
    const walk = (columns: Column[]) => {
      for (const col of columns) {
        if (col.children.length === 0) continue;
        walk(col.getVisibleChildren());
        const baselineWidth = this.baselineWidths.get(col.instanceID);
        if (!baselineWidth) continue;
        if (baselineWidth.width > baselineWidth.totalChildrenWidth) {
          this.resizeActualColumn(col, baselineWidth.width);
        }
      }
    }
    walk(this.columns);
    this.updateParentColumnWidthsForAll();
  }

  private getColumnContentWidth(col: Column, measureCtx: ITextMeasurer, params: TextMeasureParams): number {
    // 16px padding + 104px for the header affordances: sort arrow, its (possible) multi-sort priority
    // badge, and the filter & menu buttons. The badge is included even for single-sort columns so an
    // auto-sized column never clips the sort button once a priority number appears.
    return measureCtx.measure(col.label, params?.headerFont ?? "500 14px Arial") + 120;
  }

  /**
   * Sizes one leaf column.
   *
   * Precedence: a user resize (`resizedWidth`) always wins. Otherwise, on an implicit pass (data
   * load, `autosizeColumnsOnDataChange`, grouping, an added column: `honourDeclaredWidth: true`) a
   * declared `ColDef.width` is the column's width, clamped only by the column's own
   * `minWidth`/`maxWidth`; only columns without a declared width are measured. An explicit
   * fit-to-content (header double-click / `columnAutosize`, the default here) measures content even
   * when a width is declared. Measured widths are floored by `minResizeWidth` and capped by
   * `maxColumnWidth`, with the column's own `minWidth`/`maxWidth` taking precedence.
   */
  computeColumnWidth(
    col: Column,
    measureCtx: ITextMeasurer,
    params: TextMeasureParams,
    rows: IRowNode[],
    opts?: { honourDeclaredWidth?: boolean },
  ): void {
    // A flexing column's width is the flex layout's (applyFlexLayout, re-run after every pass
    // that sizes columns): content measurement would only be overwritten.
    if (this.isFlexing(col)) return;
    // A user-set width wins over content measurement so hand-sized columns don't snap back on the
    // implicit recomputes triggered by column-state actions. Explicit "fit to content" clears this.
    if (col.resizedWidth != null) {
      col.computedWidth = col.resizedWidth;
      return;
    }

    if (col.isInternal()) {
      col.computedWidth = col.width || col.computedWidth;
      return;
    }

    const declared = col.width != null && Number.isFinite(col.width) && col.width > 0 ? col.width : undefined;
    if (declared != null && opts?.honourDeclaredWidth) {
      col.computedWidth = this.clampToColumnBounds(col, declared);
      return;
    }

    if (col.cellRenderer) {
      // Rendered content can't be measured: keep the declared width, else a 200px default.
      col.computedWidth = declared != null ? this.clampToColumnBounds(col, declared) : this.clampAutoWidth(col, 200);
      return;
    }

    let maxWidth = this.getColumnContentWidth(col, measureCtx, params);

    let longestText = "";
    let longestRow: IRowNode | undefined;
    for (let i = 0; i < rows.length; i++) {
      const value = this.cellValueForWidth(col, rows[i]);
      if (value && String(value).length > longestText.length) {
        longestText = String(value);
        longestRow = rows[i];
      }
    }
    if (longestText.length > 0 && longestRow) {
      longestText = col.formatValue(this.cellValueForWidth(col, longestRow), longestRow);
      const longestWidth = this.measureText(longestText, measureCtx, params?.cellFont ?? "14px Arial");
      if (longestWidth > maxWidth) {
        maxWidth = longestWidth;
      }
    }

    col.computedWidth = this.clampAutoWidth(col, maxWidth);
  }

  // Bounds for a declared width: only the column's own minWidth/maxWidth apply (the grid-wide
  // minResizeWidth/maxColumnWidth limit auto-sizing, not an explicit width).
  private clampToColumnBounds(col: Column, width: number): number {
    let w = width;
    if (col.minWidth != null && Number.isFinite(col.minWidth)) w = Math.max(w, col.minWidth);
    if (col.maxWidth != null && Number.isFinite(col.maxWidth)) w = Math.min(w, col.maxWidth);
    return w;
  }

  // Bounds for a content-measured width: floored by minResizeWidth (or the column's larger
  // minWidth), capped by maxColumnWidth unless the column declares its own maxWidth. The column's
  // maxWidth wins over the floor when the two conflict. Mirrors the bounds the resize path uses.
  private clampAutoWidth(col: Column, width: number): number {
    const gridMin = this.options.minResizeWidth;
    const lo = Math.max(gridMin, col.minWidth != null && Number.isFinite(col.minWidth) ? col.minWidth : gridMin);
    const hi = col.maxWidth != null && Number.isFinite(col.maxWidth) ? col.maxWidth : this.options.maxColumnWidth;
    return Math.min(Math.max(width, lo), hi);
  }

  // The value a cell in this column would display for width measurement. Group rows show their
  // per-group aggregate value for the column (not the column's raw value, which is absent on the
  // synthetic group node) so aggregate totals get room to fit.
  private cellValueForWidth(col: Column, row: IRowNode): any {
    if (row.isGroup || isTreeAggregateCell(col, row)) return row.aggregateValues?.[col.instanceID];
    return col.getValue(row);
  }

  /**
   * Record the centre viewport width flex columns share. Returns whether it changed; the caller
   * then re-runs {@link applyFlexLayout}. Non-positive / non-finite widths (an unlaid-out grid) are
   * ignored, keeping the last real measurement.
   */
  setFlexViewportWidth(width: number): boolean {
    if (!Number.isFinite(width) || width <= 0) return false;
    const next = Math.floor(width);
    if (next === this.flexViewportWidth) return false;
    this.flexViewportWidth = next;
    return true;
  }

  getFlexViewportWidth(): number {
    return this.flexViewportWidth;
  }

  /** Whether this column's width is currently decided by the flex layout: a visible centre leaf
   * with a flex weight, once a viewport width is known. */
  isFlexing(col: Column): boolean {
    if (this.flexViewportWidth <= 0 || col.getFlex() == null || !col.isVisible()) return false;
    return this.centerLeaves.includes(col);
  }

  /**
   * Lay the flex columns of the centre section out against the recorded viewport width: they share
   * what the visible non-flex centre leaves leave over, by flex weight, within each one's bounds
   * (`minWidth` floored by `minResizeWidth`, and `maxWidth` — the bounds the resize path clamps an
   * explicit width to; `maxColumnWidth` caps auto-sizing only, so it does not apply). Group widths
   * are rolled up after. Returns the instance ids of the leaves whose width changed (none when no
   * viewport is known or nothing flexes).
   */
  applyFlexLayout(): string[] {
    const available = this.flexViewportWidth;
    if (available <= 0) return [];
    const visible = this.centerLeaves.filter(col => col.isVisible());
    const flexing = visible.filter(col => col.getFlex() != null);
    if (flexing.length === 0) return [];
    let fixed = 0;
    for (const col of visible) if (col.getFlex() == null) fixed += col.computedWidth;
    const gridMin = this.options.minResizeWidth;
    const widths = distributeFlexWidths(available - fixed, flexing.map(col => ({
      flex: col.getFlex()!,
      min: Math.max(gridMin, col.minWidth != null && Number.isFinite(col.minWidth) ? col.minWidth : gridMin),
      max: col.maxWidth != null && Number.isFinite(col.maxWidth) ? col.maxWidth : Infinity,
    })));
    const changed: string[] = [];
    flexing.forEach((col, i) => {
      if (col.computedWidth === widths[i]) return;
      col.computedWidth = widths[i];
      changed.push(col.instanceID);
    });
    if (changed.length > 0) this.updateParentColumnWidthsForAll();
    return changed;
  }

  /**
   * Turn flex off for these columns' leaves (an explicit resize / auto-size makes a column fixed,
   * the way AG Grid does): visible leaves of a group. Returns whether any leaf had a flex weight.
   */
  clearFlex(cols: Iterable<Column>): boolean {
    let cleared = false;
    for (const col of cols) {
      for (const leaf of col.children.length > 0 ? col.getVisibleLeaves() : [col]) {
        if (leaf.getFlex() == null) continue;
        leaf.flexOverride = null;
        cleared = true;
      }
    }
    return cleared;
  }

  updateParentColumnWidth(col: Column): void {
    if (col.children.length === 0) return;
    let totalWidth = 0;
    for (const child of col.getVisibleChildren()) {
      this.updateParentColumnWidth(child);
      totalWidth += child.computedWidth;
    }
    col.computedWidth = totalWidth;
  }

  updateParentColumnWidthsForAll(): void {
    for (const col of this.columns) {
      this.updateParentColumnWidth(col);
    }
  }

  private measureText(text: string, measureCtx: ITextMeasurer, font: string, padding: number = 16): number {
    return measureCtx.measure(text ?? "", font) + padding;
  }

  identifyComparatorsFor(columns: Column[], rows: IRowNode[]): void {
    for (const col of columns) {
      const visibleLeaves = col.getVisibleLeaves();
      for (const child of visibleLeaves) {
        this.identifyComparator(child, rows);
      }
    }
  }

  identifyComparators(rows: IRowNode[]): void {
    for (const col of this.leaves) {
      this.identifyComparator(col, rows);
    }
  }

  identifyComparator(column: Column, rows: IRowNode[]): void {
    // An explicit ColDef comparator always wins over type-based auto-derivation (and doesn't need
    // sample rows to resolve). The public comparator contract is (aValue, bValue, nodeA, nodeB) —
    // cell VALUES first — but the row model's sort passes row-data objects as the first two args, so
    // wrap it to extract each column value from the node (matching the auto-derived comparators).
    if (column.userComparator) {
      const userCmp = column.userComparator;
      column.comparator = (_a, _b, nodeA, nodeB) =>
        userCmp(column.getValue(nodeA), column.getValue(nodeB), nodeA, nodeB);
      return;
    }
    // Grid-synthesized columns (row number, checkbox, auto-group, pivot results) never get a
    // leaf-value comparator: auto-group and pivot-result sorts order group buckets in the grouping
    // stage (csrm/rowGroup.ts), where a value-from-node comparator would ignore the bucket values.
    // A column's `filter` setting has no bearing on sorting (`filter: false` used to skip this).
    if (column.isInternal() || rows.length == 0) {
      column.comparator = null;
      return;
    }

    const numericPreferred = column.isNumericType();
    const stringPreferred = column.type === "string";
    let numericLikely = false;

    if (!stringPreferred) {
      let seen = 0;
      let numericCount = 0;
      for (const row of rows) {
        const v = column.getValue(row);
        if (v == null) continue;
        seen++;
        const num = typeof v === "number" ? v : Number(v);
        if (Number.isFinite(num)) numericCount++;
      }
      numericLikely = numericPreferred || (seen > 0 && numericCount === seen);
    }

    const collator = column.getCollator();
    // The node's value when there is a node; the value handed in when there is none — a
    // server-side pivot orders its header from pivot values the server sent, with no rows behind
    // them (see finishPivotDiscovery).
    const valueOf = (value: any, node: IRowNode | undefined) => (node ? column.getValue(node) : value);
    const comparator = numericLikely
      ? (a: any, b: any, nodeA: IRowNode, nodeB: IRowNode) => {
        const av = valueOf(a, nodeA), bv = valueOf(b, nodeB);
        if (av === bv) return 0;
        if (av == null) return -1;
        if (bv == null) return 1;
        return (Number(av) - Number(bv));
      }
      : (a: any, b: any, nodeA: IRowNode, nodeB: IRowNode) => {
        const av = valueOf(a, nodeA), bv = valueOf(b, nodeB);
        if (av === bv) return 0;
        if (av == null) return -1;
        if (bv == null) return 1;
        // Using collator.compare is still faster than localeCompare for mixed case and numbers
        return collator.compare(String(av), String(bv));
      };

    column.setComparator(comparator);
  }

  /**
   * Root-first path to a column. While pivot display is active the stashed source tree is searched
   * as a fallback: the stash stays addressable through every lookup map (see
   * `registerPivotStashLookups`), so anything resolving a source colId — `applyColumnState`,
   * `resizeColumn` — must be able to walk its ancestors too. Returns `[]` for an unknown id.
   */
  getAncestors(colID: string): Column[] {
    const path: Column[] = [];

    function helper(cols: Column[], targetId: string): boolean {
      for (const col of cols) {
        if (col.instanceID === targetId) {
          path.push(col);
          return true;
        }
        if (col.children) {
          if (helper(col.children, targetId)) {
            path.push(col);
            return true;
          }
        }
      }
      return false;
    }

    if (!helper(this.columns, colID) && this.pivotDisplayActive) {
      helper(this.pivotSourceStash, colID);
    }
    return path.reverse();
  }

  getColumnState(): ColumnState[] {
    // While pivoted, column state describes the STASHED source columns — the generated pivot
    // columns are derived data (internal, excluded like every internal column) and the displayed
    // layout is not what a saved view should restore.
    if (this.pivotDisplayActive) {
      const state: ColumnState[] = [];
      let order = 0;
      const leaves = this.pivotSourceStash.flatMap((col) => col.getLeaves());
      for (const col of leaves) {
        if (col.isInternal()) continue;
        state.push({
          colId: col.colId,
          widthPx: col.computedWidth,
          flex: col.getFlex() ?? null,
          pinned: col.pinned,
          hidden: col.hidden,
          order: order++,
        });
      }
      return state;
    }
    const state: ColumnState[] = [];
    // Walk section columns (not getLeaves(), which drops hidden leaves) so hidden columns are
    // captured too — otherwise a persisted layout couldn't restore a column's hidden state. Section
    // order (leading → left → center → right) mirrors the visible leaf order.
    const orderedLeaves = [
      ...this.leadingColumns,
      ...this.leftColumns,
      ...this.centerColumns,
      ...this.rightColumns,
    ].flatMap((col) => col.getLeaves());
    let order = 0;
    for (const col of orderedLeaves) {
      if (col.isInternal()) continue;
      state.push({
        colId: col.colId,
        widthPx: col.computedWidth,
        flex: col.getFlex() ?? null,
        pinned: col.pinned,
        hidden: col.hidden,
        order: order++,
      });
    }
    return state;
  }

  /**
   * Restore a previously-captured column layout (from `getColumnState`). By default this is a MERGE:
   * entries whose `colId` no longer exists are ignored, and existing columns absent from `state`
   * keep their current position and width.
   *
   * Ordering is driven by the explicit `order` field, NOT by array position:
   *  - Entries WITH `order` reposition their column to that index (remove-then-insert). Ties on the
   *    same `order` value keep their relative array order.
   *  - Entries WITHOUT `order` (and columns absent from `state`) keep their current relative
   *    position; they're only shifted to make room for the positioned columns. So a partial state
   *    like `[{ colId, pinned: "left" }]` sets the property without dragging the column to the front.
   *  A round-trip of `getColumnState()` (which stamps a dense `order` on every column) therefore
   *  reproduces the exact layout, while a hand-authored partial state only touches what it names.
   *
   * `opts.defaultState` changes how columns ABSENT from `state` are treated — this is what turns a
   * merge into an exact restore. It is applied to every current column not referenced by `state`
   * (new columns added since the state was captured, or ones deliberately omitted). Only `hidden`,
   * `pinned`, `widthPx` and `flex` are honored; `colId` / `order` / `selected` are ignored. The most common
   * use is `{ hidden: true }` — "show exactly the saved view, hide everything else". With no
   * `defaultState`, absent columns are left untouched (the merge default).
   *
   * Reuses the existing mutators so the layout stays consistent:
   *  - visibility → `col.hidden`, applied before the rebuild;
   *  - pinning → `col.pinned` (top-level columns only), bucketed by `updateColumns`;
   *  - order → columns repositioned among siblings at every group depth (see above);
   *  - width → `resizeColumn` (stamped as `resizedWidth` so it survives later autosize recomputes);
   *    skipped for a column that flexes after the apply;
   *  - flex → `col.flexOverride` (the core re-runs the flex layout when it announces the change).
   *
   * While pivot display is active this restores the STASHED SOURCE columns — the mirror of
   * `getColumnState`, which captures them. The displayed generated layout is derived data: it is
   * rebuilt from the restored sources, never addressed by the state itself.
   */
  applyColumnState(state: ColumnState[], opts?: { defaultState?: Partial<ColumnState> }): void {
    const widthOps: { col: Column; width: number }[] = [];
    const seenTop = new Set<Column>();
    // A leaf's order positions it among its siblings and contributes the minimum descendant order
    // to each ancestor group. This lets a flat ColumnState round-trip a nested column tree.
    const targetOrder = new Map<Column, { order: number; arrayIndex: number }>();

    // Apply per-column properties in array order (order-independent), and record positioning intent.
    state.forEach((s, i) => {
      const col = this.getByColId(s.colId);
      if (!col || col.isInternal()) return;
      if (s.hidden != null) col.hidden = s.hidden;
      const path = this.getAncestors(col.instanceID);
      const top = path[0] ?? col;
      // Pinning is a section property; only meaningful for a top-level column (a group pins as a
      // whole, and a lone leaf is its own top-level column).
      if (top === col && s.pinned !== undefined) col.pinned = s.pinned;
      if (s.flex !== undefined) {
        const flex = normalizeFlex(s.flex);
        if (flex != null) {
          col.flexOverride = flex;
          // Flex decides the width now; a stale manual width must not resurface if it is turned off.
          col.resizedWidth = undefined;
        } else if (col.getFlex() != null) {
          col.flexOverride = null;
          // Fixed where it stands unless the entry names a width (applied below).
          if (s.widthPx == null) col.resizedWidth = col.computedWidth;
        }
      }
      // A flexing column ignores a width: flex decides it (and resizeColumn would stamp it fixed).
      if (s.widthPx != null && col.getFlex() == null) widthOps.push({ col, width: s.widthPx });
      seenTop.add(top);
      if (s.order != null) {
        for (const node of path.length > 0 ? path : [col]) {
          const previous = targetOrder.get(node);
          if (
            !previous
            || s.order < previous.order
            || (s.order === previous.order && i < previous.arrayIndex)
          ) {
            targetOrder.set(node, { order: s.order, arrayIndex: i });
          }
        }
      }
    });

    // While pivoted the state addresses the STASHED source columns (that is what `getColumnState`
    // captures), so the whole restore targets the stash: the displayed layout is generated and is
    // re-derived from it afterwards. Walking the generated tree here would find no match for any
    // entry and `updateColumns` would wipe the pivot header.
    const pivoted = this.pivotDisplayActive;
    const topLevel = (pivoted ? this.pivotSourceStash : this.columns).filter((c) => !c.isInternal());

    // Apply defaultState to columns absent from `state` entirely. This is the escape hatch that
    // makes an exact restore possible: without it these columns keep their current layout (merge).
    const def = opts?.defaultState;
    if (def) {
      for (const top of topLevel) {
        if (seenTop.has(top)) continue;
        if (def.pinned !== undefined) top.pinned = def.pinned;
        for (const leaf of top.getLeaves()) {
          if (def.hidden != null) leaf.hidden = def.hidden;
          if (def.flex !== undefined) {
            const flex = normalizeFlex(def.flex);
            if (flex != null) {
              leaf.flexOverride = flex;
              leaf.resizedWidth = undefined;
            } else if (leaf.getFlex() != null) {
              leaf.flexOverride = null;
              if (def.widthPx == null) leaf.resizedWidth = leaf.computedWidth;
            }
          }
          if (def.widthPx != null && leaf.getFlex() == null) widthOps.push({ col: leaf, width: def.widthPx });
        }
      }
    }

    const reordered = this.applyLockOrder(this.reorderTreeByTargetOrder(topLevel, targetOrder));
    if (pivoted) {
      this.pivotSourceStash = reordered;
      this.registerPivotStashLookups();
      for (const col of reordered) this.updateParentColumnWidth(col);
      // Re-derive the displayed pivot layout so the auto-group column and the generated columns
      // stay consistent with the restored sources.
      this.rebuildPivotLayout();
    } else {
      this.updateColumns(reordered);
      this.updateParentColumnWidthsForAll();
    }

    // Widths last so they apply to the rebuilt layout (resizeColumn is a no-op for unknown ids).
    for (const { col, width } of widthOps) {
      this.resizeColumn(col.instanceID, width);
    }
  }

  private reorderTreeByTargetOrder(
    columns: Column[],
    targetOrder: Map<Column, { order: number; arrayIndex: number }>,
  ): Column[] {
    const ordered = this.reorderByTargetOrder(columns, targetOrder);
    for (const column of ordered) {
      if (column.children.length > 0) {
        column.children = this.reorderTreeByTargetOrder(column.children, targetOrder);
      }
    }
    return ordered;
  }

  // Remove-then-insert: columns WITHOUT a target order keep their current relative order; columns
  // WITH one are inserted at that index, ascending by order (ties → array order). Insertion indices
  // are clamped to the running length so out-of-range orders land at the end.
  private reorderByTargetOrder(
    topLevel: Column[],
    targetOrder: Map<Column, { order: number; arrayIndex: number }>,
  ): Column[] {
    const positioned = topLevel
      .filter((c) => targetOrder.has(c))
      .map((c) => ({ col: c, ...targetOrder.get(c)! }))
      .sort((a, b) => a.order - b.order || a.arrayIndex - b.arrayIndex);
    if (positioned.length === 0) return topLevel;

    const result = topLevel.filter((c) => !targetOrder.has(c));
    // Insert same-order columns as one block so ties preserve array order (a per-item splice at the
    // same index would reverse them).
    let i = 0;
    while (i < positioned.length) {
      let j = i;
      while (j < positioned.length && positioned[j].order === positioned[i].order) j++;
      const block = positioned.slice(i, j).map((p) => p.col);
      result.splice(Math.min(positioned[i].order, result.length), 0, ...block);
      i = j;
    }
    return result;
  }

  private resizeActualColumn(col: Column, width: number): string[] {
    const minWidth = Math.max(this.options.minResizeWidth, col.minWidth ?? this.options.minResizeWidth);
    let maxWidth = col.maxWidth ?? Number.POSITIVE_INFINITY;
    if (!Number.isFinite(maxWidth)) maxWidth = Number.POSITIVE_INFINITY;
    width = Math.min(Math.max(width, minWidth), maxWidth);

    const visibleLeaves = col.getVisibleLeaves();
    if (visibleLeaves.length > 0) {
      const childInfos = visibleLeaves.map(child => {
        const childMin = Math.max(this.options.minResizeWidth, child.minWidth ?? this.options.minResizeWidth);
        let childMax = child.maxWidth ?? this.options.maxColumnWidth;
        if (!Number.isFinite(childMax)) childMax = this.options.maxColumnWidth;
        const childWidth = Math.max(childMin, Math.min(childMax, child.width ?? width / visibleLeaves.length));
        return {
          col: child,
          min: childMin,
          max: childMax,
          width: childWidth,
        };
      });

      const currentTotal = childInfos.reduce((sum, c) => sum + c.width, 0);
      const minTotal = childInfos.reduce((sum, c) => sum + c.min, 0);
      const maxTotal = childInfos.reduce((sum, c) => sum + c.max, 0);

      // Clamp parent width to what children can support.
      width = Math.min(Math.max(width, minTotal), Math.min(maxWidth, maxTotal));

      let remaining = width - currentTotal;
      let safety = 0;
      while (Math.abs(remaining) > 0.5 && safety < 20) {
        safety++;
        const grow = remaining > 0;
        const candidates = childInfos.filter(c => {
          return grow ? c.width < c.max : c.width > c.min;
        });
        if (candidates.length === 0) break;
        const deltaPer = remaining / candidates.length;
        let applied = 0;
        for (const c of candidates) {
          const delta = grow
            ? Math.min(c.max - c.width, Math.max(1, Math.round(deltaPer)))
            : Math.max(c.min - c.width, Math.min(-1, Math.round(deltaPer)));
          c.width += delta;
          applied += delta;
        }
        remaining -= applied;
      }

      // const totalWidth = childInfos.reduce((sum, c) => sum + c.width, 0);
      let totalWidth = 0;
      for (const c of childInfos) {
        c.col.computedWidth = c.width;
        totalWidth += c.width;
      }
      width = totalWidth;
    }
    col.computedWidth = width;
    // A column outside both trees (dropped mid-flight) has no root to roll the width up into.
    const ancestors = this.getAncestors(col.instanceID);
    if (ancestors[0]) this.updateParentColumnWidth(ancestors[0]);
    return col.getVisibleLeaves().map(c => c.instanceID);
  }

  resizeColumn(colId: string, width: number): string[] {
    const col = this.resolve(colId);
    // Only the row-number column is layout-frozen; the auto-group column is a regular column whose
    // resizable/movable/pinnable behavior is driven by its (client-tunable) def like any other.
    if (!col || col.isLeadingUtilityColumn()) return [];
    const resizedLeafIds = this.resizeActualColumn(col, width);
    // Record the user-set width on each affected leaf so it survives later auto-size recomputes
    // (grouping, move, aggregate change, data refresh). Stamped here in the public entry — not in
    // resizeActualColumn, which is also used by the internal baseline rollup (not a user action).
    for (const leafId of resizedLeafIds) {
      const leaf = this.getById(leafId);
      if (leaf) leaf.resizedWidth = leaf.computedWidth;
    }
    return resizedLeafIds;
  }

  /**
   * Move a column to `targetIndex` of `section`'s visible leaves (the drag/column-panel primitive).
   * A column with `lockPosition` refuses (returns false) unless `opts.allowLocked` — pinning moves
   * a locked column between sections, where the lock order puts it back at its edge.
   */
  moveColumnTo(colId: string, targetIndex: number, section: ColumnSection, opts?: { allowLocked?: boolean }): boolean {
    const col = this.resolve(colId);
    if (!col || col.isLeadingUtilityColumn()) return false;
    if (col.lockPosition != null && !opts?.allowLocked) return false;
    const moveResult = new ColumnMove(this).applyColumnReorder(col, targetIndex, section);
    if (moveResult.length === 0) return false;
    this.updateColumns(moveResult);
    this.updateParentColumnWidthsForAll();
    return true;
  }

  /**
   * `api.moveColumns`: place the columns, in the order given, so they start at `toIndex` of the
   * order `getColumnState()` returns (hidden columns counted, internal columns not). A column
   * stays in its own section: the index is clamped to that section's range, so moving across
   * pinned sections takes `setColumnPinned`. Skipped: unknown ids, internal columns, columns with
   * their own `lockPosition`, and `movable: false` columns. Locked columns keep their edge, so an
   * index among them lands next to them. Each column is inserted before the same anchor (the
   * first other column at the target position), which keeps the given order; a column inside a
   * group leaves it the way a header drag does. Returns the instanceIDs of the columns moved.
   */
  moveColumnsToIndex(colIds: readonly string[], toIndex: number): string[] {
    const targets: Column[] = [];
    for (const id of colIds) {
      const col = this.resolve(id) ?? this.getAutoGroupColumnByColId(id);
      if (!col || col.isLeadingUtilityColumn() || col.isPivotResultColumn()) continue;
      if (col.lockPosition != null || !col.movable) continue;
      if (!targets.includes(col)) targets.push(col);
    }
    // While pivoted the displayed columns are generated; the user's own are stashed and not laid out.
    if (targets.length === 0 || !Number.isFinite(toIndex) || this.pivotDisplayActive) return [];
    const movedLeafIds = new Set(targets.flatMap(col => col.getLeaves().map(leaf => leaf.colId)));
    const remaining = this.getColumnState().filter(entry => !movedLeafIds.has(entry.colId));
    const sectionOf = (col: Column): ColumnSection => {
      const top = this.getAncestors(col.instanceID)[0] ?? col;
      return top.pinned === "left" ? "left" : top.pinned === "right" ? "right" : "center";
    };
    const index = Math.max(0, Math.floor(toIndex));
    const moved: string[] = [];
    for (const target of targets) {
      // A previous move can have replaced the instance (a move re-creates the node it relocates).
      const col = this.getById(target.instanceID);
      if (!col) continue;
      const section = sectionOf(col);
      const inSection = remaining
        .map((entry, i) => ({ col: this.getByColId(entry.colId), i }))
        .filter(entry => entry.col && sectionOf(entry.col) === section);
      let anchor: Column | null = null;
      if (inSection.length > 0) {
        const start = inSection[0].i;
        const end = inSection[inSection.length - 1].i + 1;
        const position = Math.min(Math.max(index, start), end);
        anchor = position < end ? this.getByColId(remaining[position].colId) ?? null : null;
      }
      const result = new ColumnMove(this).applyColumnReorderBefore(col, anchor, section);
      if (result.length === 0) continue;
      this.updateColumns(result);
      this.updateParentColumnWidthsForAll();
      moved.push(col.instanceID);
    }
    return moved;
  }

  setPinned(colId: string, pin: "left" | "right" | null): boolean {
    const col = this.resolve(colId);
    if (!col || col.isRowNumberColumn() || !col.pinnable) return false;

    if (col.pinned === pin) return false;

    // The selection checkbox is fixed-width and non-movable within a section, but pinning chooses
    // which section owns it. Preserve the same instance so header/menu anchors remain valid.
    if (col.isSelectionCheckboxColumn()) {
      col.pinned = pin;
      this.updateColumns(this.columns);
      return true;
    }

    if (col.isLeadingUtilityColumn()) return false;

    let targetIdx = Infinity;
    if (pin === null) {
      if (isNullOrUndefined(col.centralPosition)) {
        if (col.pinned === "left") targetIdx = 0;
      } else {
        targetIdx = col.centralPosition || 0;
      }
      if (col.children.length > 0) {
        const leaves = col.getVisibleLeaves();
        targetIdx = leaves[0].centralPosition || 0;
      }
    }

    return this.moveColumnTo(colId, targetIdx, pin || "center", { allowLocked: true });
  }

  setPinneds(colIds: string[], pin: "left" | "right" | null): string[] {
    const affectedCols = new Set<string>();
    for (const colId of colIds) {
      if (this.setPinned(colId, pin)) affectedCols.add(colId);
    }
    return Array.from(affectedCols);
  }

  toggleVisibility(colIds: string[], hidden: boolean): string[] {
    const affectedCols = new Set<Column>();
    for (const colId of colIds) {
      const col = this.resolve(colId);
      if (!col || col.isLeadingUtilityColumn()) continue;
      col.hidden = hidden;
      affectedCols.add(col);
    }
    this.updateColumns(this.columns);
    this.updateParentColumnWidthsForAll();
    return Array.from(affectedCols).map(c => c.instanceID);
  }

  toggleGroupExpansion(colId: string): boolean {
    const col = this.getById(colId);
    if (!col || col.isInternal() || col.children.length === 0) return false;
    col.groupExpandState = col.groupExpandState === "open" ? "closed" : "open";
    this.updateColumns(this.columns);
    const ancestors = this.getAncestors(colId);
    this.updateParentColumnWidth(ancestors[0]);
    return true;
  }

  /**
   * Every column group's expander state — any non-internal column with children, nested ones
   * included — in pre-order. Captured for every group, not only the ones showing an expander: the
   * expander comes and goes with the children's visibility, the state does not. Like
   * `getColumnState`, while pivot display is active this describes the STASHED source groups; the
   * generated pivot groups are derived data.
   */
  getColumnGroupState(): GridViewColumnGroupState[] {
    const state: GridViewColumnGroupState[] = [];
    this.walkColumns((col) => {
      if (col.isInternal() || col.children.length === 0) return;
      state.push({ colId: col.colId, open: col.groupExpandState === "open" });
    }, this.pivotDisplayActive ? this.pivotSourceStash : this.columns);
    return state;
  }

  /**
   * The batch form of `toggleGroupExpansion`: set the named groups' expander state, then rebuild
   * once. Unknown ids, leaves and internal columns are ignored, and a group already in the
   * requested state is not counted as changed; groups absent from the list keep their state.
   * Returns the instanceIDs of the groups whose state changed — empty means nothing was rebuilt.
   *
   * While pivot display is active the ids resolve to the stashed source groups (the lookups keep
   * them addressable), which nothing displays until the mode exits: the state is recorded on the
   * instances, and the exit's rebuild lays the source tree out with it.
   */
  setColumnGroupState(groups: GridViewColumnGroupState[]): string[] {
    const changed: Column[] = [];
    for (const entry of groups) {
      const col = this.resolve(entry.colId);
      if (!col || col.isInternal() || col.children.length === 0) continue;
      const next = entry.open ? "open" : "closed";
      if (col.groupExpandState === next) continue;
      col.groupExpandState = next;
      changed.push(col);
    }
    if (changed.length === 0) return [];
    if (!this.pivotDisplayActive) {
      this.updateColumns(this.columns);
      for (const col of changed) this.updateParentColumnWidth(this.getAncestors(col.instanceID)[0] ?? col);
    }
    return changed.map(col => col.instanceID);
  }

  /**
   * Pre-order walk of a column tree — parent before its children, siblings in order. Defaults to
   * the displayed columns; pass `roots` for another tree, which while pivot display is active means
   * `pivotSourceStash` (the user's own columns, which the lookups and reuse still address).
   *
   * The width walks are deliberately NOT built on this: they recurse through `getVisibleChildren`
   * and accumulate per level, which is a different traversal, not a callback over the same one.
   */
  walkColumns(callback: (col: Column) => void, roots: Column[] = this.columns): void {
    for (const col of roots) {
      callback(col);
      if (col.children.length > 0) this.walkColumns(callback, col.children);
    }
  }

}
