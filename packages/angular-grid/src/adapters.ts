import {
  ApplicationRef,
  ComponentRef,
  EnvironmentInjector,
  NgZone,
  Type,
  createComponent,
  reflectComponentType,
} from "@angular/core";
import type { ComponentMirror } from "@angular/core";
import type {
  ActionFrameComponent,
  ActionFrameComponentClass,
  ActionFrameComponentParams,
  CellEditor,
  CellEditorClass,
  CellRenderer,
  CellRendererAlias,
  CellRendererClass,
  CellRendererParams,
  ColDef,
  DefaultColDef,
  FilterParams,
  HeaderComponent,
  HeaderComponentClass,
  HeaderComponentParams,
  IActionFrameComponent,
  IHeaderComponent,
  ICellEditor,
  ICellEditorParams,
  ICellRenderer,
  ITooltipComponent,
  TooltipComponent,
  TooltipComponentClass,
  TooltipComponentParams,
  RowPresentation,
  RowPresentationParams,
  ISetFilterComponent,
  SetFilterComponent,
  SetFilterComponentClass,
} from "@agility-workbench/grid";
import {
  isClassActionFrameComponent,
  isClassHeaderComponent,
  isClassRenderer,
  isClassTooltipComponent,
  isClassSetFilterComponent,
} from "@agility-workbench/grid";
import type {
  NgColDef,
  NgComponent,
  NgDefaultColDef,
  NgGetRowPresentation,
  NgFilterParams,
  NgPartialColDef,
} from "./interface";

/** True when `value` is a compiled Angular component class (vs a core class or plain function). */
export function isNgComponent(value: unknown): value is Type<unknown> {
  return typeof value === "function" && reflectComponentType(value as Type<unknown>) !== null;
}

/**
 * Push params into a freshly created / refreshing component using whichever contract it implements:
 * `awbInit(params)` (interface style) or a declared input named `params` (signal-input style).
 */
function deliverParams(
  ref: ComponentRef<unknown>,
  mirror: ComponentMirror<unknown>,
  params: object,
  kind: string,
): void {
  const instance = ref.instance as { awbInit?: (p: object) => void };
  if (typeof instance.awbInit === "function") {
    instance.awbInit(params);
    return;
  }
  if (mirror.inputs.some((i) => i.templateName === "params" || i.propName === "params")) {
    ref.setInput("params", params);
    return;
  }
  throw new Error(
    `[agility-workbench] ${kind} component ${mirror.selector || ref.componentType.name} must either ` +
      `implement awbInit(params) or declare an input named 'params'.`,
  );
}

interface MountedComponent<I = unknown> {
  readonly instance: I;
  /** Re-deliver params. Returns false if the component asked to be recreated (awbRefresh → false). */
  refresh(params: object): boolean;
  destroy(): void;
}

/**
 * Per-grid-instance adapter context. Owns the Angular machinery (injector, ApplicationRef, zone)
 * needed to host arbitrary Angular components inside DOM elements owned by the framework-agnostic
 * core, plus per-component caches so the same component class always maps to the same adapter class
 * (core treats the renderer class identity as the "did the renderer change?" key).
 */
export class NgAdapters {
  private readonly rendererCache = new WeakMap<object, CellRendererClass>();
  private readonly tooltipCache = new WeakMap<object, TooltipComponentClass>();
  private readonly actionFrameCache = new WeakMap<object, ActionFrameComponentClass>();
  private readonly editorCache = new WeakMap<object, CellEditorClass>();
  private readonly setFilterComponentCache = new WeakMap<object, SetFilterComponentClass<any>>();
  private readonly headerComponentCache = new WeakMap<object, HeaderComponentClass>();

  constructor(
    private readonly appRef: ApplicationRef,
    private readonly envInjector: EnvironmentInjector,
    private readonly zone: NgZone,
  ) {}

