import type { ICellEditor, ICellEditorParams } from "../cellEditor";
import { defaultLocaleText, localeTextFromApi, type LocaleTextResolver } from "../../../interfaces/locale";
import { div } from "../../element";
import { loadSelectOptions, type ResolvedSelectOption } from "./selectOptions";

/** Options put in the DOM at a time; more follow as the list scrolls or the highlight moves on. */
const CHUNK = 100;
/** Rows PageUp / PageDown move the highlight by. */
const PAGE = 8;

let nextId = 0;

/**
 * Searchable dropdown (`cellEditor: "searchSelect"`): a search box over a list of options, in a
 * popup. Takes the same `cellEditorParams.values` as the select editor. Focus stays in the search
 * box, which is an ARIA combobox: the arrow keys move a highlight through the list and typing
 * filters it by label, highlighting the first match.
 *
 * Enter, Tab and a click choose the highlighted option. Leaving any other way (a click elsewhere,
 * `api.stopEditing()`) keeps the cell's value: what was typed is a search, not a value. Enter or Tab
 * on a search nothing matches is refused, as an invalid edit.
 */
export class SearchSelectCellEditor implements ICellEditor {
  private readonly gui = div("pte-search-select");
  private readonly input = document.createElement("input");
  private readonly list = div("pte-search-select-list");
  private readonly status = div("pte-search-select-status");
  private readonly idPrefix = `pte-search-select-${++nextId}`;
  private readonly abort = new AbortController();
  private t: LocaleTextResolver = defaultLocaleText;
  private api: ICellEditorParams["api"] | null = null;
  private currentValue: any;
  private options: ResolvedSelectOption[] = [];
  private matches: ResolvedSelectOption[] = [];
  private rendered = 0;
  private highlighted = -1;
  private loading = false;
  // Enter, Tab or a click asked for the highlighted option.
  private choosing = false;

  init(params: ICellEditorParams): void {
    this.api = params.api;
    this.t = localeTextFromApi(params.api);
    this.currentValue = params.value;

    const { input, list, status } = this;
    input.type = "text";
    input.className = "pte-search-select-input";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = params.charPress ?? "";
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", `${this.idPrefix}-list`);
    input.setAttribute("aria-label", this.t("selectEditorSearch"));
    list.id = `${this.idPrefix}-list`;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", params.col.label || params.col.key);
    status.setAttribute("role", "status");
    this.gui.append(input, list, status);

    input.addEventListener("input", this.onInput);
    input.addEventListener("keydown", this.onKeyDown);
    list.addEventListener("mousedown", this.onListMouseDown);
    list.addEventListener("click", this.onListClick);
    list.addEventListener("scroll", this.onListScroll);

    loadSelectOptions(params, this.abort.signal, () => {
      this.loading = true;
      this.refresh();
    }, (options) => {
      this.loading = false;
      this.options = options;
      const current = options.find(o => o.value === this.currentValue);
      input.placeholder = current && current.value != null ? current.label : this.t("selectEditorSearch");
      this.refresh();
      this.holdListHeight();
    });
  }

  private onInput = () => {
    this.choosing = false;
    this.refresh();
  };

  // Runs before the grid's own handler on the popup around it, which commits on Enter and Tab.
  private onKeyDown = (e: KeyboardEvent) => {
    // Enter accepting an input-method composition is not a choice.
    if (e.isComposing) {
      e.stopPropagation();
      return;
    }
    // The combinations the grid commits on (see CellEditRenderer.onEditorKeyDown), and no others.
    const system = e.ctrlKey || e.metaKey;
    if (e.key === "Enter" ? !e.altKey : e.key === "Tab" && !system && !e.altKey) {
      // With nothing typed and nothing highlighted there is no choice to refuse.
      this.choosing = this.highlighted >= 0 || this.query() !== "";
      return;
    }
    if (system || e.altKey) return;
    switch (e.key) {
      case "ArrowDown": this.highlight(this.highlighted + 1); break;
      case "ArrowUp": this.highlight(this.highlighted < 0 ? this.matches.length - 1 : this.highlighted - 1); break;
      case "PageDown": this.highlight(this.highlighted + PAGE); break;
      case "PageUp": this.highlight(this.highlighted - PAGE); break;
      default: return;
    }
    e.preventDefault();
  };

