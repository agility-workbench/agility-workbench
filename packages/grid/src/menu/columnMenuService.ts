import { ColumnType } from "../interfaces/column";
import type { GridLocaleKey, LocaleTextResolver } from "../interfaces/locale";
import {
  AGGREGATE_TYPE_LABELS,
  AggregateKind,
  AggregateModel,
  AggregateType,
  aggregateTypeLabel,
} from "../interfaces/aggregate";
import { MenuItem } from "../interfaces/menuItem";
import { ColumnMenuContext } from "./context";
import { IGridCore } from "../interfaces";
import { Column } from "../column/column";
import { isColumnPanelAvailable, resolveColumnPanelOptions } from "../interfaces/gridOptions";

type CapSummary = {
  sortable: boolean;
  groupable: boolean;
  aggregatable: boolean;
  pivotable: boolean;
  hideable: boolean;
  pinnable: boolean;
  resizable: boolean;
  pinning: "left" | "right" | "mixed" | null;
  sortDir: "asc" | "desc" | "mixed" | null;
  aggType: string;
  aggregated: boolean;
  colType?: ColumnType;
  exportable: boolean;
};

/** One aggregate type a column admits, as the menus present it. */
export interface AggregateChoice {
  /** Menu item id, stable per type (`aggSum`, `aggAvg`, …). */
  id: string;
  /** A built-in type, or a custom function's name (`GridOptions.aggFuncs`). */
  type: AggregateKind;
  icon?: string;
}

type GroupMenuItem = MenuItem & {
  command: "group.setMany";
  payload: { colIDs: string[] };
};

/**
 * Display names for the built-in aggregate types, shared by the menus and the column panel's role
 * chips. Re-exported from `interfaces/aggregate`, which owns it; custom names label themselves
 * (see `aggregateTypeLabel`).
 */
export { AGGREGATE_TYPE_LABELS };

/** Column-scoped export hooks, injected once the renderer's ExportRenderer exists. */
export interface ColumnMenuExportTarget {
  exportColumnCSV: (columnIDs: string[]) => void;
  exportColumnXLSX: (columnIDs: string[]) => void;
}

export interface ColumnPanelMenuTarget {
  openColumnPanel: () => void;
}

export class ColumnMenuService {
  private exporter: ColumnMenuExportTarget | null = null;
  private columnPanelTarget: ColumnPanelMenuTarget | null = null;

  constructor(private core: IGridCore) { }

  private readonly t: LocaleTextResolver = (key, values) => this.core.getLocaleText(key, values);

  /** Wire the export target. Called by the renderer after its ExportRenderer is constructed. */
  setExportTarget(exporter: ColumnMenuExportTarget) {
    this.exporter = exporter;
  }

  setColumnPanelTarget(target: ColumnPanelMenuTarget) {
    this.columnPanelTarget = target;
  }

