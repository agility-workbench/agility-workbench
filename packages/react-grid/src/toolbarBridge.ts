import type { GridToolbarOptions, MenuItem, ToolbarItem } from "@agility-workbench/grid";

/**
 * The `toolbar` prop is compared by its JSON (functions dropped), so an inline item list re-created
 * on every render does not rebuild the toolbar. The actions it carries still have to be the
 * latest: each item's `onClick` (and each `subMenu` entry's, by position) is forwarded as a stable
 * bridge that calls the current prop's function with the same id when it runs.
 */
export function bridgeToolbarItems(
  toolbar: GridToolbarOptions | undefined,
  latest: () => GridToolbarOptions | undefined,
): GridToolbarOptions | undefined {
  if (!toolbar?.items) return toolbar;
  const latestItem = (id: string): ToolbarItem | undefined => latest()?.items?.find(item => item.id === id);
  return {
    ...toolbar,
    items: toolbar.items.map(item => ({
      ...item,
      onClick: item.onClick ? () => latestItem(item.id)?.onClick?.() : undefined,
      subMenu: item.subMenu ? bridgeMenu(item.subMenu, () => latestItem(item.id)?.subMenu) : undefined,
    })),
  };
}

function bridgeMenu(items: MenuItem[], latest: () => MenuItem[] | undefined): MenuItem[] {
  return items.map((entry, i) => ({
    ...entry,
    onClick: entry.onClick ? () => latest()?.[i]?.onClick?.() : undefined,
    subMenu: entry.subMenu ? bridgeMenu(entry.subMenu, () => latest()?.[i]?.subMenu) : undefined,
  }));
}
