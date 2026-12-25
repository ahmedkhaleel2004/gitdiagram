"use client";

import { Component, type RefObject } from "react";

/**
 * Lets the workspace's layout change in one step without anything on screen
 * jumping: what the step moved is drawn where it was and glides to its new
 * place. The glide is a transform, so the page is laid out once, not on every
 * frame. A step that comes during a glide starts from where things are.
 *
 * A class only because React reads the page before a commit (when `step`
 * changes) nowhere else.
 */
export class Glide extends Component<{
  /** What the layout follows: a new value is a new layout. */
  step: string;
  /** Where the `[data-glide]` elements are. */
  within: RefObject<HTMLElement | null>;
}> {
  private readonly gliding = new Map<Element, Animation>();

  /** How far down the window each element is, of those on the page. */
  private places() {
    const places = new Map<Element, number>();
    for (const element of this.props.within.current?.querySelectorAll(
      "[data-glide]",
    ) ?? []) {
      const { top, width } = element.getBoundingClientRect();
      if (width > 0) places.set(element, top);
    }
    return places;
  }

  getSnapshotBeforeUpdate(previous: { step: string }) {
    return previous.step === this.props.step ? null : this.places();
  }

  componentDidUpdate(
    _props: unknown,
    _state: unknown,
    before: Map<Element, number> | null,
  ) {
    if (!before) return;
    for (const glide of this.gliding.values()) glide.cancel();
    this.gliding.clear();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // All read before any is moved: one can be inside another.
    const moved = new Map<Element, number>();
    for (const [element, top] of this.places()) {
      const from = before.get(element);
      if (from !== undefined) moved.set(element, from - top);
    }
    for (const [element, by] of moved) {
      const around = element.parentElement?.closest("[data-glide]");
      const own = by - ((around && moved.get(around)) ?? 0);
      if (Math.abs(own) < 1) continue;
      const glide = element.animate(
        { transform: [`translateY(${own}px)`, "none"] },
        // The page's own --ease-out, as long as its folds take.
        { duration: 320, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
      this.gliding.set(element, glide);
      // Its clock starts with the first frame that shows it. Started here,
      // between two frames, that frame was already part of the way along.
      glide.pause();
      requestAnimationFrame(() => {
        if (this.gliding.get(element) === glide) glide.play();
      });
    }
  }

  render() {
    return null;
  }
}
