interface GridScrollSyncRendererParams {
  body: HTMLDivElement;
  leadingSpacer: HTMLDivElement;
  leftSpacer: HTMLDivElement;
  centerSpacer: HTMLDivElement;
  rightSpacer: HTMLDivElement;
  hScrollLeft: HTMLDivElement;
  hScrollCenter: HTMLDivElement;
  hScrollRight: HTMLDivElement;
  leftHeader: HTMLDivElement;
  centerHeader: HTMLDivElement;
  rightHeader: HTMLDivElement;
  aggregateLeft: HTMLDivElement;
  aggregateCenter: HTMLDivElement;
  aggregateRight: HTMLDivElement;
  /** The floating filter row's scrolling sections (`GridOptions.floatingFilter`). Echoed like the
   * header's, and sources too: focusing an input scrolls its section into view. */
  floatingLeft?: HTMLDivElement;
  floatingCenter?: HTMLDivElement;
  floatingRight?: HTMLDivElement;
  onWindowUpdate: (scrollSrc: HTMLDivElement) => void;
  onHorizontalSync?: (left: number, center: number, right: number) => void;
  /** Synchronously on every vertical body scroll and after every horizontal re-sync, ahead of the
   * frame-batched window update. The callee dedupes ticks that moved nothing. */
  onScroll?: () => void;
}

export class GridScrollSyncRenderer {
  private rafPending = false;
  /**
   * The position the last sync left each scroller at. Writing `scrollLeft` fires a scroll event of
   * its own a frame later, and by then the section may have moved on (Tab or a held arrow key across
   * columns): an event that finds its scroller exactly where the sync put it is that echo, not a
   * scroll, and following it would drag the section back to the old position.
   */
  private readonly echoed = new WeakMap<HTMLDivElement, number>();

  constructor(private params: GridScrollSyncRendererParams) { }

  bind() {
    // One vertical scroll container means nothing to synchronise: the browser has already moved
    // every section by the time this fires. All that is left to do is repaint the virtual window.
    this.params.body.addEventListener("scroll", () => {
      this.params.onScroll?.();
      this.scheduleWindowUpdate(this.params.body);
    });

    // Horizontally, each section's scrollers follow whichever of them scrolled.
    const p = this.params;
    this.bindSection([p.leftSpacer, p.leftHeader, p.hScrollLeft, p.aggregateLeft, p.floatingLeft]);
    this.bindSection([p.centerSpacer, p.centerHeader, p.hScrollCenter, p.aggregateCenter, p.floatingCenter]);
    this.bindSection([p.rightSpacer, p.rightHeader, p.hScrollRight, p.aggregateRight, p.floatingRight]);
  }

  scheduleWindowUpdate(scrollSrc: HTMLDivElement) {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.params.onWindowUpdate(scrollSrc);
    });
  }

  private bindSection(members: (HTMLDivElement | undefined)[]) {
    const scrollers = members.filter((el): el is HTMLDivElement => el != null);
    for (const source of scrollers) {
      source.addEventListener("scroll", () => {
        const scrollLeft = source.scrollLeft;
        if (this.echoed.get(source) !== scrollLeft) this.syncSection(scrollers, scrollLeft);
        // Either way: what follows the sections reads their live positions.
        this.notifyHorizontalSync();
      });
    }
  }

  private syncSection(scrollers: HTMLDivElement[], scrollLeft: number) {
    for (const el of scrollers) {
      el.scrollLeft = scrollLeft;
      // Read back, because the browser may round. A scroller that could not reach the position (a
      // shorter range) is not an echo of it: its event still pulls the others into line.
      const applied = el.scrollLeft;
      if (Math.abs(applied - scrollLeft) < 1) this.echoed.set(el, applied);
      else this.echoed.delete(el);
    }
  }

  private notifyHorizontalSync() {
    this.params.onHorizontalSync?.(
      this.params.leftSpacer.scrollLeft,
      this.params.centerSpacer.scrollLeft,
      this.params.rightSpacer.scrollLeft,
    );
    this.params.onScroll?.();
  }
}
