import { GridCore } from "../../core/core";
import { GridEventAggregateChangedParams, GridEventPaginationChangedParams } from "../../events/events";
import { AggregateScope } from "../../interfaces/aggregate";
import {
  type GridOptions,
  PaginationControl,
  PaginationControlsOptions,
  ResolvedPaginationControlsOptions,
  resolvePaginationControlsOptions,
} from "../../interfaces/gridOptions";
import type { MenuItem } from "../../interfaces/menuItem";
import type { GridLocaleKey } from "../../interfaces/locale";
import { isTrue } from "../../misc";
import {
  ResponsiveBar,
  type BarItemStage,
  type ResponsiveBarItem,
  type ResponsiveBarStep,
} from "../responsive/responsiveBar";
import type { MenuRenderer } from "../menuRenderer";
import { createPaginationWrapper } from "./wrapper";
import { StatusBarRenderer } from "./statusBar";

interface PaginationRendererParams {
  core: GridCore;
  root: HTMLElement;
  resetScrollPosition: () => void;
  setAggregateScope: (scope: AggregateScope) => void;
  /** Whether the footer's sheet-tab zone is populated — the footer stays visible for it alone. */
  hasSheetTabs?: () => boolean;
  /**
   * The sheet strip's "+" button, which is the last thing the footer gives up: it lives in the tab
   * zone but takes its turn in the footer's ladder like any other control, and offers itself
   * through the footer's overflow menu once displaced.
   */
  sheetAdd?: {
    canAdd: () => boolean;
    add: () => void;
    setDisplaced: (displaced: boolean) => void;
  };
  /** For the footer's overflow menu — the same renderer every other grid menu opens through. */
  menuRenderer?: MenuRenderer;
}

/**
 * The glyph for a page-navigation button, as a child rather than on the button itself: the icon is a CSS
 * mask, and a mask clips everything its element paints — background, border, shadow, outline. With the
 * mask on the `<button>` these buttons could not render a focus ring at all. The span is decorative; the
 * button carries the accessible name.
 */
function paginationIcon(): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = "pte-pagination-btn-icon";
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

/** The aggregate scopes offered, in order, by both the footer select and its overflow submenu. */
const AGGREGATE_SCOPE_OPTIONS: ReadonlyArray<{ value: AggregateScope; label: GridLocaleKey }> = [
  { value: "none", label: "aggregateScopeNone" },
  { value: "page", label: "aggregateScopeCurrentPage" },
  { value: "all", label: "aggregateScopeEntireDataset" },
];

/** Ids the footer's ladder addresses its controls by. */
const FOOTER_ITEMS = {
  aggregate: "aggregate",
  pageSize: "pageSize",
  edgePages: "edgePages",
  rowSummary: "rowSummary",
  pageInput: "pageInput",
  sheetAdd: "sheetAdd",
} as const;

export class PaginationRenderer {
  pageSizeSelect!: HTMLSelectElement;
  pageSelect!: HTMLSelectElement;
  firstPageBtn!: HTMLButtonElement;
  prevPageBtn!: HTMLButtonElement;
  nextPageBtn!: HTMLButtonElement;
  lastPageBtn!: HTMLButtonElement;
  pageButtonsContainer!: HTMLDivElement;
  /** The opt-in "1–100 of 1,234" summary (`rowSummary`), a polite live region. */
  rowSummaryEl: HTMLElement | null = null;
  /** The opt-in "Go to page" field (`pageInput`). */
  pageInput: HTMLInputElement | null = null;
  private pageInputControl: HTMLElement | null = null;
  aggregateScopeSelect!: HTMLSelectElement;
  /** The select's "Entire dataset" option, kept so an unavailable scope can be greyed out or
   * taken out of the list and put back (see `syncWholeDatasetOption`). */
  private aggregateScopeAllOption: HTMLOptionElement | null = null;
  aggregateClearBtn!: HTMLButtonElement;
  private navSection: HTMLDivElement | null = null;
  private paginator: HTMLDivElement;
  /**
   * The footer's three stable zones, in visual/tab order: sheet tabs (left, owned by the sheets
   * renderer), aggregation controls (center), pagination (right). `buildControls` rebuilds only the
   * two it owns, so the tab strip survives every pagination/aggregation rebuild.
   */
  private tabsZone: HTMLDivElement;
  /** The status bar's zone (`statusBar`), after the sheet tabs; hidden while the bar is off. */
  private statusZone: HTMLDivElement;
  private statusBar: StatusBarRenderer;
  private centerZone: HTMLDivElement;
  private endZone: HTMLDivElement;
  private controlsPaginationEnabled: boolean | null = null;
  /**
   * What the last build's control set depended on beyond the configured layout: auto page size
   * (no size selector) and the selector's sizes. A change rebuilds the controls.
   */
  private controlsShapeKey: string | null = null;
  private numberFormat: Intl.NumberFormat | null = null;
  private controlsAggregationAvailable: boolean | null = null;
  private controlsOptions: ResolvedPaginationControlsOptions;
  private responsive: ResponsiveBar | null = null;
  /** The bar's one overflow menu, holding whatever the last fit pass displaced. */
  private overflowButton: HTMLButtonElement;
  /** Rebuilt per `buildControls`, and addressed by the ladder — hence read through a getter. */
  private aggregateSection: HTMLElement | null = null;
  private pageSizeControl: HTMLElement | null = null;
  /** Page-select option count at the last fit; a wider page picker moves the threshold. */
  private lastPageOptionCount = -1;

