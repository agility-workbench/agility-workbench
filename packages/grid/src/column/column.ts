import { DefaultFormatterOptions, FormatterOptions, FormatterOptionsParams, getFormatterByType, resolveFormatterOptions, ValueFormatterParams, ValueParserParams } from "./formatters";
import { parseTextByType } from "./parsers";
import { readKeyPath } from "./keyPath";
import { normalizeFlex } from "./flexColumns";
import { isFalse, isNullOrUndefined, isTrue } from "../misc";
import { CellRenderer } from "../renderer/renderer";
import { builtInRendererShowsNoText, resolveCellRendererAlias } from "../cellRenderers/aliases";
import { HeaderComponent } from "../renderer/header/headerComponent";
import { TooltipComponent, TooltipComponentParams } from "../renderer/tooltip/tooltipComponent";
import { ActionFrameComponent } from "../renderer/actionFrame/actionFrameComponent";
import type { TooltipColumnOptions, ActionFrameOptions, RowPresentation } from "../interfaces/gridOptions";
import { CellEditor } from "../renderer/editing/cellEditor";
import { IRowNode } from "../interfaces/iRowNode";
import type { AggregateKind } from "../interfaces/aggregate";
import { CellClass, CellClassParams, CellStyle, ColDef, ColumnInitialFilter, ColumnMenuItemsGetter, ColumnType, EditableCallbackParams, ExporterOptions, GroupValueGetterParams, ValueSetterParams } from "../interfaces/column";
import { ComparatorFn, Filter, FilterParams } from "../interfaces/filter";
import type { SortDir } from "../interfaces/sort";
import type { SortingOrder, SortIconVisibility } from "../interfaces/gridOptions";

type InternalColumnRole = "rowNumber" | "selectionCheckbox" | "autoGroup" | "pivotResult";
type InternalColDef = ColDef & {
  __internalRole?: InternalColumnRole;
  __pinnable?: boolean;
  __groupLevel?: number;
  __treeColumn?: boolean;
  /** The grid's `defaultFormatterOptions`, stamped by the column model. */
  __formatterDefaults?: DefaultFormatterOptions;
};