  /**
   * Create `component` with `hostElement` as its host, deliver params, attach it to the app for
   * change detection, and run the first CD cycle synchronously (the grid may read the DOM / call
   * imperative methods immediately after init). Runs inside the Angular zone so template event
   * listeners registered during creation trigger change detection in zone-based apps — the grid
   * core itself lives outside the zone.
   */
  mount<I>(component: Type<unknown>, params: object, hostElement: HTMLElement, kind: string): MountedComponent<I> {
    return this.zone.run(() => {
      const mirror = reflectComponentType(component)!;
      const ref = createComponent(component, {
        environmentInjector: this.envInjector,
        hostElement,
      });
      deliverParams(ref, mirror, params, kind);
      this.appRef.attachView(ref.hostView);
      ref.changeDetectorRef.detectChanges();

      return {
        instance: ref.instance as I,
        refresh: (p: object): boolean => {
          return this.zone.run(() => {
            const instance = ref.instance as { awbRefresh?: (p: object) => boolean };
            let handled = true;
            if (typeof instance.awbRefresh === "function") {
              handled = instance.awbRefresh(p) !== false;
            } else {
              deliverParams(ref, mirror, p, kind);
            }
            ref.changeDetectorRef.detectChanges();
            return handled;
          });
        },
        destroy: () => this.zone.run(() => ref.destroy()),
      };
    });
  }

  // --- cell renderers -------------------------------------------------------------------------

  // Overloads: a plain renderer input (the full-width renderer, which has no alias) adapts to a
  // plain renderer, so callers assigning into `CellRenderer`-typed option fields stay typed.
  adaptCellRenderer(renderer: CellRenderer | NgComponent | undefined): CellRenderer | undefined;
  adaptCellRenderer(
    renderer: CellRenderer | CellRendererAlias | NgComponent | undefined,
  ): CellRenderer | CellRendererAlias | undefined;
  adaptCellRenderer(
    renderer: CellRenderer | CellRendererAlias | NgComponent | undefined,
  ): CellRenderer | CellRendererAlias | undefined {
    if (!renderer) return undefined;
    if (typeof renderer === "function" && isClassRenderer(renderer as CellRenderer)) {
      return renderer as CellRenderer;
    }
    if (!isNgComponent(renderer)) return renderer as CellRenderer;

    const cached = this.rendererCache.get(renderer);
    if (cached) return cached;

    const adapted = this.createRendererClass(renderer);
    this.rendererCache.set(renderer, adapted);
    return adapted;
  }

  private createRendererClass(component: Type<unknown>): CellRendererClass {
    const adapters = this;
    return class NgCellRendererAdapter implements ICellRenderer {
      private el = document.createElement("span");
      private mounted: MountedComponent | null = null;

      init(params: CellRendererParams): void {
        this.el.style.display = "inline-flex";
        this.el.style.alignItems = "center";
        this.el.style.width = "100%";
        this.el.style.height = "100%";
        this.el.style.overflow = "hidden";
        this.mounted = adapters.mount(component, getRendererProps(params), this.el, "cellRenderer");
      }

      getGui(): HTMLElement {
        return this.el;
      }

      refresh(params: CellRendererParams): boolean {
        return this.mounted?.refresh(getRendererProps(params)) ?? false;
      }

      destroy(): void {
        this.mounted?.destroy();
        this.mounted = null;
      }
    };
  }

  // --- tooltips --------------------------------------------------------------------------------

  adaptTooltip(comp: TooltipComponent | NgComponent | undefined): TooltipComponent | undefined {
    if (!comp) return undefined;
    if (typeof comp === "function" && isClassTooltipComponent(comp as TooltipComponent)) {
      return comp as TooltipComponent;
    }
    if (!isNgComponent(comp)) return comp as TooltipComponent;

    const cached = this.tooltipCache.get(comp);
    if (cached) return cached;

    const adapted = this.createTooltipClass(comp);
    this.tooltipCache.set(comp, adapted);
    return adapted;
  }

  /** Adapt an Angular tooltip component returned dynamically by `getRowPresentation`. */
  adaptGetRowPresentation(
    getter: NgGetRowPresentation | undefined,
  ): ((params: RowPresentationParams) => RowPresentation | null | undefined) | undefined {
    if (!getter) return undefined;
    return (params) => {
      const presentation = getter(params);
      if (!presentation || typeof presentation.tooltip !== "object" || presentation.tooltip == null) {
        return presentation as RowPresentation | null | undefined;
      }
      return {
        ...presentation,
        tooltip: {
          ...presentation.tooltip,
          component: this.adaptTooltip(presentation.tooltip.component),
        },
      } as RowPresentation;
    };
  }

  /** headerTooltip may be a plain string (pass through) or a component (adapt like a tooltip). */
  adaptHeaderTooltip(
    ht: string | TooltipComponent | NgComponent | undefined,
  ): string | TooltipComponent | undefined {
    if (ht == null || typeof ht === "string") return ht;
    return this.adaptTooltip(ht);
  }