  buildDefaultColumnMenu(ctx: ColumnMenuContext): MenuItem[] {
    const cap = this.summarize(ctx);
    const items: MenuItem[] = [];

    const colIDs = [...ctx.colIds];
    if (!colIDs.includes(ctx.targetColId)) colIDs.push(ctx.targetColId);
    const multi = colIDs.length > 1;
    const s = (one: GridLocaleKey, many: GridLocaleKey) => this.t(multi ? many : one);

    // A multi-column menu acts on the selection rather than on the header that opened it, and
    // pluralized labels alone are a weak signal for that. Name the scope up front so the menu can
    // never be read as being about one column. Single-column menus need no caption — the header
    // the menu is anchored to already says which column it is about.
    if (multi) {
      items.push(
        { id: "selectionScope", isLabel: true, label: this.describeScope(colIDs) },
        { isSeparator: true },
      );
    }

    if (cap.sortable) {
      if (cap.sortDir === "asc") {
        items.push({ id: "sortDesc", label: this.t("sortDescending"), left: "icon-desc", command: "sort.setMany", payload: { colIDs, dir: "desc" } });
      } else if (cap.sortDir === "desc") {
        items.push({ id: "sortAsc", label: this.t("sortAscending"), left: "icon-asc", command: "sort.setMany", payload: { colIDs, dir: "asc" } });
      } else {
        items.push(
          { id: "sortAsc", label: this.t("sortAscending"), left: "icon-asc", command: "sort.setMany", payload: { colIDs, dir: "asc" } },
          { id: "sortDesc", label: this.t("sortDescending"), left: "icon-desc", command: "sort.setMany", payload: { colIDs, dir: "desc" } }
        );
      }
      if (cap.sortDir !== null) items.push({ id: "sortClear", label: s("clearSort", "clearSorts"), left: "icon-sort-clear", command: "sort.setMany", payload: { colIDs, dir: null } });
      items.push({ isSeparator: true });
    }
    if (cap.hideable) {
      items.push({ id: "hideColumns", label: s("hideColumnMenu", "hideColumnsMenu"), left: "icon-col-hide", command: "column.hideMany", payload: { colIDs } });
      items.push({ isSeparator: true });
    }
    items.push(...this.getGroupMenuItems(colIDs, ctx.targetColId, cap.groupable, s));
    items.push(...this.getPivotMenuItems(colIDs, ctx.targetColId, cap.pivotable, s));
    items.push(...this.getAggregateMenuItems(colIDs, cap, s));
    if (cap.pinnable && cap.pinning !== "mixed") {
      if (items.length > 0) {
        items.push({ isSeparator: true });
      }
      const pinMenus: MenuItem[] = [];
      if (cap.pinning === "left") {
        pinMenus.push({ id: "unpinColumns", label: s("unpinColumn", "unpinColumns"), command: "column.pinMany", payload: { colIDs, pinned: null } });
      } else {
        pinMenus.push({ id: "pinLeft", label: this.t("pinLeft"), command: "column.pinMany", payload: { colIDs, pinned: "left" } });
      }
      if (cap.pinning === "right") {
        pinMenus.push({ id: "unpinColumns", label: s("unpinColumn", "unpinColumns"), command: "column.pinMany", payload: { colIDs, pinned: null } });
      } else {
        pinMenus.push({ id: "pinRight", label: this.t("pinRight"), command: "column.pinMany", payload: { colIDs, pinned: "right" } });
      }
      items.push({ id: "pinning", label: s("pinColumnMenu", "pinColumnsMenu"), left: "icon-pin", subMenu: pinMenus });
    }
    // Sizing and layout: fit the column(s) — or every column — to their content, or undo every
    // resize, move, pin and hide since the column definitions arrived.
    const sizing: MenuItem[] = [];
    if (cap.resizable) {
      sizing.push({ id: "autosizeColumns", label: s("autosizeColumnMenu", "autosizeColumnsMenu"), command: "column.autosizeMany", payload: { colIDs } });
    }
    sizing.push(
      { id: "autosizeAllColumns", label: this.t("autosizeAllColumnsMenu"), command: "column.autosizeAll" },
      { id: "resetColumns", label: this.t("resetColumnsMenu"), command: "column.resetState" },
    );
    if (items.length > 0 && !items[items.length - 1].isSeparator) items.push({ isSeparator: true });
    items.push(...sizing);
    if (cap.exportable) {
      const exportItems = this.getExportMenuItems(colIDs);
      if (exportItems.length > 0) {
        if (items.length > 0) {
          items.push({ isSeparator: true });
        }
        items.push({ id: "export", label: this.t("export"), left: "icon-export", subMenu: exportItems });
      }
    }
    const panelOptions = resolveColumnPanelOptions(this.core.getOptions().columnPanel);
    if (isColumnPanelAvailable(panelOptions, this.core.getPivotMode()) && panelOptions.trigger === "menu") {
      if (items.length > 0 && !items[items.length - 1].isSeparator) {
        items.push({ isSeparator: true });
      }
      items.push({
        id: "manageColumns",
        label: this.t("manageColumns"),
        command: "columnPanel.open",
      });
    }

    if (ctx.colIds.length > 1) {
      items.unshift({ id: "clearSelection", label: this.t("clearSelection"), disabled: true });

      if (cap.colType === ColumnType.NUMBER || cap.colType === ColumnType.CURRENCY) {
        items.push({ isSeparator: true });
        items.push({
          id: "sparklines",
          label: this.t("showSparklines"),
          subMenu: [
            { id: "sparklinesBar", label: this.t("barSparklines"), command: "columns.newSparklineCol", payload: { colIDs: colIDs, type: "bar" } },
            { id: "sparklinesLine", label: this.t("lineSparklines"), command: "columns.newSparklineCol", payload: { colIDs: colIDs, type: "line" } },
            { id: "sparklinesArea", label: this.t("areaSparklines"), command: "columns.newSparklineCol", payload: { colIDs: colIDs, type: "area" } },
          ]
        });
      }
    }

    if (items[items.length - 1]?.isSeparator) {
      return items.slice(0, -1);
    }

    return items;
  }