export class Column {
  /** The consumer-authored definition before `defaultColDef` inheritance (tooltip precedence). */
  explicitColDef: ColDef;
  instanceID: string;
  originalInstanceID: string;
  colId: string;
  key: string;
  label: string;
  width?: number;    // fixed width
  minWidth?: number; // minimum width (resizable)
  maxWidth?: number; // maximum width (resizable)
  depth?: number;   // for hierarchical columns
  computedWidth: number = 200; // computed width (after layout)
  // Width set by an explicit user resize. When present it overrides content-based auto-measurement
  // so a hand-sized column survives grouping/move/aggregate/data-refresh recomputes. Cleared by an
  // explicit "fit to content" autosize. Undefined until the user actually drags a resize handle.
  resizedWidth?: number;
  /** `ColDef.flex` as declared (normalized: a positive finite number, else undefined). */
  declaredFlex?: number;
  /** Runtime override of {@link declaredFlex}: `null` = flex turned off (a user resize/autosize,
   * or `ColumnState.flex: null`), a number = set by `applyColumnState`, undefined = follow the
   * def. Survives instance-reusing rebuilds like `resizedWidth`; a defs reset drops it. */
  flexOverride?: number | null;
  valueGetter?: (row: any) => any;
  groupValueGetter?: (params: GroupValueGetterParams) => any;
  valueFormatter?: (params: ValueFormatterParams) => string;
  valueParser?: (params: ValueParserParams) => any;
  cellEditor?: CellEditor;
  cellEditorParams?: any;
  // Whether the editor opens in a popup; undefined lets the editor decide (ICellEditor.isPopup).
  cellEditorPopup?: boolean;
  // Whether the column can edit at all: true for `editable: true` and for a function (decided per
  // row by isCellEditable). Column-level gates (the fill handle's grip) read this.
  editable: boolean = false;
  // `ColDef.editable` as a function: the per-row decision isCellEditable consults.
  editableCallback?: (params: EditableCallbackParams) => boolean;
  valueSetter?: (params: ValueSetterParams) => boolean;
  formatterOptions?: FormatterOptions | ((params: FormatterOptionsParams) => FormatterOptions);
  /** @internal The grid-wide defaults behind {@link formatterOptions}. */
  formatterDefaults?: DefaultFormatterOptions;
  // The column's own renderer; a built-in alias is resolved to its class and a `"text"` alias is
  // normalized away (see textRendererRequested).
  cellRenderer?: CellRenderer;
  cellRendererParams?: any;
  // True when the definition asked for plain text (`cellRenderer: "text"`), which suppresses the
  // type's default renderer. Kept apart from `cellRenderer` so every reader of that field still
  // sees "no custom renderer" and measures/paints the cell as text.
  private textRendererRequested = false;
  // Custom header components (see ColDef.headerComponent / headerCellComponent). Undefined = use the
  // grid default or the built-in header.
  headerComponent?: HeaderComponent;
  headerCellComponent?: HeaderComponent;
  // Tooltip config (see ColDef). Resolved lazily by the tooltip renderer.
  tooltipField?: string;
  tooltipValueGetter?: (params: TooltipComponentParams) => string | null | undefined;
  tooltipComponent?: TooltipComponent;
  tooltipComponentParams?: any;
  tooltipOptions?: TooltipColumnOptions;
  suppressAutoTooltip?: boolean;
  headerTooltip?: string | TooltipComponent;
  // ActionFrame config (see ColDef). Resolved lazily by the ActionFrame renderer.
  actionFrameComponent?: ActionFrameComponent;
  actionFrameComponentParams?: any;
  actionFrameTrigger?: "click" | "none";
  actionFrameOptions?: ActionFrameOptions;
  actionFrameIndicator?: boolean | string | ((params: CellClassParams) => boolean);
  cellClass?: CellClass;
  cellStyle?: CellStyle;
  // Per-row horizontal span callback (see ColDef.colSpan). Undefined = never spans.
  colSpan?: (params: CellClassParams) => number;
  type: ColumnType;
  /** The deprecated `ColDef.format`: an Excel format, second to `exporterOptions.excelFormat`. */
  format?: string;
  exporterOptions?: ExporterOptions;
  children: Column[] = [];
  hidden: boolean;
  pinned?: "left" | "right" | null;
  sortable: boolean;
  filter?: Filter;
  filterParams?: FilterParams;
  groupable: boolean;
  aggregatable: boolean;
  // ColDef.aggFunc as given; validated where it is used (see defaultAggregateType).
  aggFunc?: AggregateKind;
  pivotable: boolean;
  // Orders this column's distinct values across the generated pivot header when pivoted on.
  // Undefined = the column's sort comparator (or type default); blanks always last.
  pivotComparator?: (a: any, b: any) => number;
  resizable: boolean;
  movable: boolean;
  /** `ColDef.lockPosition`, normalised: the section (or group) edge this column is held at. */
  lockPosition: "left" | "right" | null = null;
  /** `ColDef.wrapHeaderText`: the header label wraps instead of truncating. */
  wrapHeaderText: boolean = false;
  /** `ColDef.autoHeaderHeight`: the header level holding this column grows to fit its label. */
  autoHeaderHeight: boolean = false;
  /** `ColDef.wrapText`: the cell's text wraps instead of truncating. */
  wrapText: boolean = false;
  /** `ColDef.autoHeight`: rows grow to fit this column's cell content. */
  autoHeight: boolean = false;
  pinnable: boolean;
  hideable?: boolean;
  suppressColumnPanel: boolean = false;
  showColumnMenu: boolean;
  columnContextMenu: boolean;
  /** `false` vetoes the whole column menu; a function customizes its items. See {@link ColDef.columnMenu}. */
  columnMenu?: false | ColumnMenuItemsGetter;
  centralPosition?: number;
  columnGroupShow: "always" | "open" | "closed";
  openByDefault: boolean;
  groupExpandState: "open" | "closed";
  columnGroupVisible: boolean;
  exportable: boolean = true;
  // The resolved comparator used for sorting (auto-derived from type, or the user-supplied one).
  comparator: ComparatorFn | null = null;
  // User-supplied comparator from the ColDef, if any. Takes precedence over auto-derivation.
  userComparator?: ComparatorFn;
  // Initial sort seeded from the ColDef (`sort` / `sortIndex`), applied once at first column setup.
  initialSort?: SortDir;
  initialSortIndex?: number;
  // Initial grouping and filter seeded from the ColDef (`rowGroup` / `rowGroupIndex`,
  // `initialFilter`), applied once at first column setup like the initial sort.
  initialRowGroup: boolean = false;
  initialRowGroupIndex?: number;
  initialFilter?: ColumnInitialFilter;
  // Per-column overrides for sort-cycle order and resting neutral-icon visibility. Undefined = fall
  // back to the grid-level option; resolved at the point of use (cycle computation / icon render).
  sortingOrder?: SortingOrder;
  sortIconVisibility?: SortIconVisibility;
  collator?: Intl.Collator | null
  showExpander: boolean = false;
  internalRole?: InternalColumnRole;
  private treeColumn: boolean = false;
  // For a "multipleColumns" auto-group column: the grouping level (0-based) this column represents.
  // Undefined for the "singleColumn" auto-group column and all non-group columns.
  groupLevel?: number;