  constructor(private params: PaginationRendererParams) {
    this.controlsOptions = resolvePaginationControlsOptions(params.core.options.paginationControls, (key, values) => params.core.getLocaleText(key, values));
    this.paginator = createPaginationWrapper();
    this.tabsZone = document.createElement("div");
    this.tabsZone.className = "pte-footer-tabs";
    this.centerZone = document.createElement("div");
    this.centerZone.className = "pte-footer-center";
    this.endZone = document.createElement("div");
    this.endZone.className = "pte-footer-end";
    this.statusZone = document.createElement("div");
    this.statusZone.className = "pte-footer-status";
    this.paginator.append(this.tabsZone, this.statusZone, this.centerZone, this.endZone);
    this.statusBar = new StatusBarRenderer(params.core, this.statusZone, params.core.options.statusBar);
    this.overflowButton = this.buildOverflowButton();
    this.params.root.appendChild(this.paginator);
    this.responsive = new ResponsiveBar({
      bar: this.paginator,
      scrollClass: "pte-footer-scrolling",
      items: () => this.barItems(),
      ladder: () => this.barLadder(),
      mode: () => this.controlsOptions.responsive,
      fallbackFocus: () => this.overflowButton,
      syncFurniture: () => this.syncOverflowFurniture(),
      onFit: () => this.syncOverflowFurniture(),
    });
  }

  destroy(): void {
    this.responsive?.destroy();
    this.responsive = null;
    this.statusBar.destroy();
  }

  /** Turn the footer status bar on or off, or change its panels (`statusBar`). */
  setStatusBar(option: GridOptions["statusBar"]): void {
    this.statusBar.setOptions(option);
    this.refreshVisibility();
  }

  getElement() {
    return this.paginator;
  }

  /** Host element for the sheet tab strip (footer left zone). */
  getTabsZone(): HTMLDivElement {
    return this.tabsZone;
  }

  /** Footer visibility given the current pagination/aggregation state plus the sheet-tab zone. */
  private footerVisible(paginationEnabled: boolean, aggregateCount: number): boolean {
    return paginationEnabled || aggregateCount > 0 || this.params.hasSheetTabs?.() === true
      || this.statusBar?.isEnabled() === true;
  }

  /** Re-evaluate footer visibility; called when the sheet-tab zone mounts or unmounts. */
  refreshVisibility(): void {
    this.paginator.classList.toggle(
      "visible",
      this.footerVisible(
        this.params.core.getPaginationInfo().paginationEnabled,
        this.params.core.getAggregateModel().length,
      ),
    );
    // Mounting the tab strip adds both a zone with a floor and the "+" as a ladder item, so the
    // footer has a different set of controls to fit than it did a moment ago.
    this.responsive?.refresh();
  }

  buildControls() {
    const { core } = this.params;
    this.centerZone.innerHTML = "";
    this.endZone.innerHTML = "";
    // A configured layout may omit controls that existed in the previous build. Clear references
    // so updateControls never mutates detached DOM.
    this.pageSizeSelect = undefined!;
    this.pageSelect = undefined!;
    this.pageButtonsContainer = undefined!;
    this.firstPageBtn = undefined!;
    this.prevPageBtn = undefined!;
    this.nextPageBtn = undefined!;
    this.lastPageBtn = undefined!;
    this.rowSummaryEl = null;
    this.pageInput = null;
    this.pageInputControl = null;
    this.navSection = null;
    const {
      paginationEnabled,
      pageIndex,
      pageSize,
      totalPageCount,
      totalRowCountKnown,
      pageSizes,
    } = core.getPaginationInfo();
    this.controlsPaginationEnabled = paginationEnabled;
    this.controlsShapeKey = this.shapeKey(pageSizes);
    this.controlsAggregationAvailable = this.hasAggregatableColumns();

    this.aggregateSection = null;
    this.pageSizeControl = null;
    if (this.controlsAggregationAvailable) {
      this.aggregateSection = this.buildAggregationControls();
      this.centerZone.appendChild(this.aggregateSection);
    }

    if (!paginationEnabled) {
      this.endZone.appendChild(this.overflowButton);
      this.updateControls();
      this.responsive?.refresh();
      return;
    }

    const navSection = document.createElement("div");
    navSection.className = "pte-pagination-section pte-pagination-nav";
    this.navSection = navSection;
    for (const control of this.controlsOptions.controls) {
      // Auto page size owns the size, so there is nothing for the selector to choose.
      if (control === "pageSize" && core.isPaginationAutoPageSize()) continue;
      navSection.appendChild(this.buildPaginationControl(control, pageSize, pageSizes));
    }

    this.endZone.appendChild(navSection);
    // Always last in the zone, and shown by class only while it holds something: a fit pass has to
    // measure the bar the button is already part of.
    this.endZone.appendChild(this.overflowButton);
    this.populatePageSelector(pageIndex, totalPageCount, totalRowCountKnown);
    this.updateControls();
    this.responsive?.refresh();
  }

  // ---------------- Responsive footer ----------------