  /**
   * The per-type aggregate toggle items for one column (no "Clear" entry) — the column panel's
   * "add value" pickers list these under each aggregatable column.
   */
  buildAggregateTypeItems(colID: string): MenuItem[] {
    const ctx: ColumnMenuContext = { trigger: "columnMenuButton", targetColId: colID, colIds: [colID] };
    const cap = this.summarize(ctx);
    if (!cap.aggregatable || !cap.aggType) return [];
    const [item] = this.getAggregateMenuItems([colID], cap, (one) => this.t(one));
    return (item?.subMenu ?? []).filter(sub => sub.id !== "aggClear");
  }

  /**
   * The aggregate types one column can carry (the column panel's per-value function picker, which
   * REPLACES an entry's type rather than toggling a type on the column).
   */
  getAggregateChoices(colID: string): AggregateChoice[] {
    const ctx: ColumnMenuContext = { trigger: "columnMenuButton", targetColId: colID, colIds: [colID] };
    const cap = this.summarize(ctx);
    if (!cap.aggregatable || !cap.aggType) return [];
    return this.aggregateChoicesFor(cap);
  }

  /**
   * Which aggregate types a column admits, in menu order, each with the id and icon every menu
   * labels it with. One table behind the column menu's aggregate submenu and the column panel's
   * function picker — the two differ in what a click DOES, never in what is on offer.
   */
  private aggregateChoicesFor(cap: CapSummary): AggregateChoice[] {
    const builtIns = this.builtInAggregateChoicesFor(cap);
    if (builtIns.length === 0) return [];
    // First / last apply to any column; the app's own functions follow the built-ins, in the
    // registry's key order, labelled with the name as given.
    const custom = Object.keys(this.core.getOptions().aggFuncs ?? {})
      .filter(name => typeof this.core.getOptions().aggFuncs?.[name] === "function")
      .map((name): AggregateChoice => ({ id: `aggCustom:${name}`, type: name, icon: "icon-agg-custom" }));
    return [
      ...builtIns,
      { id: "aggFirst", type: AggregateType.FIRST, icon: "icon-first" },
      { id: "aggLast", type: AggregateType.LAST, icon: "icon-last" },
      ...custom,
    ];
  }

  private builtInAggregateChoicesFor(cap: CapSummary): AggregateChoice[] {
    if (cap.aggType === "numeric") {
      return [
        { id: "aggSum", type: AggregateType.SUM, icon: "icon-sum" },
        { id: "aggAvg", type: AggregateType.AVG, icon: "icon-avg" },
        { id: "aggMin", type: AggregateType.MIN, icon: "icon-min-number" },
        { id: "aggMax", type: AggregateType.MAX, icon: "icon-max-number" },
        { id: "aggMedian", type: AggregateType.MEDIAN, icon: "icon-median" },
      ];
    }
    if (cap.aggType === "string") {
      return [
        { id: "aggCount", type: AggregateType.COUNT, icon: "icon-count" },
        // Distinct count is a string-column-only refinement of Count, and sits with it.
        ...(cap.colType === ColumnType.STRING
          ? [{ id: "aggDistinctCount", type: AggregateType.DISTINCT_COUNT }]
          : []),
        { id: "aggMin", type: AggregateType.MIN, icon: "icon-min-string" },
        { id: "aggMax", type: AggregateType.MAX, icon: "icon-max-string" },
      ];
    }
    return [];
  }