  constructor(public col: ColDef, idx: string = '', explicitColDef: ColDef = col) {
    this.explicitColDef = explicitColDef;
    const id = crypto.randomUUID();
    this.instanceID = id;
    this.originalInstanceID = id;
    this.colId = "";
    this.key = "";
    this.label = "";
    this.type = ColumnType.STRING;
    this.hidden = false;
    this.sortable = true;
    this.groupable = true;
    this.aggregatable = true;
    this.pivotable = true;
    this.resizable = true;
    this.movable = true;
    this.pinnable = true;
    this.showColumnMenu = true;
    this.columnContextMenu = true;
    this.columnGroupShow = "always";
    this.openByDefault = false;
    this.groupExpandState = "closed";
    this.columnGroupVisible = true;
    this.updateFromColDef(col, idx, false, explicitColDef);
  }

  updateFromColDef(
    col: ColDef,
    idx: string = '',
    preserveRuntimeState: boolean = true,
    explicitColDef: ColDef = col,
  ) {
    const previousComputedWidth = this.computedWidth;
    const previousResizedWidth = this.resizedWidth;
    const previousFlexOverride = this.flexOverride;
    const previousGroupExpandState = this.groupExpandState;
    const previousColumnGroupVisible = this.columnGroupVisible;

    this.col = col;
    this.explicitColDef = explicitColDef;
    this.colId = col.colId!;
    this.key = col.key || '';
    this.label = col.label ?? col.key ?? `Column ${idx}`;
    this.width = col.width;
    this.minWidth = col.minWidth;
    this.maxWidth = col.maxWidth;
    this.declaredFlex = normalizeFlex(col.flex);
    this.depth = col.depth || 0;
    this.valueGetter = col.valueGetter;
    this.groupValueGetter = col.groupValueGetter;
    this.valueFormatter = col.valueFormatter ? col.valueFormatter : getFormatterByType(col.type || ColumnType.STRING) || undefined;
    this.valueParser = col.valueParser;
    this.cellEditor = col.cellEditor;
    this.cellEditorParams = col.cellEditorParams;
    this.cellEditorPopup = col.cellEditorPopup;
    this.editableCallback = typeof col.editable === "function" ? col.editable : undefined;
    this.editable = this.editableCallback != null || isTrue(col.editable);
    this.valueSetter = col.valueSetter;
    this.formatterOptions = col.formatterOptions;
    this.formatterDefaults = (col as InternalColDef).__formatterDefaults;
    this.textRendererRequested = col.cellRenderer === "text";
    // A built-in alias ("link", "image", ...) resolves to its class; "text" (and an unknown name)
    // leaves no renderer. `col.cellRenderer` keeps the alias string, so the defs round-trip.
    this.cellRenderer = typeof col.cellRenderer === "string"
      ? resolveCellRendererAlias(col.cellRenderer)
      : col.cellRenderer;
    this.cellRendererParams = col.cellRendererParams;
    this.headerComponent = col.headerComponent;
    this.headerCellComponent = col.headerCellComponent;
    this.tooltipField = col.tooltipField;
    this.tooltipValueGetter = col.tooltipValueGetter;
    this.tooltipComponent = col.tooltipComponent;
    this.tooltipComponentParams = col.tooltipComponentParams;
    this.tooltipOptions = col.tooltipOptions;
    this.suppressAutoTooltip = col.suppressAutoTooltip;
    this.headerTooltip = col.headerTooltip;
    this.actionFrameComponent = col.actionFrameComponent;
    this.actionFrameComponentParams = col.actionFrameComponentParams;
    this.actionFrameTrigger = col.actionFrameTrigger;
    this.actionFrameOptions = col.actionFrameOptions;
    this.actionFrameIndicator = col.actionFrameIndicator;
    this.cellClass = col.cellClass;
    this.cellStyle = col.cellStyle;
    this.colSpan = col.colSpan;
    this.type = col.type || ColumnType.STRING;
    this.format = col.format;
    this.exporterOptions = col.exporterOptions;
    this.hidden = isTrue(col.hidden);
    this.pinned = col.pinned || null;
    this.sortable = !isFalse(col.sortable);
    this.userComparator = col.comparator;
    this.initialSort = col.sort;
    this.initialSortIndex = col.sortIndex;
    this.initialRowGroupIndex = typeof col.rowGroupIndex === "number" ? col.rowGroupIndex : undefined;
    this.initialRowGroup = isTrue(col.rowGroup) || this.initialRowGroupIndex !== undefined;
    this.initialFilter = col.initialFilter;
    this.sortingOrder = col.sortingOrder;
    this.sortIconVisibility = col.sortIconVisibility;
    this.filter = col.filter;
    this.filterParams = col.filterParams;
    this.groupable = !isFalse(col.groupable);
    this.aggregatable = !isFalse(col.aggregatable);
    this.aggFunc = col.aggFunc ?? undefined;
    this.pivotable = !isFalse(col.pivotable);
    this.pivotComparator = col.pivotComparator;
    this.resizable = !isFalse(col.resizable);
    this.movable = !isFalse(col.movable);
    this.lockPosition = col.lockPosition === "right" ? "right"
      : col.lockPosition === true || col.lockPosition === "left" ? "left"
        : null;
    this.wrapHeaderText = isTrue(col.wrapHeaderText);
    this.autoHeaderHeight = isTrue(col.autoHeaderHeight);
    this.wrapText = isTrue(col.wrapText);
    this.autoHeight = isTrue(col.autoHeight);
    this.pinnable = !isFalse((col as InternalColDef).__pinnable);
    this.hideable = !isFalse(col.hideable);
    this.suppressColumnPanel = isTrue(col.suppressColumnPanel);
    this.showColumnMenu = !isFalse(col.showColumnMenu);
    this.columnContextMenu = !isFalse(col.columnContextMenu);
    // Only `false` and a function are meaningful; anything else leaves the column at its default
    // (menu shown, built-in items) rather than silently vetoing it.
    this.columnMenu = isFalse(col.columnMenu) ? false
      : typeof col.columnMenu === "function" ? col.columnMenu
        : undefined;
    this.columnGroupShow = col.columnGroupShow === "open" ? "open" : col.columnGroupShow === "closed" ? "closed" : "always";
    this.openByDefault = isTrue(col.openByDefault);
    this.centralPosition = undefined;
    this.groupExpandState = preserveRuntimeState ? previousGroupExpandState : (isTrue(col.openByDefault) ? "open" : "closed");
    this.columnGroupVisible = preserveRuntimeState
      ? previousColumnGroupVisible
      : isNullOrUndefined(col.columnGroupShow) ? true : (isTrue(col.openByDefault) ? col.columnGroupShow === "open" : col.columnGroupShow === "closed");
    this.exportable = !isFalse(col.exportable);
    this.internalRole = (col as InternalColDef).__internalRole;
    this.treeColumn = (col as InternalColDef).__treeColumn === true;
    this.groupLevel = (col as InternalColDef).__groupLevel;
    this.updateComputedWidth();
    // Preserve a prior user resize across rebuilds that reuse this instance (grouping/move); a full
    // reset (preserveRuntimeState=false, e.g. setColumnDefs/reset) drops it back to auto-sizing.
    this.resizedWidth = preserveRuntimeState ? previousResizedWidth : undefined;
    this.flexOverride = preserveRuntimeState ? previousFlexOverride : undefined;
    if (preserveRuntimeState && this.resizedWidth != null) {
      this.computedWidth = this.resizedWidth;
    } else if (preserveRuntimeState && col.width == null) {
      this.computedWidth = previousComputedWidth;
    }
  }