  private createTooltipClass(component: Type<unknown>): TooltipComponentClass {
    const adapters = this;
    return class NgTooltipAdapter implements ITooltipComponent {
      private el = document.createElement("div");
      private mounted: MountedComponent | null = null;

      init(params: TooltipComponentParams): void {
        // One component instance lives for the life of this tooltip; refresh re-delivers params
        // rather than recreating, so interactive content keeps its state across repositions.
        this.mounted = adapters.mount(component, getTooltipProps(params), this.el, "tooltip");
      }

      getGui(): HTMLElement {
        return this.el;
      }

      refresh(params: TooltipComponentParams): boolean {
        return this.mounted?.refresh(getTooltipProps(params)) ?? false;
      }

      destroy(): void {
        this.mounted?.destroy();
        this.mounted = null;
      }
    };
  }

  // --- ActionFrame -----------------------------------------------------------------------------

  adaptActionFrame(
    comp: ActionFrameComponent | NgComponent | undefined,
  ): ActionFrameComponent | undefined {
    if (!comp) return undefined;
    if (typeof comp === "function" && isClassActionFrameComponent(comp as ActionFrameComponent)) {
      return comp as ActionFrameComponent;
    }
    if (!isNgComponent(comp)) return comp as ActionFrameComponent;

    const cached = this.actionFrameCache.get(comp);
    if (cached) return cached;

    const adapted = this.createActionFrameClass(comp);
    this.actionFrameCache.set(comp, adapted);
    return adapted;
  }

  private createActionFrameClass(component: Type<unknown>): ActionFrameComponentClass {
    const adapters = this;
    return class NgActionFrameAdapter implements IActionFrameComponent {
      private el = document.createElement("div");
      private mounted: MountedComponent | null = null;

      init(params: ActionFrameComponentParams): void {
        // One component instance for the life of the open frame; refresh re-delivers params so the
        // form keeps its state across repositions (scroll tracking repositions, not remounts).
        this.mounted = adapters.mount(component, getActionFrameProps(params), this.el, "actionFrame");
      }

      getGui(): HTMLElement {
        return this.el;
      }

      refresh(params: ActionFrameComponentParams): boolean {
        return this.mounted?.refresh(getActionFrameProps(params)) ?? false;
      }

      destroy(): void {
        this.mounted?.destroy();
        this.mounted = null;
      }
    };
  }

  // --- header components -----------------------------------------------------------------------

  /**
   * Adapt a `headerComponent` / `headerCellComponent`. Core class components and the core function
   * form pass through; an Angular component is mounted into the header slot.
   */
  adaptHeaderComponent(comp: HeaderComponent | NgComponent | undefined): HeaderComponent | undefined {
    if (!comp) return undefined;
    if (typeof comp === "function" && isClassHeaderComponent(comp as HeaderComponent)) {
      return comp as HeaderComponent;
    }
    if (!isNgComponent(comp)) return comp as HeaderComponent;

    const cached = this.headerComponentCache.get(comp);
    if (cached) return cached;

    const adapted = this.createHeaderComponentClass(comp);
    this.headerComponentCache.set(comp, adapted);
    return adapted;
  }

  private createHeaderComponentClass(component: Type<unknown>): HeaderComponentClass {
    const adapters = this;
    return class NgHeaderComponentAdapter implements IHeaderComponent {
      private el = document.createElement("div");
      private mounted: MountedComponent | null = null;

      init(params: HeaderComponentParams): void {
        // Same box the core gives its function form, so an Angular header lays out like a native one.
        this.el.className = "pte-hcell-custom-root";
        this.el.style.display = "flex";
        this.el.style.alignItems = "center";
        this.el.style.width = "100%";
        this.el.style.height = "100%";
        this.el.style.overflow = "hidden";
        // One component instance per header cell; sort/filter refreshes re-deliver params (an
        // awbRefresh returning false asks the grid to recreate it). Header rebuilds destroy it.
        this.mounted = adapters.mount(component, params, this.el, "headerComponent");
      }

      getGui(): HTMLElement {
        return this.el;
      }

      refresh(params: HeaderComponentParams): boolean {
        return this.mounted?.refresh(params) ?? false;
      }

      destroy(): void {
        this.mounted?.destroy();
        this.mounted = null;
      }
    };
  }

  // --- cell editors ----------------------------------------------------------------------------

