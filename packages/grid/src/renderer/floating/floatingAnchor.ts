import { div } from "../element";
import { isRtl } from "../layout/direction";
import { portalOutOfRoot } from "./portal";

/**
 * FloatingAnchor — the shared geometry + mount layer for grid overlays that pin to a cell or the
 * pointer (tooltips today, ActionFrame later). It owns NO feature logic: callers supply the content
 * element and a way to locate the anchor, and this class handles mounting into a fixed-position
 * layer, computing placement, and clamping to the visible bounds.
 *
 * Mirrors the positioning approach in {@link MenuRenderer} (getBoundingClientRect → flip/clamp
 * against the root bounds) but is decoupled from menu semantics. Each consumer constructs its own
 * instance against the grid root so z-index bands don't collide.
 *
 * Virtualization note: the grid recycles row/cell DOM as it scrolls, so a floating element must
 * never retain a live `eCell` reference. The caller passes a `getAnchorRect()` thunk that re-derives
 * the rect on demand (from `{viewIdx, colIdx}` or similar); {@link reposition} re-invokes it.
 */

export type FloatingPlacement = "top" | "bottom" | "left" | "right" | "auto";

/** How the floating element is positioned relative to its trigger. */
export type FloatingMode =
  /** Pinned to an anchor rectangle (a cell). Stable; supports interactive content. */
  | { kind: "anchored"; getAnchorRect: () => DOMRect | null; placement?: FloatingPlacement }
  /**
   * Lies over an anchor rectangle (a popup cell editor): its top inline-start corner on the
   * anchor's, never smaller than the anchor, and kept inside the viewport rather than the grid, so
   * an editor taller than a small grid is not squeezed into it. Always sticky: while the anchor is
   * out of view the floater is parked off-screen, not hidden, so a focused control inside keeps
   * both its focus and its text.
   */
  | { kind: "over"; getAnchorRect: () => DOMRect | null }
  /** Follows the pointer. Display-only (you can't click a floater you're chasing). */
  | { kind: "follow"; x: number; y: number };

export interface FloatingShowOptions {
  mode: FloatingMode;
  /** Gap in px between the anchor/pointer and the floating element. Default 8. */
  offset?: number;
  /** Extra class(es) placed on the overlay root (e.g. "pte-tooltip"). */
  className?: string;
  /**
   * Mount outside the grid root — in `document.body`, or in the grid's shadow root when the grid is
   * mounted inside one (see `portal.ts`). Escape hatch for content that would clip against
   * `.pte-root { overflow:hidden }` near the grid edge. The portaled layer still carries the grid's
   * theme (the root's inline `--pte-*` values are mirrored onto it). Default false (mount in root).
   */
  escapeRootClip?: boolean;
  /** Draw a small arrow pointing at the anchor. Anchored mode only. Default false. */
  arrow?: boolean;
  /**
   * Persistent anchoring (ActionFrame). When true, an anchored floater whose cell scrolls out of
   * view is *concealed* (hidden but retained) rather than torn down, and re-appears when the cell
   * scrolls back in on a later {@link reposition}. Default false — non-sticky floaters (tooltips)
   * fully hide when their anchor disappears.
   */
  sticky?: boolean;
}

/** Margin kept between the floating element and the clamp-bounds edge. */
const EDGE_MARGIN = 8;
/** Where a parked floater goes. Fixed-position, so it adds no scrollable overflow. */
const PARKED = "-20000px";

export class FloatingAnchor {
  private overlay: HTMLDivElement | null = null;
  private arrowEl: HTMLDivElement | null = null;
  private current: FloatingShowOptions | null = null;
  private mountedInBody = false;
  /** Stops mirroring the root's theme onto a portaled overlay; null while mounted in the root. */
  private unlinkPortal: (() => void) | null = null;
  private readonly resizeObserver: ResizeObserver | null;

  /**
   * @param root  The grid root (`.pte-root`) — default mount target and clamp reference.
   * @param zIndex  Stacking level for the overlay. Tooltips sit *below* the menu band (menus use
   *   9999+), so the default is under that. ActionFrame can pass its own band.
   */
  constructor(private root: HTMLElement, private zIndex: number = 9800) {
    // Framework components, images, and other async content can change size after show() performs
    // its first measurement. Reposition from the settled size so anchored overlays stay centered on
    // their trigger instead of growing down/right from a zero-sized initial host.
    this.resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver((entries) => {
          if (!this.overlay || !entries.some(entry => entry.target === this.overlay)) return;
          this.position();
        });
  }

  /** True while a floating element is on screen. */
  isOpen(): boolean {
    return this.overlay != null;
  }

  /** The live overlay element (for hit-testing a grace bridge, aria wiring, etc.), or null. */
  getOverlay(): HTMLElement | null {
    return this.overlay;
  }