  private updateComputedWidth() {
    if (this.width != null && isFinite(this.width)) {
      this.computedWidth = this.width;
    }
    if (this.minWidth != null && isFinite(this.minWidth)) {
      this.computedWidth = Math.max(this.computedWidth, this.minWidth);
    }
    if (this.maxWidth != null && isFinite(this.maxWidth)) {
      this.computedWidth = Math.min(this.computedWidth, this.maxWidth);
    }
  }

  /** The flex weight in effect (runtime override, else the def's), or undefined when not flexing.
   * Whether it actually flexes also depends on the section: only centre leaves do. Never for the
   * row-number / checkbox utility columns or a group. */
  getFlex(): number | undefined {
    if (this.children.length > 0 || this.isLeadingUtilityColumn()) return undefined;
    return this.flexOverride !== undefined ? (this.flexOverride ?? undefined) : this.declaredFlex;
  }

  isVisible(): boolean {
    return !this.hidden && this.columnGroupVisible;
  }

  isInternal(): boolean {
    return this.internalRole != null;
  }

  isRowNumberColumn(): boolean {
    return this.internalRole === "rowNumber";
  }

  isSelectionCheckboxColumn(): boolean {
    return this.internalRole === "selectionCheckbox";
  }

  /** Non-data utility columns. They never participate in cell/column selection. The row-number
   * gutter is layout-frozen; the selection-checkbox column may be pinned left/right or unpinned. */
  isLeadingUtilityColumn(): boolean {
    return this.internalRole === "rowNumber" || this.internalRole === "selectionCheckbox";
  }

