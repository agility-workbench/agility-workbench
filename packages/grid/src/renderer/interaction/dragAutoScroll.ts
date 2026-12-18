/**
 * Scroll-while-dragging, shared by the drag gestures that need to reach rows out of view (the row
 * drag today; the fill and range drags are meant to adopt it, see docs/fill-handle-TODO.md §1).
 *
 * While the pointer is held inside an edge band of the scroller — or past its edge — a
 * `requestAnimationFrame` loop scrolls towards that edge at a speed that grows with the distance
 * into the band, and after each step calls `onStep` so the gesture re-runs its hit-test with the
 * last pointer position (the rows under a still pointer changed). Vertical only: the body is the
 * one vertical scroller (Route B).
 */

/** Edge band height, capped to a quarter of the scroller so a short body still has a middle. */
export const AUTO_SCROLL_BAND_PX = 48;
/** Fastest step, reached at the edge and beyond it. */
export const AUTO_SCROLL_MAX_STEP_PX = 24;

/**
 * Pixels to scroll this frame for a pointer at `pos` over the span [start, end]: negative towards
 * `start`, positive towards `end`, 0 in the middle. Grows linearly from 1 at the band's inner edge
 * to `maxStep` at the scroller's edge, and stays at `maxStep` past it.
 */
export function autoScrollStep(
  pos: number,
  start: number,
  end: number,
  band = AUTO_SCROLL_BAND_PX,
  maxStep = AUTO_SCROLL_MAX_STEP_PX,
): number {
  const size = end - start;
  if (size <= 0) return 0;
  const effectiveBand = Math.max(1, Math.min(band, size / 4));
  const intoStart = start + effectiveBand - pos;
  if (intoStart > 0) return -Math.ceil(maxStep * Math.min(1, intoStart / effectiveBand));
  const intoEnd = pos - (end - effectiveBand);
  if (intoEnd > 0) return Math.ceil(maxStep * Math.min(1, intoEnd / effectiveBand));
  return 0;
}

export class DragAutoScroller {
  private frame: number | null = null;
  private clientY = 0;

  constructor(
    private readonly scroller: () => HTMLElement,
    private readonly onStep: () => void,
  ) {}

  /** The pointer moved: start, keep or stop the loop for its new position. */
  update(clientY: number): void {
    this.clientY = clientY;
    if (this.frame == null && this.step() !== 0) {
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  stop(): void {
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private step(): number {
    const rect = this.scroller().getBoundingClientRect();
    return autoScrollStep(this.clientY, rect.top, rect.bottom);
  }

  private readonly tick = () => {
    this.frame = null;
    const step = this.step();
    if (step === 0) return;
    const el = this.scroller();
    const before = el.scrollTop;
    el.scrollTop = before + step;
    // At the end of the content the scroll stops moving: stop asking for frames until the pointer
    // moves again.
    if (el.scrollTop === before) return;
    this.onStep();
    this.frame = requestAnimationFrame(this.tick);
  };
}
