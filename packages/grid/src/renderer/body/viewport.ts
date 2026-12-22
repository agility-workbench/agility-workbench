import { GridCore } from "../../core/core";
import { BodyWrapperElements, createBodyWrapper } from "./wrapper";

interface BodyViewportRendererParams {
  core: GridCore;
  root: HTMLElement;
  onVerticalScrollbarVisibilityChanged?: (visible: boolean) => void;
}

export class BodyViewportRenderer {
  private elements: BodyWrapperElements;

  constructor(private params: BodyViewportRendererParams) {
    this.elements = createBodyWrapper();
    this.params.root.appendChild(this.elements.bodyFrame);
  }

  getRefs() {
    return this.elements;
  }

  recomputeView() {
    const verticalSize = this.params.core.rowHeights.totalHeight();
    const height = `${verticalSize}px`;
    // Written only on change: this runs on every root/body resize, and the resize path must write
    // nothing when its inputs are unchanged.
    for (const spacer of [
      this.elements.leadingSpacer,
      this.elements.leftSpacer,
      this.elements.centerSpacer,
      this.elements.rightSpacer,
    ]) {
      if (spacer.style.height !== height) spacer.style.height = height;
    }
    // The body owns the scrollbar now, so its presence follows directly from whether the sections
    // outgrow it. The gutter it consumes is measured rather than assumed — see columnLayout.
    // Under domLayout "autoHeight" the body grows to the sections and never scrolls vertically.
    const hasVerticalScrollbar = this.params.core.options.domLayout !== "autoHeight"
      && verticalSize > this.elements.body.clientHeight;
    this.params.onVerticalScrollbarVisibilityChanged?.(hasVerticalScrollbar);
  }

  resetScrollPosition() {
    this.elements.body.scrollTop = 0;
  }
}