  isAutoGroupColumn(): boolean {
    return this.internalRole === "autoGroup";
  }

  /** Generated pivot columns — value leaves and the pivot-value group headers above them. */
  isPivotResultColumn(): boolean {
    return this.internalRole === "pivotResult";
  }

  isTreeColumn(): boolean {
    return this.treeColumn;
  }

  /* The following props are derived from children and should not be set directly on group columns
    * - sortable
    * - groupable
    * - aggregatable
    * - resizable
    * - movable
    * - hideable
   */
  updatePropsByChildren() {
    if (this.children.length === 0) return;
    this.children.forEach(c => c.updatePropsByChildren());
    this.sortable = this.children.every(c => c.sortable);
    this.groupable = this.children.every(c => c.groupable);
    this.aggregatable = this.children.every(c => c.aggregatable);
    this.pivotable = this.children.every(c => c.pivotable);
    this.resizable = this.children.every(c => c.resizable);
    this.movable = this.children.every(c => c.movable);
    this.hideable = this.children.every(c => c.hideable);
    this.showColumnMenu = this.children.every(c => c.showColumnMenu);
    this.columnContextMenu = this.children.every(c => c.columnContextMenu);
    // A group header's menu disappears only when every column under it vetoed one. Item getters
    // are deliberately not aggregated: they are written against one column's menu, and a group
    // header's menu is not that column's.
    if (this.children.every(c => c.columnMenu === false)) this.columnMenu = false;
  }

  /** Whether the header should render the ⋮ button. `columnMenu: false` vetoes `showColumnMenu`. */
  get menuButtonEnabled(): boolean {
    return this.columnMenu !== false && this.showColumnMenu;
  }