  /**
   * Mount `content` and position it per `opts`. Replaces any currently-shown content (a single
   * instance shows one floater at a time). Returns the overlay root.
   */
  show(content: HTMLElement, opts: FloatingShowOptions): HTMLElement {
    const overlay = this.ensureOverlay(opts);
    // Treat every replacement as a fresh observation. Consecutive framework tooltips can collapse
    // to an empty host and grow back to exactly the previous size within one rendering frame; a
    // continuously-attached ResizeObserver is allowed to coalesce that into "no size change".
    this.resizeObserver?.unobserve(overlay);
    overlay.replaceChildren(content);
    if (opts.arrow && opts.mode.kind === "anchored") {
      this.arrowEl = div("pte-floating-arrow");
      overlay.appendChild(this.arrowEl);
    } else {
      this.arrowEl = null;
    }
    this.current = opts;
    this.position();
    // position() tears down a transient floater when its anchor has disappeared. Do not retain that
    // detached overlay in ResizeObserver until destroy(); a future show will create and observe a
    // fresh one.
    if (this.overlay === overlay) this.resizeObserver?.observe(overlay);
    return overlay;
  }

  /**
   * Recompute position from the current mode. For anchored mode this re-invokes `getAnchorRect()`,
   * so it is safe to call after layout changes; if the anchor has disappeared (scrolled out / cell
   * recycled) the floater is hidden.
   */
  reposition(): void {
    if (!this.overlay || !this.current) return;
    this.position();
  }

  /**
   * Move an already-open follow-mode floater to the latest pointer coordinates without remounting
   * its content. No-op for anchored or closed floaters.
   */
  updateFollowPosition(x: number, y: number): void {
    if (!this.overlay || !this.current || this.current.mode.kind !== "follow") return;
    this.current.mode = { kind: "follow", x, y };
    this.position();
  }

  /** Remove the floating element from the DOM and drop all state. Idempotent. */
  hide(): void {
    if (this.overlay) this.resizeObserver?.unobserve(this.overlay);
    this.unlinkPortal?.();
    this.unlinkPortal = null;
    // remove(), not parentElement.removeChild: a portaled overlay may sit directly under a
    // ShadowRoot, which is its parentNode but not a parentElement.
    this.overlay?.remove();
    this.overlay = null;
    this.arrowEl = null;
    this.current = null;
  }

  /**
   * Visually hide the overlay but KEEP it mounted and retain `current`, so a later
   * {@link reposition} can bring it back. Used for sticky floaters whose anchor cell has scrolled
   * out of view. No-op when there is nothing shown.
   */
  private conceal(): void {
    if (this.overlay) this.overlay.style.display = "none";
  }

  /** Move the overlay out of the viewport without touching its visibility (see `kind: "over"`). */
  private park(): void {
    const overlay = this.overlay;
    if (!overlay) return;
    overlay.style.left = PARKED;
    overlay.style.top = PARKED;
    overlay.style.visibility = "inherit";
  }

  /** True while an `"over"` floater is parked because its anchor is out of view. */
  isParked(): boolean {
    return this.overlay?.style.left === PARKED;
  }

  /** Tear down entirely. */
  destroy(): void {
    this.hide();
    this.resizeObserver?.disconnect();
  }

  // ---------------- internals ----------------

  private ensureOverlay(opts: FloatingShowOptions): HTMLDivElement {
    const wantBody = !!opts.escapeRootClip;
    // If the mount target changed between shows, rebuild the overlay under the right parent.
    if (this.overlay && this.mountedInBody !== wantBody) {
      this.hide();
    }
    if (!this.overlay) {
      const overlay = div("pte-floating");
      overlay.style.position = "fixed";
      overlay.style.zIndex = String(this.zIndex);
      overlay.style.visibility = "hidden";
      if (wantBody) this.unlinkPortal = portalOutOfRoot(this.root, overlay);
      else this.root.appendChild(overlay);
      this.overlay = overlay;
      this.mountedInBody = wantBody;
    }
    this.overlay.className = `pte-floating${opts.className ? ` ${opts.className}` : ""}`;
    return this.overlay;
  }

  /** The rectangle the floater is clamped inside: the root bounds (minus a margin) intersected with
   * the viewport, so a floater never escapes the grid on-root but also never leaves the screen when
   * mounted in body. */
  private getBounds() {
    const r = this.root.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (this.mountedInBody) {
      return {
        left: EDGE_MARGIN,
        top: EDGE_MARGIN,
        right: vw - EDGE_MARGIN,
        bottom: vh - EDGE_MARGIN,
      };
    }
    return {
      left: Math.max(EDGE_MARGIN, r.left + EDGE_MARGIN),
      top: Math.max(EDGE_MARGIN, r.top + EDGE_MARGIN),
      right: Math.min(vw - EDGE_MARGIN, r.right - EDGE_MARGIN),
      bottom: Math.min(vh - EDGE_MARGIN, r.bottom - EDGE_MARGIN),
    };
  }