  /**
   * The footer's controls, for the shared ladder. The zones themselves are not items: they are
   * floored at their content width in CSS so that a squeezed zone can never overflow onto its
   * neighbour, and the sheet-tab strip is the one elastic thing here — it takes the squeeze by
   * scrolling, down to the floor its own rule keeps.
   */
  private barItems(): ResponsiveBarItem[] {
    const items: ResponsiveBarItem[] = [];
    const displaceable = (el: HTMLElement | null) => (stage: BarItemStage) =>
      stage !== "full" && !!el && el.contains(el.ownerDocument.activeElement);

    if (this.aggregateSection) {
      const section = this.aggregateSection;
      items.push({
        id: FOOTER_ITEMS.aggregate,
        el: section,
        stages: ["full", "overflow"],
        applyStage: stage => this.setDisplaced(section, stage === "overflow"),
        isPinned: displaceable(section),
      });
    }
    if (this.pageSizeControl) {
      const control = this.pageSizeControl;
      items.push({
        id: FOOTER_ITEMS.pageSize,
        el: control,
        stages: ["full", "overflow"],
        applyStage: stage => this.setDisplaced(control, stage === "overflow"),
        isPinned: displaceable(control),
      });
    }
    const edgeButtons = [this.firstPageBtn, this.lastPageBtn].filter(Boolean) as HTMLElement[];
    if (edgeButtons.length > 0) {
      items.push({
        id: FOOTER_ITEMS.edgePages,
        // `hidden`, not `overflow`: first and last page are the only controls here that lead
        // nowhere new — the page picker beside them already goes to any page, so they are the one
        // thing that can be dropped outright rather than moved somewhere the user must hunt for.
        stages: ["full", "hidden"],
        applyStage: stage => {
          for (const button of edgeButtons) this.setDisplaced(button, stage === "hidden");
        },
      });
    }
    if (this.rowSummaryEl) {
      const summary = this.rowSummaryEl;
      items.push({
        id: FOOTER_ITEMS.rowSummary,
        el: summary,
        // Information, not a control: it can go, and a range picker beside it still says where
        // the user is.
        stages: ["full", "hidden"],
        applyStage: stage => this.setDisplaced(summary, stage === "hidden"),
      });
    }
    // The page field only gives way to a page picker that still goes to any page; alone it is the
    // footer's navigation, which never gives way.
    if (this.pageInputControl && this.controlsOptions.controls.includes("pageSelector")) {
      const control = this.pageInputControl;
      items.push({
        id: FOOTER_ITEMS.pageInput,
        el: control,
        stages: ["full", "hidden"],
        applyStage: stage => this.setDisplaced(control, stage === "hidden"),
        isPinned: displaceable(control),
      });
    }
    if (this.params.sheetAdd?.canAdd()) {
      const sheetAdd = this.params.sheetAdd;
      items.push({
        id: FOOTER_ITEMS.sheetAdd,
        stages: ["full", "overflow"],
        applyStage: stage => sheetAdd.setDisplaced(stage === "overflow"),
      });
    }
    return items;
  }

  /**
   * Cheapest rung first: the text beside each control, then the redundant edge-page buttons, then
   * the controls that have somewhere else to live. Page navigation itself never gives way — a
   * footer that cannot page is not a footer — so a bar still short of room scrolls instead.
   */
  private barLadder(): ResponsiveBarStep[] {
    return [
      { id: "captions", barClass: "pte-footer-compact" },
      { id: "edgePages:hidden", itemId: FOOTER_ITEMS.edgePages, stage: "hidden" },
      { id: "pageInput:hidden", itemId: FOOTER_ITEMS.pageInput, stage: "hidden" },
      { id: "pageSize:overflow", itemId: FOOTER_ITEMS.pageSize, stage: "overflow" },
      { id: "rowSummary:hidden", itemId: FOOTER_ITEMS.rowSummary, stage: "hidden" },
      { id: "aggregate:overflow", itemId: FOOTER_ITEMS.aggregate, stage: "overflow" },
      { id: "sheetAdd:overflow", itemId: FOOTER_ITEMS.sheetAdd, stage: "overflow" },
    ];
  }

  private setDisplaced(el: HTMLElement, displaced: boolean): void {
    el.classList.toggle("pte-bar-displaced", displaced);
  }

  private buildOverflowButton(): HTMLButtonElement {
    const overflow = document.createElement("button");
    overflow.type = "button";
    overflow.className = "pte-pagination-btn pte-footer-overflow-button";
    overflow.setAttribute("aria-haspopup", "menu");
    overflow.setAttribute("aria-label", this.params.core.getLocaleText("moreFooterControls"));
    overflow.title = this.params.core.getLocaleText("moreFooterControls");
    const icon = document.createElement("span");
    icon.className = "pte-footer-overflow-icon pte-menu-icon";
    icon.setAttribute("aria-hidden", "true");
    overflow.appendChild(icon);
    overflow.addEventListener("click", () => this.openOverflowMenu());
    return overflow;
  }

  private overflowedIds(): string[] {
    return this.responsive?.getOverflowedItemIds() ?? [];
  }

