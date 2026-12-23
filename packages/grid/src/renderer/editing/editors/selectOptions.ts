import type { ICellEditorParams, SelectCellEditorParams, SelectEditorOption } from "../cellEditor";

/** A select option with its label resolved. */
export interface ResolvedSelectOption {
  value: any;
  label: string;
}

function normalizeOption(opt: SelectEditorOption): ResolvedSelectOption {
  if (opt != null && typeof opt === "object" && "value" in opt) {
    return { value: opt.value, label: opt.label ?? String(opt.value) };
  }
  return { value: opt, label: String(opt) };
}

/**
 * Resolve `cellEditorParams.values` for the select editors: a static array, "fromRows" (distinct
 * column values, also the fallback when no source is configured), or an async loader. `onOptions`
 * is called once with the options, synchronously unless the source is a loader, in which case
 * `onLoading` is called first; a failed load is logged and yields no options. The cell's current
 * value is put first when the source does not offer it, so it always stays selectable. Nothing is
 * called after `signal` aborts.
 */
export function loadSelectOptions(
  params: ICellEditorParams,
  signal: AbortSignal,
  onLoading: () => void,
  onOptions: (options: ResolvedSelectOption[]) => void,
): void {
  const done = (raw: SelectEditorOption[]) => {
    if (signal.aborted) return;
    const options = raw.map(normalizeOption);
    if (params.value != null && !options.some(o => o.value === params.value)) {
      options.unshift({ value: params.value, label: String(params.value) });
    }
    onOptions(options);
  };

  const source = (params.editorParams as SelectCellEditorParams | undefined)?.values;
  if (Array.isArray(source)) return done(source);
  if (typeof source !== "function") return done(params.getDistinctColumnValues());

  const fail = (err: any) => {
    if (signal.aborted) return;
    console.error("Failed to load select editor values", err);
    done([]);
  };
  onLoading();
  try {
    const ret = source({ col: params.col, row: params.row, signal, success: done, error: fail });
    if (ret && typeof (ret as Promise<void>).catch === "function") (ret as Promise<void>).catch(fail);
  } catch (err) {
    fail(err);
  }
}