  // Keep focus in the search box, also when the list's scrollbar is pressed.
  private onListMouseDown = (e: MouseEvent) => e.preventDefault();

  private onListClick = (e: MouseEvent) => {
    const option = (e.target as HTMLElement).closest<HTMLElement>("[role=option]");
    if (!option) return;
    this.highlight(Number(option.dataset.index));
    this.choosing = true;
    this.api?.stopEditing();
  };

  private onListScroll = () => {
    const { list } = this;
    if (list.scrollTop + list.clientHeight * 2 >= list.scrollHeight) this.renderUpTo(this.rendered + CHUNK);
  };

  private query(): string {
    return this.input.value.trim().toLowerCase();
  }

  /** Filter by the search text and draw the matches from the top. */
  private refresh(): void {
    const query = this.query();
    this.matches = query === "" ? this.options : this.options.filter(o => o.label.toLowerCase().includes(query));
    this.rendered = 0;
    this.highlighted = -1;
    this.list.replaceChildren();
    this.list.scrollTop = 0;
    this.renderUpTo(CHUNK);
    this.status.textContent = this.loading
      ? this.t("selectEditorLoading")
      : this.matches.length === 0 ? this.t("selectEditorNoMatches") : "";
    // The cell's own value to begin with, then the first match of a search.
    this.highlight(query === "" ? this.matches.findIndex(o => o.value === this.currentValue) : 0);
  }

  private renderUpTo(count: number): void {
    const end = Math.min(count, this.matches.length);
    for (let i = this.rendered; i < end; i++) {
      const option = div("pte-search-select-option");
      option.id = `${this.idPrefix}-${i}`;
      option.dataset.index = String(i);
      option.textContent = this.matches[i].label;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(this.matches[i].value === this.currentValue));
      // The DOM holds only the first options of a long list.
      option.setAttribute("aria-setsize", String(this.matches.length));
      option.setAttribute("aria-posinset", String(i + 1));
      this.list.appendChild(option);
    }
    this.rendered = Math.max(this.rendered, end);
  }

  private highlight(index: number): void {
    this.list.children[this.highlighted]?.classList.remove("pte-search-select-option-active");
    this.highlighted = this.matches.length === 0 || index < 0 && this.highlighted < 0
      ? -1
      : Math.min(Math.max(index, 0), this.matches.length - 1);
    if (this.highlighted < 0) {
      this.input.removeAttribute("aria-activedescendant");
      return;
    }
    this.renderUpTo(this.highlighted + PAGE);
    const option = this.list.children[this.highlighted] as HTMLElement;
    option.classList.add("pte-search-select-option-active");
    this.input.setAttribute("aria-activedescendant", option.id);
    this.revealOption(option);
  }

  // Scrolls the list alone: scrollIntoView would also scroll whatever the grid sits in.
  private revealOption(option: HTMLElement): void {
    const { list } = this;
    const top = option.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + option.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + option.offsetHeight - list.clientHeight;
    }
  }

  /**
   * Hold the full list's height while a search shortens it. Near the bottom of the window the popup
   * is pushed up to fit, so a shrinking list would move the search box while the user types.
   */
  private holdListHeight(): void {
    this.list.style.height = "";
    const height = this.query() === "" ? this.list.offsetHeight : 0;
    if (height > 0) this.list.style.height = `${height}px`;
  }

  getGui(): HTMLElement {
    return this.gui;
  }

  isPopup(): boolean {
    return true;
  }

  isParsed(): boolean {
    return true;
  }

  getValue(): unknown {
    return this.matches[this.highlighted]?.value;
  }

  isCancelAfterEnd(): boolean {
    return !this.choosing || this.loading;
  }

  getValidationMessage(): string | null {
    return this.highlighted < 0 ? this.t("selectEditorNoMatches") : null;
  }

  focus(): void {
    this.input.focus();
    // Laid out only now: init runs before the popup is on the page.
    this.holdListHeight();
    const option = this.list.children[this.highlighted] as HTMLElement | undefined;
    if (option) this.revealOption(option);
  }

  destroy(): void {
    this.abort.abort();
  }
}