  /**
   * Run after every rung of a fit pass, so the button's own 42px is part of the width the next
   * check measures — it is shown by class only while it holds something, and a button that appears
   * *after* the pass has decided leaves the footer overflowing by exactly its own width.
   */
  private syncOverflowFurniture(): void {
    const overflowed = this.overflowedIds();
    this.paginator.classList.toggle("pte-footer-has-overflow", overflowed.length > 0);
    // Aggregation displaced while it is actually aggregating is exactly the state that must not
    // disappear quietly.
    const active = overflowed.includes(FOOTER_ITEMS.aggregate)
      && this.params.core.getAggregateScope() !== "none";
    this.overflowButton.classList.toggle("pte-footer-overflow-active", active);
    this.overflowButton.setAttribute(
      "aria-label",
      this.params.core.getLocaleText(active ? "moreFooterControlsAggregationOn" : "moreFooterControls"),
    );
  }


  private openOverflowMenu(): void {
    const items: MenuItem[] = [];
    for (const id of this.overflowedIds()) {
      if (id === FOOTER_ITEMS.pageSize) {
        const { pageSize, pageSizes } = this.params.core.getPaginationInfo();
        items.push({
          id: "footerOverflowPageSize",
          label: this.params.core.getLocaleText("rowsPerPage"),
          subMenu: pageSizes.map(size => ({
            id: `footerOverflowPageSize-${size}`,
            label: String(size),
            left: size === pageSize ? "icon-check" : undefined,
            command: "footer.pageSize.set",
            payload: { pageSize: size },
          })),
        });
      } else if (id === FOOTER_ITEMS.aggregate) {
        const scope = this.params.core.getAggregateScope();
        const lockedToPage = this.params.core.isAggregateScopeLockedToPage();
        const { whenUnavailable, unavailableMessage } = this.controlsOptions.aggregateScope;
        items.push({
          id: "footerOverflowAggregate",
          label: this.params.core.getLocaleText("aggregate"),
          // An unavailable "Entire dataset" gets the same treatment as in the footer's own select:
          // greyed out with the explanation, or left out of the list.
          subMenu: AGGREGATE_SCOPE_OPTIONS
            .filter(option => !(lockedToPage && option.value === "all" && whenUnavailable === "hidden"))
            .map(option => ({
              id: `footerOverflowAggregate-${option.value}`,
              label: this.params.core.getLocaleText(option.label),
              left: option.value === scope ? "icon-check" : undefined,
              command: "footer.aggregateScope.set",
              payload: { scope: option.value },
              ...(lockedToPage && option.value === "all"
                ? { disabled: true, ...(unavailableMessage ? { title: unavailableMessage } : {}) }
                : {}),
            })),
        });
      } else if (id === FOOTER_ITEMS.sheetAdd) {
        items.push({
          id: "footerOverflowAddSheet",
          label: this.params.core.getLocaleText("newPivotSheet"),
          command: "footer.sheets.add",
        });
      }
    }
    const rect = this.overflowButton.getBoundingClientRect();
    this.params.menuRenderer?.open({
      anchorEl: this.overflowButton,
      clientX: rect.right,
      clientY: rect.top,
      items,
      position: "top-right",
      ariaLabel: this.params.core.getLocaleText("moreFooterControls"),
      // Commands rather than per-item handlers: MenuRenderer routes every click through one
      // callback, and only the column/body menu *services* honour `MenuItem.onClick`.
      onItemClick: item => this.executeOverflowCommand(item),
    });
  }

  private executeOverflowCommand(item: MenuItem): void {
    switch (item.command) {
      case "footer.pageSize.set":
        this.applyPageSize(Number(item.payload?.pageSize));
        return;
      case "footer.aggregateScope.set":
        this.params.setAggregateScope(item.payload?.scope as AggregateScope);
        return;
      case "footer.sheets.add":
        this.params.sheetAdd?.add();
        return;
      default:
        return;
    }
  }

  private applyPageSize(size: number): void {
    if (!Number.isFinite(size) || size <= 0) return;
    if (size === this.params.core.getPaginationInfo().pageSize) return;
    this.params.resetScrollPosition();
    this.params.core.dispatch({
      type: "paginationSet",
      enabled: true,
      pageIndex: 0,
      pageSize: size,
    });
  }

  private buildPaginationControl(
    control: PaginationControl,
    pageSize: number,
    pageSizes: number[],
  ): HTMLElement {
    switch (control) {
      case "pageSize": return this.buildPageSizeControl(pageSize, pageSizes);
      case "firstPage": return this.buildNavigationButton("first");
      case "previousPage": return this.buildNavigationButton("previous");
      case "pageSelector": return this.buildPageSelectorControl();
      case "nextPage": return this.buildNavigationButton("next");
      case "lastPage": return this.buildNavigationButton("last");
      case "rowSummary": return this.buildRowSummaryControl();
      case "pageInput": return this.buildPageInputControl();
    }
  }

  private shapeKey(pageSizes: readonly number[]): string {
    return `${this.params.core.isPaginationAutoPageSize()}|${pageSizes.join(",")}`;
  }

  private buildRowSummaryControl(): HTMLElement {
    const summary = document.createElement("span");
    summary.className = "pte-pagination-control pte-pagination-row-summary";
    // Polite and atomic: a page change reads the whole new range once, after whatever the user is
    // hearing; the text is only rewritten when it changes, so nothing is re-announced idly.
    summary.setAttribute("aria-live", "polite");
    summary.setAttribute("aria-atomic", "true");
    this.rowSummaryEl = summary;
    return summary;
  }