  /** Whether right-clicking the header opens the grid's menu. `columnMenu: false` vetoes `columnContextMenu`. */
  get headerContextMenuEnabled(): boolean {
    return this.columnMenu !== false && this.columnContextMenu;
  }

  getComparator(): ComparatorFn | null {
    return this.comparator;
  }

  setComparator(comparator: ComparatorFn) {
    this.comparator = comparator;
  }

  getCollator() {
    if (!this.collator) {
      this.collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    }
    return this.collator;
  }

  getValue(row: IRowNode): any {
    if (this.valueGetter) {
      return this.valueGetter(row);
    }
    // A dot-path key ("address.city") reads the nested value unless the row has that literal key.
    return readKeyPath(row.data, this.key);
  }

  formatValue(value: any, row: IRowNode): string {
    if (this.valueFormatter) {
      return this.valueFormatter({ value, row, col: this });
    }
    if (value == null) {
      return "";
    }
    return String(value);
  }

  // Convert text headed for a cell — typed into an editor, pasted, filled, or handed to the API as
  // a string — into the value to store. The column's valueParser when it has one; otherwise the
  // built-in parser for its type (`column/parsers.ts`), so a number column never holds `"abc"`.
  // Either may return REJECT, which the commit paths treat as a veto of that one cell.
  parseValue(text: string, row: IRowNode, oldValue: any): any {
    if (this.valueParser) {
      return this.valueParser({ value: text, oldValue, row, col: this });
    }
    // The column's formatter options and display let the built-in parser read back what the
    // column itself shows ("$1,234.00", "31/01/2026"), so the grid's own copy pastes back.
    return parseTextByType(this.type, text, oldValue, {
      options: resolveFormatterOptions(this, row),
      format: (value) => this.formatValue(value, row),
    });
  }

  /** Whether this column inherits one field from `getRowPresentation`. */
  inheritsRowPresentation(
    field: "cellClass" | "cellStyle" | "tooltip" | "editable",
  ): boolean {
    const setting = this.col.inheritRowPresentation;
    if (setting === false) return false;
    if (setting == null || setting === true) return true;
    return setting[field] !== false;
  }

  /**
   * Whether this column's data cells draw the built-in checkbox (`BooleanCellRenderer`) because it
   * is a `ColumnType.BOOLEAN` column with no renderer of its own and no `cellRenderer: "text"`.
   * Such a cell shows no text (see rendersNoText).
   */
  usesDefaultCheckboxRenderer(): boolean {
    return this.type === ColumnType.BOOLEAN
      && this.cellRenderer == null
      && !this.textRendererRequested
      && !this.isInternal()
      && !this.isTreeColumn();
  }

  /**
   * Whether this column's data cells show no text because a built-in renderer draws something else:
   * the default or explicit checkbox, an image, rating stars, or a progress bar without `showValue`.
   * The quick-filter find skips these columns, since a match there would highlight text the user
   * cannot see. App renderers are assumed to show text.
   */
  rendersNoText(): boolean {
    return this.usesDefaultCheckboxRenderer()
      || builtInRendererShowsNoText(this.cellRenderer, this.cellRendererParams);
  }

  // Whether a cell in this column may be edited. Internal columns (e.g. row numbers) are never
  // editable. A row presentation may veto editing, unless this column explicitly opts out of that
  // field; row `editable: true` never enables a column whose own editable flag is false.
  // A function `editable` decides per row; it never sees a group row, and without a row (a
  // column-level question) it cannot answer, so the cell is not editable.
  isCellEditable(row?: IRowNode, rowPresentation?: RowPresentation): boolean {
    if (!this.editable || this.isInternal() || row?.isGroup) return false;
    if (this.inheritsRowPresentation("editable") && rowPresentation?.editable === false) return false;
    const callback = this.editableCallback;
    if (!callback) return true;
    if (!row) return false;
    return callback({
      node: row,
      data: row.data,
      colDef: this.col,
      colId: this.colId,
      value: this.getValue(row),
    }) === true;
  }