  private getAggregateMenuItems(
    colIDs: string[],
    cap: CapSummary,
    s: (one: GridLocaleKey, many: GridLocaleKey) => string,
  ): MenuItem[] {
    if (!cap.aggregatable || !cap.aggType) return [];
    const item: MenuItem = { id: "aggregateColumns", label: this.t(cap.aggType === "numeric" ? "aggregateNumeric" : "aggregateString"), command: "aggregate.openMany", payload: { colIDs } };
    // Each type is an independent toggle (a checkmark marks the applied ones): a column may
    // carry several aggregates at once — each is a distinct pivot measure.
    item.subMenu = this.aggregateChoicesFor(cap).map(choice => ({
      id: choice.id,
      label: aggregateTypeLabel(choice.type, this.t),
      ...(choice.icon ? { left: choice.icon } : {}),
      ...(this.aggregateTypeApplied(colIDs, choice.type) ? { right: "icon-check" } : {}),
      command: "aggregate.setMany",
      payload: { colIDs, agg: choice.type },
    }));
    if (cap.aggregated) {
      item.subMenu.push({ id: "aggClear", label: s("clearAggregation", "clearAggregations"), command: "aggregate.setMany", payload: { colIDs, agg: null } });
    }
    return [item];
  }

  execute(item: MenuItem, ctx: ColumnMenuContext) {
    // app onClick takes precedence
    if (item.disabled) return;
    if (item.onClick) return item.onClick();

    switch (item.command) {
      case "sort.setMany":
        return this.core.dispatch({
          type: "sortModelSet",
          source: "user",
          sortItems: item.payload.colIDs.map((colId: string) => ({ key: colId, dir: item.payload.dir })),
        });
      case "column.hideMany":
        return this.core.dispatch({
          type: "columnVisibility",
          source: "user",
          colIds: item.payload.colIDs,
          hidden: true,
        });
      case "column.pinMany":
        return this.core.dispatch({
          type: "columnPin",
          source: "user",
          colIds: item.payload.colIDs,
          pinned: item.payload.pinned,
        });
      case "columnPanel.open":
        return this.columnPanelTarget?.openColumnPanel();
      case "column.autosizeMany":
        for (const colId of item.payload.colIDs as string[]) {
          this.core.dispatch({ type: "columnAutosize", source: "user", colId });
        }
        return;
      case "column.autosizeAll":
        for (const col of this.core.getColumnModel().getLeaves()) {
          if (col.isLeadingUtilityColumn() || col.hidden || !col.resizable) continue;
          this.core.dispatch({ type: "columnAutosize", source: "user", colId: col.instanceID });
        }
        return;
      case "column.resetState":
        return this.core.dispatch({ type: "columnStateReset", source: "user" });
      // filter.open / filter.clear / pin / hide etc
      case "aggregate.setMany":
        return this.core.dispatch({
          type: "aggregateModelSet",
          source: "user",
          aggregateModels: this.getAggregateModelFor(
            item.payload.colIDs,
            item.payload.agg,
            item.payload.mode,
          ),
        });
      case "columns.newSparklineCol":
        return this.core.dispatch({
          type: "addSparklineColumn",
          source: "user",
          targetColId: ctx.targetColId,
          colIds: item.payload.colIDs,
          sparklineType: item.payload.type,
        });
      case "group.setMany":
        return this.core.dispatch({
          type: "rowGroupSet",
          source: "user",
          colIds: item.payload.colIDs,
        });
      case "pivot.setMany":
        // Columns first (a state-only write while the mode is off), then the mode — entering
        // pivot derives once, with the new columns already in place.
        this.core.dispatch({ type: "pivotColumnsSet", source: "user", colIds: item.payload.colIDs });
        if (item.payload.enable) this.core.dispatch({ type: "pivotModeSet", source: "user", on: true });
        return;
      case "pivot.exit":
        // Exit only — the mode itself stashes the pivot configuration so turning it back on
        // reinstates it. Clearing the pivot columns here would make this path differ from the
        // toolbar and the API, and would derive the whole model twice.
        return this.core.dispatch({ type: "pivotModeSet", source: "user", on: false });
      case "export.csv":
        return this.exporter?.exportColumnCSV(item.payload.colIDs);
      case "export.excel":
        return this.exporter?.exportColumnXLSX(item.payload.colIDs);
      default:
        // unknown command -> ignore (or warn in dev)
        console.error(`Command ${item.command} is unhandled...`);
        return;
    }
  }

