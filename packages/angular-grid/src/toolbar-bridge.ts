import type { GridToolbarOptions, MenuItem, ToolbarItem } from "@agility-workbench/grid";

/**
 * The `toolbar` input is compared by its JSON (functions dropped), so a new object with the same
 * shape does not rebuild the toolbar. The actions it carries still have to be the latest: each
 * item's `onClick` (and each `subMenu` entry's, by position) is forwarded as a stable bridge that
 * calls the current input's function with the same id, inside Angular's zone via `run`.
 */
export function bridgeToolbarItems(
  toolbar: GridToolbarOptions | undefined,
  latest: () => GridToolbarOptions | undefined,
  run: (fn: () => void) => void,
): GridToolbarOptions | undefined {
  if (!toolbar?.items) return toolbar;
  const latestItem = (id: string): ToolbarItem | undefined => latest()?.items?.find(item => item.id === id);
  const call = (fn: (() => void) | undefined) => { if (fn) run(fn); };
  const bridgeMenu = (items: MenuItem[], current: () => MenuItem[] | undefined): MenuItem[] =>
    items.map((entry, i) => ({
      ...entry,
      onClick: entry.onClick ? () => call(current()?.[i]?.onClick) : undefined,
      subMenu: entry.subMenu ? bridgeMenu(entry.subMenu, () => current()?.[i]?.subMenu) : undefined,
    }));
  return {
    ...toolbar,
    items: toolbar.items.map(item => ({
      ...item,
      onClick: item.onClick ? () => call(latestItem(item.id)?.onClick) : undefined,
      subMenu: item.subMenu ? bridgeMenu(item.subMenu, () => latestItem(item.id)?.subMenu) : undefined,
    })),
  };
}