  private position(): void {
    const overlay = this.overlay;
    const opts = this.current;
    if (!overlay || !opts) return;

    const offset = opts.offset ?? 8;
    const over = opts.mode.kind === "over" ? opts.mode.getAnchorRect() : null;
    if (opts.mode.kind === "over") {
      if (!over) {
        this.park();
        return;
      }
      overlay.style.minWidth = `${over.width}px`;
      overlay.style.minHeight = `${over.height}px`;
    }

    // Measure the overlay while hidden (like MenuRenderer does) so width/height are real.
    overlay.style.visibility = "hidden";
    overlay.style.display = "block";
    const size = overlay.getBoundingClientRect();
    const bounds = over
      ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
      : this.getBounds();

    let left: number;
    let top: number;
    // Null in follow mode — placement (and the arrow) only make sense when pinned to an anchor.
    let placedSide: FloatingPlacement | null = null;
    // The grid's direction (the root's resolved `dir`): a follower trails the pointer towards the
    // inline end, and the side fallbacks try the inline end first.
    const rtl = isRtl(this.root);

    if (opts.mode.kind === "follow") {
      left = rtl ? opts.mode.x - offset - size.width : opts.mode.x + offset;
      top = opts.mode.y + offset;
    } else if (opts.mode.kind === "over") {
      left = rtl ? over!.right - size.width : over!.left;
      top = over!.top;
    } else {
      const rect = opts.mode.getAnchorRect();
      if (!rect) {
        // Anchor gone (scrolled out / recycled): a sticky floater is concealed (retained so it can
        // re-appear when the cell scrolls back in); a transient one is torn down.
        if (opts.sticky) this.conceal();
        else this.hide();
        return;
      }
      const placement = opts.mode.placement ?? "auto";
      const resolved = this.resolveAnchored(rect, size, bounds, offset, placement, rtl);
      left = resolved.left;
      top = resolved.top;
      placedSide = resolved.side;
    }

    // Clamp to bounds (same order as MenuRenderer: right/left then bottom/top). The last clamp wins
    // when the floater is wider than the bounds, so it keeps the inline-START edge in view: the left
    // edge in LTR, the right edge in RTL.
    if (rtl) {
      if (left < bounds.left) left = bounds.left;
      if (left + size.width > bounds.right) left = bounds.right - size.width;
    } else {
      if (left + size.width > bounds.right) left = bounds.right - size.width;
      if (left < bounds.left) left = bounds.left;
    }
    if (top + size.height > bounds.bottom) top = bounds.bottom - size.height;
    if (top < bounds.top) top = bounds.top;

    overlay.style.left = `${left}px`;
    overlay.style.top = `${top}px`;
    if (placedSide) overlay.dataset.placement = placedSide;
    else delete overlay.dataset.placement;
    // "inherit", not "visible": a host that hides an ancestor of the grid must hide the overlay
    // with it. Mounted in the grid root this reads the root; portaled (the `escapeRootClip` escape
    // hatch) it reads body — or the shadow host, under a shadow-root mount — which is the normal
    // behaviour of any portaled popup.
    overlay.style.visibility = "inherit";
  }

  /** Compute the top-left for an anchored placement. Preferred placements try their opposite side
   * first, then the perpendicular axis; "auto" tries bottom → top → inline end → inline start.
   * `"left"`/`"right"` are physical sides (they name where the floater sits on screen); only the
   * order of the perpendicular fallbacks follows the direction. */
  private resolveAnchored(
    rect: DOMRect,
    size: DOMRect,
    bounds: { left: number; top: number; right: number; bottom: number },
    offset: number,
    placement: FloatingPlacement,
    rtl = false,
  ): { left: number; top: number; side: FloatingPlacement } {
    const fitsBottom = rect.bottom + offset + size.height <= bounds.bottom;
    const fitsTop = rect.top - offset - size.height >= bounds.top;
    const fitsRight = rect.right + offset + size.width <= bounds.right;
    const fitsLeft = rect.left - offset - size.width >= bounds.left;

    const fits: Record<Exclude<FloatingPlacement, "auto">, boolean> = {
      bottom: fitsBottom,
      top: fitsTop,
      right: fitsRight,
      left: fitsLeft,
    };
    const [end, start] = rtl ? ["left", "right"] as const : ["right", "left"] as const;
    const candidates: Array<Exclude<FloatingPlacement, "auto">> = placement === "auto"
      ? ["bottom", "top", end, start]
      : placement === "bottom"
        ? ["bottom", "top", end, start]
        : placement === "top"
          ? ["top", "bottom", end, start]
          : placement === "right"
            ? ["right", "left", "bottom", "top"]
            : ["left", "right", "bottom", "top"];
    const side = candidates.find(candidate => fits[candidate]) ?? candidates[0];

    // Center along the cross-axis; the outer clamp fixes any overflow.
    switch (side) {
      case "top":
        return { left: rect.left + rect.width / 2 - size.width / 2, top: rect.top - offset - size.height, side };
      case "left":
        return { left: rect.left - offset - size.width, top: rect.top + rect.height / 2 - size.height / 2, side };
      case "right":
        return { left: rect.right + offset, top: rect.top + rect.height / 2 - size.height / 2, side };
      case "bottom":
      default:
        return { left: rect.left + rect.width / 2 - size.width / 2, top: rect.bottom + offset, side };
    }
  }
}