  /**
   * Caption for a multi-column menu: name the columns while the list is short enough to read, and
   * fall back to a count once it is not. Group headers contribute their own label, so a menu opened
   * from one reads as the group plus its leaves — which is what its items act on.
   */
  private describeScope(colIDs: string[]): string {
    const NAMED_LIMIT = 3;
    const columnModel = this.core.getColumnModel();
    const labels = colIDs
      .map(id => columnModel.getById(id)?.label?.trim())
      .filter((label): label is string => !!label);

    if (labels.length !== colIDs.length || labels.length > NAMED_LIMIT) {
      return this.t("columnsCount", { count: colIDs.length });
    }
    return labels.join(", ");
  }

  private summarize(ctx: ColumnMenuContext): CapSummary {
    const colIDs = [ctx.targetColId, ...ctx.colIds.filter(id => id !== ctx.targetColId)];

    let sortable = true;
    let groupable = true;
    let aggregatable = true;
    let pivotable = true;
    let hideable = true;
    let pinnable = true;
    let resizable = true;
    let colTypes: ColumnType | "mixed" | null = null;
    let sortDir: "asc" | "desc" | "mixed" | null = null;
    let pinning: "left" | "right" | "mixed" | null = null;
    let exportable = true;
    for (const colID of colIDs) {
      const col = this.core.getColumnModel().getById(colID);
      if (!col) continue;
      if (!col.sortable) {
        sortable = false;
      } else if (sortDir !== "mixed") {
        const colSortDir = this.identifySortDir(col);
        if (!sortDir) {
          sortDir = colSortDir;
        } else if (colSortDir !== sortDir) {
          sortDir = "mixed";
        }
      }
      if (!col.groupable) groupable = false;
      if (!col.aggregatable) aggregatable = false;
      if (!col.pivotable) pivotable = false;
      if (!col.hideable) hideable = false;
      if (!col.pinnable) pinnable = false;
      if (!col.resizable) resizable = false;
      if (col.children.length == 0) {
        const colType = col.type || ColumnType.STRING;
        if (!colTypes) {
          colTypes = colType;
        } else if (colTypes == "mixed") {
          continue;
        } else if (colType !== colTypes) {
          colTypes = "mixed";
        }
      }
      if (!col.exportable) exportable = false;
      if (!pinning) {
        pinning = col.pinned || null;
      } else if (col.pinned !== pinning) {
        pinning = "mixed";
      }
    }

    let aggType = "";
    if (colTypes && colTypes !== "mixed") {
      if (colTypes === ColumnType.NUMBER || colTypes === ColumnType.CURRENCY) {
        aggType = "numeric";
      } else {
        aggType = "string";
      }
    }

    if (sortDir === "mixed") sortable = false;

    // Every selected column carries at least one aggregate (a column may carry several types).
    const aggregateModel = this.core.getAggregateModel();
    const aggregated = colIDs.length > 0
      && colIDs.every(id => aggregateModel.some(f => f.key === id));

    return {
      sortable,
      groupable,
      aggregatable,
      pivotable,
      sortDir,
      hideable,
      pinnable,
      resizable,
      pinning,
      aggType,
      aggregated,
      colType: colTypes === "mixed" ? undefined : (colTypes as ColumnType),
      exportable,
    };
  }