  /**
   * Whether this column paints a row-drag grip on `row` (`ColDef.rowDrag`). Read live from the
   * definition; the row-level gate (`isRowDraggable`, group/footer/pinned rows) is the core's.
   */
  showsRowDragHandle(row: IRowNode): boolean {
    const rowDrag = this.col.rowDrag;
    if (this.isInternal() || !rowDrag) return false;
    if (rowDrag === true) return true;
    if (typeof rowDrag !== "function") return false;
    return rowDrag({ node: row, data: row.data, colDef: this.col, colId: this.colId }) === true;
  }

  /** Whether the definition asks for a row-drag grip at all (true, or a per-row function). */
  hasRowDrag(): boolean {
    return !this.isInternal() && (this.col.rowDrag === true || typeof this.col.rowDrag === "function");
  }

  duplicate(): Column {
    const dup = new Column({ ...this.col, label: this.label }, "", this.explicitColDef);
    dup.children = this.children.slice();
    dup.originalInstanceID = this.originalInstanceID;
    dup.valueFormatter = this.valueFormatter;
    dup.valueParser = this.valueParser;
    dup.cellEditor = this.cellEditor;
    dup.cellEditorParams = this.cellEditorParams;
    dup.cellEditorPopup = this.cellEditorPopup;
    dup.headerComponent = this.headerComponent;
    dup.headerCellComponent = this.headerCellComponent;
    dup.tooltipField = this.tooltipField;
    dup.tooltipValueGetter = this.tooltipValueGetter;
    dup.tooltipComponent = this.tooltipComponent;
    dup.tooltipComponentParams = this.tooltipComponentParams;
    dup.tooltipOptions = this.tooltipOptions;
    dup.suppressAutoTooltip = this.suppressAutoTooltip;
    dup.headerTooltip = this.headerTooltip;
    dup.actionFrameComponent = this.actionFrameComponent;
    dup.actionFrameComponentParams = this.actionFrameComponentParams;
    dup.actionFrameTrigger = this.actionFrameTrigger;
    dup.actionFrameOptions = this.actionFrameOptions;
    dup.actionFrameIndicator = this.actionFrameIndicator;
    dup.cellClass = this.cellClass;
    dup.cellStyle = this.cellStyle;
    dup.editable = this.editable;
    dup.editableCallback = this.editableCallback;
    dup.valueSetter = this.valueSetter;
    dup.showColumnMenu = this.showColumnMenu;
    dup.columnContextMenu = this.columnContextMenu;
    dup.columnMenu = this.columnMenu;
    dup.collator = this.collator;
    dup.comparator = this.comparator;
    dup.userComparator = this.userComparator;
    dup.groupExpandState = this.groupExpandState;
    dup.columnGroupVisible = this.columnGroupVisible;
    dup.computedWidth = this.computedWidth;
    dup.resizedWidth = this.resizedWidth;
    dup.flexOverride = this.flexOverride;
    dup.showExpander = this.showExpander;
    return dup;
  }

  isComputableType(): boolean {
    return this.type === ColumnType.NUMBER || this.type === ColumnType.DATE || this.type === ColumnType.CURRENCY;
  }

  isNumericType(): boolean {
    return this.type === ColumnType.NUMBER || this.type === ColumnType.CURRENCY;
  }

  getVisibleChildren(): Column[] {
    return this.children.filter(c => !c.hidden && c.columnGroupVisible);
  }

  getLeaves(): Column[] {
    const leaves: Column[] = [];
    const walk = (col: Column) => {
      if (col.children.length === 0) leaves.push(col);
      for (const child of col.children) {
        walk(child);
      }
    };
    walk(this);
    return leaves;
  }

  // Get all visible leaf columns under this column (including itself if it's a leaf)
  getVisibleLeaves(): Column[] {
    const leaves: Column[] = [];
    const walk = (col: Column) => {
      if (col.hidden || !col.columnGroupVisible) return;
      if (col.children.length === 0) leaves.push(col);
      for (const child of col.children) {
        walk(child);
      }
    };
    walk(this);
    return leaves;
  }

}