  private buildPageInputControl(): HTMLElement {
    const { core } = this.params;
    const wrapper = document.createElement("div");
    wrapper.className = "pte-pagination-control pte-pagination-page-input-control";
    const label = document.createElement("span");
    label.className = "pte-pagination-label";
    label.textContent = core.getLocaleText("goToPage");
    label.id = `${core.id}-pagination-page-input-label`;
    const input = document.createElement("input");
    input.type = "number";
    input.className = "pte-pagination-page-input";
    input.min = "1";
    input.step = "1";
    input.inputMode = "numeric";
    input.setAttribute("aria-labelledby", label.id);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.commitPageInput();
      } else if (e.key === "Escape") {
        // Revert rather than let the grid treat Escape as its own.
        e.stopPropagation();
        this.syncPageInput(true);
      }
    });
    input.addEventListener("blur", () => this.commitPageInput());
    this.pageInput = input;
    this.pageInputControl = wrapper;
    wrapper.append(label, input);
    return wrapper;
  }

  /**
   * Go to the page typed in the field: clamped to the known pages (a provisional server-side total
   * lets it past the last known page, as the "next" button does — the grid snaps back once the
   * count pins); anything that is not a number puts the current page back.
   */
  private commitPageInput(): void {
    const input = this.pageInput;
    if (!input) return;
    const info = this.params.core.getPaginationInfo();
    const typed = Number(input.value.trim());
    if (input.value.trim() === "" || !Number.isFinite(typed)) {
      this.syncPageInput(true);
      return;
    }
    const lastPage = info.totalRowCountKnown
      ? Math.max(0, info.totalPageCount - 1)
      : Number.POSITIVE_INFINITY;
    const target = Math.max(0, Math.min(Math.floor(typed) - 1, lastPage));
    if (target !== info.pageIndex) this.goToPage(target);
    this.syncPageInput(true);
  }

  /** Show the current page in the field; leaves a value being typed alone unless `force`. */
  private syncPageInput(force = false, info = this.params.core.getPaginationInfo()): void {
    const input = this.pageInput;
    if (!input) return;
    const totalPages = Math.max(info.totalPageCount, 1);
    if (info.totalRowCountKnown) input.max = String(totalPages);
    else input.removeAttribute("max");
    input.disabled = info.totalRowCount <= 0;
    if (!force && input.ownerDocument.activeElement === input) return;
    const value = String(Math.min(info.pageIndex, totalPages - 1) + 1);
    if (input.value !== value) input.value = value;
  }

  private formatCount(value: number): string {
    try {
      this.numberFormat ??= new Intl.NumberFormat(this.params.core.getOptions().defaultFormatterOptions?.locale
        || this.params.root.closest("[lang]")?.getAttribute("lang") || undefined);
    } catch {
      this.numberFormat = new Intl.NumberFormat();
    }
    return this.numberFormat.format(value);
  }

  private syncRowSummary(info: GridEventPaginationChangedParams): void {
    const summary = this.rowSummaryEl;
    if (!summary) return;
    const { core } = this.params;
    const { pageIndex, pageSize, totalRowCount, totalRowCountKnown } = info;
    let text: string;
    if (totalRowCount <= 0) {
      text = core.getLocaleText("paginationRowSummaryEmpty");
    } else {
      const first = Math.min(pageIndex * pageSize + 1, totalRowCount);
      const last = Math.min((pageIndex + 1) * pageSize, totalRowCount);
      text = core.getLocaleText(
        totalRowCountKnown ? "paginationRowSummary" : "paginationRowSummaryUnknownTotal",
        { first: this.formatCount(first), last: this.formatCount(last), total: this.formatCount(totalRowCount) },
      );
    }
    if (summary.textContent !== text) summary.textContent = text;
    summary.title = totalRowCountKnown ? "" : core.options.paginationUnknownTotalTooltip;
  }

  private buildPageSizeControl(pageSize: number, pageSizes: number[]): HTMLDivElement {
    const { core } = this.params;
    const sizeSection = document.createElement("div");
    sizeSection.className = "pte-pagination-control pte-pagination-size-control";
    this.pageSizeControl = sizeSection;
    const sizeLabel = document.createElement("span");
    sizeLabel.className = "pte-pagination-label";
    sizeLabel.textContent = core.getLocaleText("rowsPerPage");
    // The visible text beside each control is its name; point at it rather than duplicating the
    // string in an aria-label, so the two can never drift. Ids are prefixed with the grid instance
    // id because a page may hold several grids.
    sizeLabel.id = `${core.id}-pagination-size-label`;
    this.pageSizeSelect = document.createElement("select");
    this.pageSizeSelect.className = "pte-select pte-pagination-select";
    this.pageSizeSelect.setAttribute("aria-labelledby", sizeLabel.id);
    for (const size of pageSizes) {
      const option = document.createElement("option");
      option.value = String(size);
      option.textContent = String(size);
      this.pageSizeSelect.appendChild(option);
    }
    this.pageSizeSelect.value = String(pageSize);
    this.pageSizeSelect.addEventListener("change", (e) => {
      const next = Number((e.target as HTMLSelectElement).value);
      if (!Number.isFinite(next) || next <= 0) return;
      if (next === core.getPaginationInfo().pageSize) return;
      this.params.resetScrollPosition();
      core.dispatch({ type: "paginationSet", enabled: true, pageIndex: 0, pageSize: next });
    });
    sizeSection.appendChild(sizeLabel);
    sizeSection.appendChild(this.pageSizeSelect);
    return sizeSection;
  }

  private buildPageSelectorControl(): HTMLDivElement {
    const { core } = this.params;
    const wrapper = document.createElement("div");
    wrapper.className = "pte-pagination-control pte-pagination-page-control";
    const pageLabel = document.createElement("span");
    pageLabel.className = "pte-pagination-label";
    pageLabel.textContent = core.getLocaleText("page");
    pageLabel.id = `${core.id}-pagination-page-label`;

    if (this.controlsOptions.showPageLabel) wrapper.appendChild(pageLabel);
    if (this.controlsOptions.pageSelection === "buttons") {
      this.pageButtonsContainer = document.createElement("div");
      this.pageButtonsContainer.className = "pte-pagination-page-buttons";
      this.pageButtonsContainer.setAttribute("role", "group");
      if (this.controlsOptions.showPageLabel) {
        this.pageButtonsContainer.setAttribute("aria-labelledby", pageLabel.id);
      }
      wrapper.appendChild(this.pageButtonsContainer);
    } else {
      this.pageSelect = document.createElement("select");
      this.pageSelect.className = "pte-select pte-pagination-select pte-pagination-page-select";
      this.pageSelect.name = "pte-page-select";
      if (this.controlsOptions.showPageLabel) {
        this.pageSelect.setAttribute("aria-labelledby", pageLabel.id);
      }
      this.pageSelect.addEventListener("change", (e) => {
        const val = Number((e.target as HTMLSelectElement).value);
        if (!Number.isFinite(val)) return;
        this.goToPage(val);
      });
      wrapper.appendChild(this.pageSelect);
    }
    return wrapper;
  }

  private buildNavigationButton(kind: "first" | "previous" | "next" | "last"): HTMLButtonElement {
    const definitions = {
      first: { className: "first", label: this.params.core.getLocaleText("firstPage"), page: () => 0 },
      previous: {
        className: "prev",
        label: this.params.core.getLocaleText("previousPage"),
        page: () => this.params.core.getPaginationInfo().pageIndex - 1,
      },
      next: {
        className: "next",
        label: this.params.core.getLocaleText("nextPage"),
        page: () => this.params.core.getPaginationInfo().pageIndex + 1,
      },
      last: {
        className: "last",
        label: this.params.core.getLocaleText("lastPage"),
        page: () => this.params.core.getPaginationInfo().totalPageCount - 1,
      },
    } as const;
    const definition = definitions[kind];
    const button = document.createElement("button");
    button.type = "button";
    button.className = `pte-pagination-btn pte-pagination-btn-${definition.className}`;
    button.setAttribute("aria-label", definition.label);
    button.appendChild(paginationIcon());
    button.addEventListener("click", () => this.goToPage(definition.page()));
    if (kind === "first") this.firstPageBtn = button;
    else if (kind === "previous") this.prevPageBtn = button;
    else if (kind === "next") this.nextPageBtn = button;
    else this.lastPageBtn = button;
    return button;
  }

  private buildAggregationControls() {
    const aggSection = document.createElement("div");
    aggSection.className = "pte-pagination-section pte-aggregate-controls";

    const aggLabel = document.createElement("span");
    aggLabel.className = "pte-pagination-label";
    aggLabel.textContent = this.params.core.getLocaleText("aggregate");
    aggLabel.id = `${this.params.core.id}-aggregate-label`;

    this.aggregateScopeSelect = document.createElement("select");
    this.aggregateScopeSelect.className = "pte-select pte-pagination-select pte-aggregate-scope";
    this.aggregateScopeSelect.setAttribute("aria-labelledby", aggLabel.id);
    this.aggregateScopeAllOption = null;
    for (const optDef of AGGREGATE_SCOPE_OPTIONS) {
      const opt = document.createElement("option");
      opt.value = optDef.value;
      opt.textContent = this.params.core.getLocaleText(optDef.label);
      if (optDef.value === "all") this.aggregateScopeAllOption = opt;
      this.aggregateScopeSelect.appendChild(opt);
    }
    this.aggregateScopeSelect.addEventListener("change", (e) => {
      const next = (e.target as HTMLSelectElement).value as AggregateScope;
      this.params.setAggregateScope(next);
    });

    this.aggregateClearBtn = document.createElement("button");
    this.aggregateClearBtn.type = "button";
    this.aggregateClearBtn.className = "pte-pagination-btn pte-aggregate-clear";
    this.aggregateClearBtn.title = this.params.core.getLocaleText("hideAggregateRow");
    this.aggregateClearBtn.setAttribute("aria-label", this.params.core.getLocaleText("hideAggregateRow"));
    this.aggregateClearBtn.textContent = "x";
    this.aggregateClearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.params.setAggregateScope("none");
    });

    aggSection.appendChild(aggLabel);
    aggSection.appendChild(this.aggregateScopeSelect);
    aggSection.appendChild(this.aggregateClearBtn);

    return aggSection;
  }

  populatePageSelect(pageIndex: number, totalPageCount: number, totalRowCountKnown: boolean = true) {
    if (!this.pageSelect) return;
    const totalPages = Math.max(totalPageCount, 1);
    // A provisional total (server hasn't reported it and the end hasn't been reached) renders with
    // a "+" suffix — "3 of 12+" — so a growing page count reads as discovery, not as a bug.
    const totalLabel = totalRowCountKnown ? String(totalPages) : this.params.core.getLocaleText("pageCountUnknown", { count: totalPages });
    if (this.pageSelect.options.length !== totalPages) {
      this.pageSelect.innerHTML = "";
      for (let i = 0; i < totalPages; i++) {
        const option = document.createElement("option");
        option.value = String(i);
        option.textContent = this.params.core.getLocaleText("pageOfTotalOption", { page: i + 1, total: totalLabel });
        this.pageSelect.appendChild(option);
      }
    } else {
      for (let i = 0; i < totalPages; i++) {
        const option = this.pageSelect.options[i];
        const desiredText = this.params.core.getLocaleText("pageOfTotalOption", { page: i + 1, total: totalLabel });
        if (option.textContent !== desiredText) {
          option.textContent = desiredText;
        }
      }
    }
    this.pageSelect.value = String(Math.min(pageIndex, totalPages - 1));

    const tooltip = totalRowCountKnown
      ? ""
      : this.params.core.options.paginationUnknownTotalTooltip;
    if (this.pageSelect.title !== tooltip) this.pageSelect.title = tooltip;
    const ariaLabel = totalRowCountKnown
      ? this.params.core.getLocaleText("pageOfTotal", { page: Math.min(pageIndex, totalPages - 1) + 1, total: totalPages })
      : this.params.core.getLocaleText("pageOfAtLeastTotalWithHint", { page: Math.min(pageIndex, totalPages - 1) + 1, total: totalPages, hint: tooltip });
    this.pageSelect.setAttribute("aria-label", ariaLabel);
  }

  private populatePageButtons(pageIndex: number, totalPageCount: number, totalRowCountKnown: boolean) {
    if (!this.pageButtonsContainer) return;
    const totalPages = Math.max(totalPageCount, 1);
    const currentPage = Math.min(Math.max(pageIndex, 0), totalPages - 1);
    const tooltip = totalRowCountKnown
      ? ""
      : this.params.core.options.paginationUnknownTotalTooltip;
    const restoreFocus = this.pageButtonsContainer.contains(document.activeElement);
    this.pageButtonsContainer.innerHTML = "";
    this.pageButtonsContainer.title = tooltip;
    this.pageButtonsContainer.setAttribute(
      "aria-label",
      totalRowCountKnown
        ? this.params.core.getLocaleText("pageOfTotal", { page: currentPage + 1, total: totalPages })
        : this.params.core.getLocaleText("pageOfAtLeastTotalWithHint", { page: currentPage + 1, total: totalPages, hint: tooltip }),
    );

    for (const page of this.visiblePageButtons(currentPage, totalPages)) {
      if (page == null) {
        const ellipsis = document.createElement("span");
        ellipsis.className = "pte-pagination-page-ellipsis";
        ellipsis.textContent = "…";
        ellipsis.setAttribute("aria-hidden", "true");
        this.pageButtonsContainer.appendChild(ellipsis);
        continue;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pte-pagination-btn pte-pagination-page-btn";
      button.textContent = String(page + 1);
      button.setAttribute(
        "aria-label",
        totalRowCountKnown
          ? this.params.core.getLocaleText("pageOfTotal", { page: page + 1, total: totalPages })
          : this.params.core.getLocaleText("pageOfAtLeastTotal", { page: page + 1, total: totalPages }),
      );
      if (page === currentPage) {
        button.classList.add("pte-pagination-page-btn-current");
        button.setAttribute("aria-current", "page");
      }
      button.addEventListener("click", () => {
        if (page !== this.params.core.getPaginationInfo().pageIndex) this.goToPage(page);
      });
      this.pageButtonsContainer.appendChild(button);
    }
    if (restoreFocus) {
      this.pageButtonsContainer
        .querySelector<HTMLButtonElement>(".pte-pagination-page-btn-current")
        ?.focus();
    }
  }

  private visiblePageButtons(currentPage: number, totalPages: number): Array<number | null> {
    const max = this.controlsOptions.maxPageButtons;
    if (totalPages <= max) return Array.from({ length: totalPages }, (_, page) => page);

    const interiorCount = max - 2;
    const idealStart = currentPage - Math.floor((interiorCount - 1) / 2);
    const start = Math.min(Math.max(1, idealStart), totalPages - 1 - interiorCount);
    const end = start + interiorCount - 1;
    const pages: Array<number | null> = [0];
    if (start > 1) pages.push(null);
    for (let page = start; page <= end; page++) pages.push(page);
    if (end < totalPages - 2) pages.push(null);
    pages.push(totalPages - 1);
    return pages;
  }

  private populatePageSelector(pageIndex: number, totalPageCount: number, totalRowCountKnown: boolean) {
    this.populatePageSelect(pageIndex, totalPageCount, totalRowCountKnown);
    this.populatePageButtons(pageIndex, totalPageCount, totalRowCountKnown);
    this.navSection?.classList.toggle("pte-pagination-approx", !totalRowCountKnown);
  }

  updateControls(params?: GridEventPaginationChangedParams) {
    const info = params || this.params.core.getPaginationInfo();
    const {
      paginationEnabled,
      pageIndex,
      pageSize,
      totalRowCount,
      totalPageCount,
      totalRowCountKnown,
    } = info;
    if (
      this.controlsPaginationEnabled !== paginationEnabled
      || this.controlsAggregationAvailable !== this.hasAggregatableColumns()
      || (paginationEnabled && this.controlsShapeKey !== this.shapeKey(info.pageSizes))
    ) {
      this.buildControls();
      return;
    }
    if (!paginationEnabled) {
      this.updateAggregateControls();
      this.paginator.classList.toggle(
        "visible",
        this.footerVisible(false, this.params.core.getAggregateModel().length),
      );
      return;
    }
    this.paginator.classList.add("visible");
    this.updateAggregateControls();

    if (this.pageSizeSelect) {
      this.pageSizeSelect.value = String(pageSize);
    }

    this.populatePageSelector(pageIndex, totalPageCount, totalRowCountKnown);
    this.syncRowSummary(info);
    this.syncPageInput(false, info);

    const atFirstPage = pageIndex <= 0;
    // While the total is provisional there may be pages past the last known one: "next" stays
    // enabled (navigating onto the frontier page is what probes for more rows) and "last" jumps to
    // the last *known* page rather than disabling.
    const atLastPage = pageIndex >= Math.max(totalPageCount - 1, 0) && totalRowCountKnown;
    const atLastKnownPage = pageIndex >= Math.max(totalPageCount - 1, 0);
    const hasRows = totalRowCount > 0;

    if (this.pageSizeSelect) this.pageSizeSelect.disabled = !hasRows || !paginationEnabled;

    if (this.firstPageBtn) this.firstPageBtn.disabled = atFirstPage || !hasRows;
    if (this.prevPageBtn) this.prevPageBtn.disabled = atFirstPage || !hasRows;
    if (this.nextPageBtn) this.nextPageBtn.disabled = atLastPage || !hasRows;
    if (this.lastPageBtn) this.lastPageBtn.disabled = atLastKnownPage || !hasRows;
    if (this.pageSelect) this.pageSelect.disabled = (totalPageCount <= 1 && totalRowCountKnown) || !hasRows;
    if (this.pageButtonsContainer) {
      for (const button of this.pageButtonsContainer.querySelectorAll<HTMLButtonElement>(".pte-pagination-page-btn")) {
        button.disabled = !hasRows;
      }
    }
  }

  setPaginationControls(options?: PaginationControlsOptions) {
    this.controlsOptions = resolvePaginationControlsOptions(options, (key, values) => this.params.core.getLocaleText(key, values));
    this.buildControls();
  }

  updateAggregateControls(_params?: GridEventAggregateChangedParams) {
    if (!this.controlsAggregationAvailable || !this.aggregateScopeSelect || !this.aggregateClearBtn) return;
    const aggregateCount = this.params.core.getAggregateModel().length;
    const lockedToPage = this.params.core.isAggregateScopeLockedToPage();
    this.syncWholeDatasetOption(lockedToPage);
    // The control shows the scope in force — "none" included, which the lock does not touch. The
    // core never holds "all" while locked; the fallback only guards a stale read.
    const scope = this.params.core.getAggregateScope();
    this.aggregateScopeSelect.value = lockedToPage && scope === "all" ? "page" : scope;
    // The lock concerns one choice, not the control: None and Current page stay reachable.
    this.aggregateScopeSelect.disabled = aggregateCount === 0;
    this.aggregateClearBtn.disabled = aggregateCount === 0;

    const paginationEnabled = this.params.core.getPaginationInfo().paginationEnabled;
    this.paginator.classList.toggle("visible", this.footerVisible(paginationEnabled, aggregateCount));
  }

  /**
   * "Entire dataset" while the grid cannot serve it (the server-side row model without a server
   * aggregation source): greyed out with the configured explanation as the control's tooltip, or
   * taken out of the list — `paginationControls.aggregateScope` decides. Back the moment a source
   * exists.
   */
  private syncWholeDatasetOption(lockedToPage: boolean): void {
    const option = this.aggregateScopeAllOption;
    if (!option) return;
    const { whenUnavailable, unavailableMessage } = this.controlsOptions.aggregateScope;
    const hidden = lockedToPage && whenUnavailable === "hidden";
    // Removed rather than marked `hidden`: not every browser hides an <option hidden>.
    if (hidden) {
      option.remove();
    } else if (option.parentNode !== this.aggregateScopeSelect) {
      this.aggregateScopeSelect.appendChild(option);
    }
    option.disabled = lockedToPage && !hidden;
    const title = lockedToPage && !hidden ? unavailableMessage : "";
    if (title) this.aggregateScopeSelect.title = title;
    else this.aggregateScopeSelect.removeAttribute("title");
  }

  private hasAggregatableColumns(): boolean {
    return this.params.core.getColumnModel().getLeaves().some(
      column => !column.isInternal() && column.aggregatable,
    );
  }

  togglePagination(pagination: boolean) {
    const current = this.params.core.getPaginationInfo();
    const next = isTrue(pagination);
    if (current.paginationEnabled === next) return;
    this.params.resetScrollPosition();
    this.params.core.dispatch({
      type: "paginationSet",
      enabled: next,
      pageIndex: 0,
      pageSize: current.pageSize,
    });
  }

  goToPage(pageIdx: number) {
    this.params.resetScrollPosition();
    this.params.core.dispatch({
      type: "paginationSet",
      enabled: true,
      pageIndex: pageIdx,
      pageSize: this.params.core.getPaginationInfo().pageSize,
    });
  }
}