  private getExportMenuItems(colIDs: string[]): MenuItem[] {
    const items: MenuItem[] = [];
    if (this.core.getOptions().allowExportAsCSV) {
      items.push({ id: "exportCSV", label: this.t("exportAsCsv"), command: "export.csv", payload: { colIDs } });
    }
    if (this.core.getOptions().allowExportAsExcel) {
      items.push({ id: "exportExcel", label: this.t("exportAsExcel"), command: "export.excel", payload: { colIDs } });
    }
    return items;
  }

  private getGroupMenuItems(
    colIDs: string[],
    targetColId: string,
    groupable: boolean,
    pluralize: (one: GridLocaleKey, many: GridLocaleKey) => string,
  ): MenuItem[] {
    const groupColumns = this.core.getRowGroupColumns();
    const groupIds = groupColumns.map(col => col.instanceID);
    const grouped = new Set(groupIds);
    const targetCol = this.core.getColumnModel().getById(targetColId);

    if (groupIds.length > 0 && targetCol?.isAutoGroupColumn()) {
      return [{
        id: "ungroupAllColumns",
        label: this.t(groupIds.length > 1 ? "ungroupAll" : "ungroup"),
        left: "icon-group",
        command: "group.setMany",
        payload: { colIDs: [] },
      }];
    }

    const userColIDs = this.expandUserColumnIds(colIDs);
    const allSelectedAreGrouped = userColIDs.length > 0 && userColIDs.every(id => grouped.has(id));
    if (allSelectedAreGrouped) {
      const selectedGroupIds = new Set(userColIDs);
      const remainingGroupIds = groupIds.filter(id => !selectedGroupIds.has(id));
      if (remainingGroupIds.length === 0) {
        return [{
          id: "ungroupAllColumns",
          label: this.t(groupIds.length > 1 ? "ungroupAll" : "ungroup"),
          left: "icon-group",
          command: "group.setMany",
          payload: { colIDs: [] },
        }];
      }

      const removeItem: GroupMenuItem = {
        id: "ungroupColumns",
        label: pluralize("removeColumnFromGrouping", "removeColumnsFromGrouping"),
        command: "group.setMany",
        payload: { colIDs: remainingGroupIds },
      };
      const clearItem: GroupMenuItem = {
        id: "ungroupAllColumns",
        label: this.t("clearAllGrouping"),
        command: "group.setMany",
        payload: { colIDs: [] },
      };

      return [{
        id: "ungroupColumnsMenu",
        label: this.t("grouping"),
        left: "icon-group",
        subMenu: [removeItem, clearItem],
      }];
    }

    if (!groupable) return [];
    const replaceItem: GroupMenuItem = {
      id: "groupColumns",
      label: groupIds.length > 0 ? this.t("replaceExistingGrouping") : pluralize("groupByColumn", "groupByColumns"),
      command: "group.setMany",
      payload: { colIDs },
    };

    if (groupIds.length === 0) {
      replaceItem.left = "icon-group";
      return [replaceItem];
    }

    const nextGroupIds = [
      ...groupIds,
      ...userColIDs.filter(id => !grouped.has(id)),
    ];
    const addItem: GroupMenuItem = {
      id: "addGroupColumns",
      label: this.t("addToExistingGrouping"),
      command: "group.setMany",
      payload: { colIDs: nextGroupIds },
    };

    return [{
      id: "groupColumnsMenu",
      label: pluralize("groupByColumn", "groupByColumns"),
      left: "icon-group",
      subMenu: [replaceItem, addItem],
    }];
  }

