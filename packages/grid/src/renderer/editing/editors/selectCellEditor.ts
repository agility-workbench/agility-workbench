import { ICellEditor, ICellEditorParams } from "../cellEditor";
import { defaultLocaleText, localeTextFromApi, type LocaleTextResolver } from "../../../interfaces/locale";
import { loadSelectOptions, type ResolvedSelectOption } from "./selectOptions";

const SELECT_CLASS = "pte-cell-editor-select";

/**
 * Dropdown editor: a native <select>. Options come from cellEditorParams.values, which may be a
 * static array, "fromRows" (distinct column values), or an async loader. getValue() returns the
 * selected raw value. isParsed = true.
 *
 * While async values load, the select shows a disabled "Loading…" option and is repopulated
 * (preserving the current value) once they arrive. The load is aborted on destroy. Committing
 * before they arrive is a cancel (isCancelAfterEnd).
 */
export class SelectCellEditor implements ICellEditor {
  private select!: HTMLSelectElement;
  private currentValue: any;
  private options: ResolvedSelectOption[] = [];
  private abort = new AbortController();
  private t: LocaleTextResolver = defaultLocaleText;

  init(params: ICellEditorParams): void {
    this.currentValue = params.value;
    this.t = localeTextFromApi(params.api);
    const select = document.createElement("select");
    select.className = SELECT_CLASS;
    this.select = select;
    loadSelectOptions(params, this.abort.signal, () => this.renderLoading(), options => this.setOptions(options));
  }

  private renderLoading(): void {
    this.select.replaceChildren();
    const opt = document.createElement("option");
    opt.textContent = this.t("selectEditorLoading");
    opt.disabled = true;
    opt.selected = true;
    this.select.appendChild(opt);
    this.select.disabled = true;
  }

  private setOptions(options: ResolvedSelectOption[]): void {
    this.options = options;
    this.select.disabled = false;
    this.select.replaceChildren();
    for (let i = 0; i < this.options.length; i++) {
      const o = this.options[i];
      const el = document.createElement("option");
      el.value = String(i); // index-based so non-string values round-trip exactly
      el.textContent = o.label;
      if (o.value === this.currentValue) el.selected = true;
      this.select.appendChild(el);
    }
  }

  getGui(): HTMLElement {
    return this.select;
  }

  getValue(): unknown {
    const idx = Number(this.select.value);
    const opt = this.options[idx];
    return opt ? opt.value : this.currentValue;
  }

  isParsed(): boolean {
    return true;
  }

  // Committing while the values are still loading would only write back the value the cell
  // already holds; treat it as a cancel instead.
  isCancelAfterEnd(): boolean {
    return this.select.disabled;
  }

  focus(): void {
    this.select.focus();
  }

  destroy(): void {
    this.abort.abort();
  }
}