  adaptCellEditor(editor: CellEditor | NgComponent | undefined): CellEditor | undefined {
    if (editor == null) return undefined;
    if (typeof editor === "string") return editor; // built-in alias
    if (isCoreEditorClass(editor)) return editor as CellEditor;
    if (!isNgComponent(editor)) return editor as CellEditor;

    const cached = this.editorCache.get(editor);
    if (cached) return cached;

    const adapted = this.createEditorClass(editor);
    this.editorCache.set(editor, adapted);
    return adapted;
  }

  private createEditorClass(component: Type<unknown>): CellEditorClass {
    const adapters = this;
    type EditorInstance = {
      getValue?: () => unknown;
      isParsed?: () => boolean;
      focus?: () => void;
      isCancelBeforeStart?: () => boolean;
      isCancelAfterEnd?: () => boolean;
      getValidationMessage?: () => string | null | undefined;
      isPopup?: () => boolean;
    };
    return class NgCellEditorAdapter implements ICellEditor {
      private el = document.createElement("div");
      private mounted: MountedComponent<EditorInstance> | null = null;

      init(params: ICellEditorParams): void {
        this.el.style.width = "100%";
        this.el.style.height = "100%";
        // mount() runs the first change-detection cycle synchronously, so the instance is fully
        // initialized before the grid calls focus()/getValue().
        this.mounted = adapters.mount<EditorInstance>(component, params, this.el, "cellEditor");
      }

      getGui(): HTMLElement {
        return this.el;
      }

      getValue(): unknown {
        return this.mounted?.instance.getValue?.();
      }

      isParsed(): boolean {
        return this.mounted?.instance.isParsed?.() ?? false;
      }

      focus(): void {
        this.mounted?.instance.focus?.();
      }

      isCancelBeforeStart(): boolean {
        return this.mounted?.instance.isCancelBeforeStart?.() ?? false;
      }

      isCancelAfterEnd(): boolean {
        return this.mounted?.instance.isCancelAfterEnd?.() ?? false;
      }

      getValidationMessage(): string | null | undefined {
        return this.mounted?.instance.getValidationMessage?.();
      }

      isPopup(): boolean {
        return this.mounted?.instance.isPopup?.() ?? false;
      }

      destroy(): void {
        // Defer teardown out of the current commit/keyboard dispatch: the destroy may be triggered
        // by an event fired from inside the component's own template.
        const mounted = this.mounted;
        this.mounted = null;
        if (mounted) queueMicrotask(() => mounted.destroy());
      }
    };
  }

  // --- set-filter value components ------------------------------------------------------------

  private adaptSetFilterComponent<P extends object>(
    component: SetFilterComponent<P> | NgComponent | undefined,
  ): SetFilterComponent<P> | undefined {
    if (!component) return undefined;
    if (
      typeof component === "function" &&
      isClassSetFilterComponent(component as SetFilterComponent<P>)
    ) {
      return component as SetFilterComponent<P>;
    }
    if (!isNgComponent(component)) return component as SetFilterComponent<P>;

    const cached = this.setFilterComponentCache.get(component);
    if (cached) return cached as SetFilterComponentClass<P>;

    const adapted = this.createSetFilterComponentClass<P>(component);
    this.setFilterComponentCache.set(component, adapted);
    return adapted;
  }

  private createSetFilterComponentClass<P extends object>(component: Type<unknown>): SetFilterComponentClass<P> {
    const adapters = this;
    return class NgSetFilterComponentAdapter implements ISetFilterComponent<P> {
      private el = document.createElement("span");
      private mounted: MountedComponent | null = null;

      init(params: P): void {
        this.mounted = adapters.mount(component, params, this.el, "setFilterValueComponent");
      }

      getGui(): HTMLElement {
        return this.el;
      }

      refresh(params: P): boolean {
        return this.mounted?.refresh(params) ?? false;
      }

      destroy(): void {
        this.mounted?.destroy();
        this.mounted = null;
      }
    };
  }

  private adaptFilterParams(filterParams: NgFilterParams | undefined): FilterParams | undefined {
    if (!filterParams) return undefined;
    return {
      ...filterParams,
      valueComponent: this.adaptSetFilterComponent(filterParams.valueComponent),
      selectAllComponent: this.adaptSetFilterComponent(filterParams.selectAllComponent),
      blanksComponent: this.adaptSetFilterComponent(filterParams.blanksComponent),
      groupComponent: this.adaptSetFilterComponent(filterParams.groupComponent),
    };
  }

  // --- column defs -----------------------------------------------------------------------------