  // Pivot items mirror the grouping items' shapes: fresh pivot / replace-or-add submenu /
  // remove-or-clear, collapsing to "Clear Pivot" (which also exits pivot mode) when the selection
  // covers every pivot column. Client-side row model only. Generated pivot columns and the
  // synthesized auto/tree/utility columns are pivotable: false, so they never grow these items —
  // except the auto-group column while pivoted, which offers the exit.
  private getPivotMenuItems(
    colIDs: string[],
    targetColId: string,
    pivotable: boolean,
    pluralize: (one: GridLocaleKey, many: GridLocaleKey) => string,
  ): MenuItem[] {
    if (!this.core.isPivotSupported()) return [];
    const pivotMode = this.core.getPivotMode();
    const pivotColumns = this.core.getPivotColumns();
    const pivotIds = pivotColumns.map(col => col.instanceID);
    const pivoted = new Set(pivotIds);
    const targetCol = this.core.getColumnModel().getById(targetColId);

    const exitItem: MenuItem = {
      id: "pivotExit",
      label: this.t("exitPivotMode"),
      left: "icon-pivot",
      command: "pivot.exit",
      payload: {},
    };
    if (pivotMode && targetCol?.isAutoGroupColumn()) return [exitItem];

    if (!pivotable) return [];
    const userColIDs = this.expandUserColumnIds(colIDs).filter(id => {
      const col = this.core.getColumnModel().getById(id);
      return col?.pivotable ?? false;
    });
    if (userColIDs.length === 0) return [];

    const allSelectedArePivoted = pivotMode && userColIDs.every(id => pivoted.has(id));
    if (allSelectedArePivoted) {
      const selected = new Set(userColIDs);
      const remainingIds = pivotIds.filter(id => !selected.has(id));
      if (remainingIds.length === 0) return [exitItem];
      return [{
        id: "unpivotColumnsMenu",
        label: this.t("pivot"),
        left: "icon-pivot",
        subMenu: [
          {
            id: "unpivotColumns",
            label: pluralize("removeColumnFromPivot", "removeColumnsFromPivot"),
            command: "pivot.setMany",
            payload: { colIDs: remainingIds },
          },
          exitItem,
        ],
      }];
    }

    const replaceItem: MenuItem = {
      id: "pivotColumns",
      label: pivotMode && pivotIds.length > 0 ? this.t("replaceExistingPivot") : pluralize("pivotOnColumn", "pivotOnColumns"),
      command: "pivot.setMany",
      payload: { colIDs: userColIDs, enable: true },
    };
    if (!pivotMode || pivotIds.length === 0) {
      replaceItem.left = "icon-pivot";
      return [replaceItem];
    }

    const addItem: MenuItem = {
      id: "addPivotColumns",
      label: this.t("addToExistingPivot"),
      command: "pivot.setMany",
      payload: { colIDs: [...pivotIds, ...userColIDs.filter(id => !pivoted.has(id))], enable: true },
    };
    return [{
      id: "pivotColumnsMenu",
      label: pluralize("pivotOnColumn", "pivotOnColumns"),
      left: "icon-pivot",
      subMenu: [replaceItem, addItem],
    }];
  }

  private expandUserColumnIds(colIDs: string[]): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();

    for (const colID of colIDs) {
      const col = this.core.getColumnModel().getById(colID);
      if (!col || col.isInternal()) continue;
      const leaves = col.children.length > 0 ? col.getVisibleLeaves() : [col];
      for (const leaf of leaves) {
        if (leaf.isInternal() || seen.has(leaf.instanceID)) continue;
        seen.add(leaf.instanceID);
        ids.push(leaf.instanceID);
      }
    }

