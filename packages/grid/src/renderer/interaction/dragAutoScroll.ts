/**
 * Scroll-while-dragging, shared by the drag gestures that need to reach cells out of view: the row
 * drag (vertical), and the range and fill drags (both axes).
 *
 * While the pointer is held inside an edge band of a scroller — or past its edge — a
 * `requestAnimationFrame` loop scrolls towards that edge at a speed that grows with the distance
 * into the band, and after each step calls `onStep` so the gesture re-runs its hit-test with the
 * last pointer position (the cells under a still pointer changed). The body is the one vertical
 * scroller (Route B); the optional horizontal scroller is the centre section, whose band is its own
 * rect (pinned sections never scroll).
 */
import { isRtl, scrollStart, scrollStartBy } from "../layout/direction";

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
  private clientX: number | null = null;

  /**
   * `onStep` runs after every scroll the loop makes; returning `false` ends the loop (the gesture
   * it served is over). `horizontal`, when given, adds the inline axis.
   */
  constructor(
    private readonly scroller: () => HTMLElement,
    private readonly onStep: () => void | false,
    private readonly horizontal?: () => HTMLElement | null,
  ) {}

  /** The pointer moved: start, keep or stop the loop for its new position. */
  update(clientY: number, clientX?: number): void {
    this.clientY = clientY;
    this.clientX = clientX ?? null;
    if (this.frame == null && (this.step() !== 0 || this.stepX() !== 0)) {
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

  /** Physical pixels to move this frame along x: negative = towards the left edge. */
  private stepX(): number {
    const el = this.clientX == null ? null : this.horizontal?.();
    if (!el || el.scrollWidth <= el.clientWidth) return 0;
    const rect = el.getBoundingClientRect();
    return autoScrollStep(this.clientX!, rect.left, rect.right);
  }

  private readonly tick = () => {
    this.frame = null;
    let moved = false;
    const step = this.step();
    if (step !== 0) {
      const el = this.scroller();
      const before = el.scrollTop;
      el.scrollTop = before + step;
      moved = el.scrollTop !== before;
    }
    const stepX = this.stepX();
    if (stepX !== 0) {
      const el = this.horizontal!()!;
      const rtl = isRtl(el);
      const before = scrollStart(el, rtl);
      // A physical step right is towards the inline end in LTR and the inline start in RTL.
      scrollStartBy(el, rtl, rtl ? -stepX : stepX);
      moved = moved || scrollStart(el, rtl) !== before;
    }
    // At the end of the content the scroll stops moving: stop asking for frames until the pointer
    // moves again.
    if (!moved) return;
    if (this.onStep() === false) return;
    this.frame = requestAnimationFrame(this.tick);
  };
}