  /**
   * Adapt the Angular-aware components carried by a single column def into their core equivalents.
   * Used for real column defs and, via {@link adaptDefaultColDef}, the grid-level `defaultColDef`.
   */
  adaptColDef(colDef: NgColDef): ColDef {
    return {
      ...colDef,
      cellRenderer: this.adaptCellRenderer(colDef.cellRenderer),
      cellEditor: this.adaptCellEditor(colDef.cellEditor),
      tooltipComponent: this.adaptTooltip(colDef.tooltipComponent),
      headerTooltip: this.adaptHeaderTooltip(colDef.headerTooltip),
      actionFrameComponent: this.adaptActionFrame(colDef.actionFrameComponent),
      filterParams: this.adaptFilterParams(colDef.filterParams),
      headerComponent: this.adaptHeaderComponent(colDef.headerComponent),
      headerCellComponent: this.adaptHeaderComponent(colDef.headerCellComponent),
      children: colDef.children ? (this.adaptColumnDefs(colDef.children) ?? undefined) : undefined,
    };
  }

  adaptColumnDefs(columnDefs?: NgColDef[] | ColDef[] | null): ColDef[] | null | undefined {
    if (columnDefs == null) return columnDefs;
    return (columnDefs as NgColDef[]).map((colDef) => this.adaptColDef(colDef));
  }

  /**
   * Adapt a grid-level `defaultColDef`: same per-field component adaptation as a real column def,
   * but only the fields actually present are adapted (it is a partial), so an omitted field stays
   * omitted rather than being forced to `undefined`.
   */
  adaptDefaultColDef(defaultColDef?: NgDefaultColDef | null): DefaultColDef | undefined {
    if (defaultColDef == null) return undefined;
    return this.adaptPartial<DefaultColDef>(defaultColDef);
  }

  /**
   * Adapt `groupColumnDef` / `pivotResultColumnDef`, the partial defs the grid layers over its
   * synthesized columns. Present-fields-only, like {@link adaptDefaultColDef}: the core layers these
   * with object spread, where an explicit `undefined` would clobber the layer beneath.
   */
  adaptPartialColDef(def?: NgPartialColDef | null): Partial<ColDef> | undefined {
    if (def == null) return undefined;
    return this.adaptPartial<Partial<ColDef>>(def);
  }

  private adaptPartial<T extends object>(def: NgPartialColDef): T {
    const next = { ...def } as Record<string, unknown>;
    if ("cellRenderer" in def) next.cellRenderer = this.adaptCellRenderer(def.cellRenderer);
    if ("cellEditor" in def) next.cellEditor = this.adaptCellEditor(def.cellEditor);
    if ("tooltipComponent" in def) next.tooltipComponent = this.adaptTooltip(def.tooltipComponent);
    if ("headerTooltip" in def) next.headerTooltip = this.adaptHeaderTooltip(def.headerTooltip);
    if ("actionFrameComponent" in def) next.actionFrameComponent = this.adaptActionFrame(def.actionFrameComponent);
    if ("filterParams" in def) next.filterParams = this.adaptFilterParams(def.filterParams);
    if ("headerComponent" in def) next.headerComponent = this.adaptHeaderComponent(def.headerComponent);
    if ("headerCellComponent" in def) {
      next.headerCellComponent = this.adaptHeaderComponent(def.headerCellComponent);
    }
    return next as T;
  }
}

function isCoreEditorClass(e: unknown): e is CellEditorClass {
  const proto = (e as { prototype?: Record<string, unknown> })?.prototype;
  return (
    typeof e === "function" &&
    !!proto &&
    typeof proto.init === "function" &&
    typeof proto.getGui === "function"
  );
}

function getRendererProps(params: CellRendererParams): CellRendererParams {
  const extraParams = params.colDef.cellRendererParams;
  if (extraParams == null || typeof extraParams !== "object") return params;
  return { ...params, ...extraParams };
}

function getTooltipProps(params: TooltipComponentParams): TooltipComponentParams {
  const extraParams = params.colDef?.tooltipComponentParams;
  if (extraParams == null || typeof extraParams !== "object") return params;
  return { ...params, ...extraParams };
}

function getActionFrameProps(params: ActionFrameComponentParams): ActionFrameComponentParams {
  const extraParams = params.colDef?.actionFrameComponentParams;
  if (extraParams == null || typeof extraParams !== "object") return params;
  return { ...params, ...extraParams };
}