    return ids;
  }

  /**
   * Toggle semantics per (column, type): every target column already carrying the type drops it,
   * otherwise the type is added to the columns missing it — a column accumulates types, each a
   * distinct pivot measure. `agg: null` clears every aggregate on the target columns.
   */
  private getNextAggregateModel(colIDs: string[], agg: AggregateKind | null): AggregateModel[] {
    const targetIds = this.expandAggregateColumnIds(colIDs);
    const model = this.core.getAggregateModel();
    if (agg == null) {
      const selectedIds = new Set(targetIds);
      return model.filter(item => !selectedIds.has(item.key));
    }
    const has = (id: string) => model.some(item => item.key === id && item.type === agg);
    if (targetIds.length > 0 && targetIds.every(has)) {
      return model.filter(item => !(item.type === agg && targetIds.includes(item.key)));
    }
    return [...model, ...targetIds.filter(id => !has(id)).map(key => ({ key, type: agg }))];
  }

  /**
   * The aggregate model an "aggregate.setMany" command produces.
   *
   * The column menu's per-type items are additive toggles — a column accumulates measures, each a
   * distinct pivot value. That is a client-side notion: the server-side request contract carries
   * one aggregate per column key, so a column there can only mean one thing, and the menu collapses
   * to single-choice. The items stay toggles either way — clicking the applied type clears it —
   * so a column's aggregate is still removable from the menu it was set in.
   *
   * The footer's function picker passes mode "replace": always single-choice, never toggling off
   * (a footer cell always shows some function).
   */
  private getAggregateModelFor(
    colIDs: string[],
    agg: AggregateKind | null,
    mode?: string,
  ): AggregateModel[] {
    if (mode === "replace") return this.getReplacementAggregateModel(colIDs, agg);
    if (this.core.getRowModel().getType() === "clientSide") return this.getNextAggregateModel(colIDs, agg);
    const applied = agg != null && this.aggregateTypeApplied(colIDs, agg);
    return this.getReplacementAggregateModel(colIDs, applied ? null : agg);
  }

  /** Single-choice semantics: drop every aggregate on the target columns, set the chosen type. */
  private getReplacementAggregateModel(colIDs: string[], agg: AggregateKind | null): AggregateModel[] {
    const targetIds = this.expandAggregateColumnIds(colIDs);
    const selectedIds = new Set(targetIds);
    const next = this.core.getAggregateModel().filter(item => !selectedIds.has(item.key));
    if (agg == null) return next;
    next.push(...targetIds.map(key => ({ key, type: agg })));
    return next;
  }

  /** Whether every target column already carries this aggregate type (the menu checkmark). */
  private aggregateTypeApplied(colIDs: string[], agg: AggregateKind): boolean {
    const targetIds = this.expandAggregateColumnIds(colIDs);
    if (targetIds.length === 0) return false;
    const model = this.core.getAggregateModel();
    return targetIds.every(id => model.some(item => item.key === id && item.type === agg));
  }

  private expandAggregateColumnIds(colIDs: string[]): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();

    for (const colID of colIDs) {
      const col = this.core.getColumnModel().getById(colID);
      if (!col) continue;
      const leaves = col.children.length > 0 ? col.getVisibleLeaves() : [col];
      for (const leaf of leaves) {
        if (seen.has(leaf.instanceID)) continue;
        seen.add(leaf.instanceID);
        ids.push(leaf.instanceID);
      }
    }

    return ids;
  }

  // Identify sort dir based on the first visible child with sort applied on. If no child has sort applied, return null.
  private identifySortDir(col: Column): "asc" | "desc" | "mixed" | null {
    if (col.children.length === 0) return this.getSortDirForColumn(col);
    for (const child of col.getVisibleLeaves()) {
      const childDir = this.identifySortDir(child);
      if (childDir) return childDir;
    }
    return null;
  }

  private getSortDirForColumn(col: Column): "asc" | "desc" | null {
    const sort = this.core.getSortModel().items.find(item =>
      item.col.instanceID === col.instanceID
      || item.col.colId === col.colId
      || item.col.key === col.key
      || item.key === col.colId
      || item.key === col.key
    );
    return sort?.dir ?? null;
  }

}
