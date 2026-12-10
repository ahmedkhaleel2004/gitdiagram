/**
 * Where the play key stands on a paused frame: somewhere nothing in the
 * picture is, so it never sits on a card, a line of code or a caption.
 * Places are tried in order (the bottom's middle, its corners, the top
 * right). When none has room for the whole key (a small frame on a phone),
 * the key shrinks to its round play button and tries again; when even that
 * is covered everywhere, the least covered place wins.
 */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The key's top-left corner, as fractions of the frame (they survive a resize). */
export interface KeySpot {
  x: number;
  y: number;
  /** Only the round play button, without its words. */
  compact: boolean;
}

function overlap(a: Box, b: Box): number {
  const w =
    Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h =
    Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

export function pickKeySpot(
  frame: { width: number; height: number },
  key: { width: number; height: number },
  obstacles: Box[],
): KeySpot {
  const { width: W, height: H } = frame;
  // The space kept round the key: off the frame's edge, and off anything.
  const edge = Math.max(4, W * 0.018);
  const pad = Math.max(6, W * 0.012);
  const placesFor = (size: { width: number; height: number }) => {
    const bottom = H - edge - size.height;
    const right = W - edge - size.width;
    return [
      { left: (W - size.width) / 2, top: bottom },
      { left: right, top: bottom },
      { left: edge, top: bottom },
      { left: right, top: edge },
    ].map((place) => ({ ...place, ...size }));
  };
  const covered = (place: Box, room: number) =>
    obstacles.reduce(
      (sum, box) =>
        sum +
        overlap(place, {
          left: box.left - room,
          top: box.top - room,
          width: box.width + 2 * room,
          height: box.height + 2 * room,
        }),
      0,
    );
  const round = { width: key.height, height: key.height };
  for (const [size, compact] of [
    [key, false],
    [round, true],
  ] as const) {
    const free = placesFor(size).find((place) => covered(place, pad) === 0);
    if (free) return { x: free.left / W, y: free.top / H, compact };
  }
  let best = placesFor(round)[0]!;
  let least = Number.POSITIVE_INFINITY;
  for (const place of placesFor(round)) {
    const area = covered(place, 0);
    if (area < least) {
      least = area;
      best = place;
    }
  }
  return { x: best.left / W, y: best.top / H, compact: true };
}

/**
 * What a paused stage shows, as boxes in the frame's pixels: the scene's
 * parts that can be seen, the repository label and a caption that is up.
 * The stage is a same-origin frame, so its page is read directly.
 */
export function stageObstacles(frame: HTMLIFrameElement): Box[] {
  const doc = frame.contentDocument;
  const view = doc?.defaultView;
  if (!doc || !view) return [];
  const seen = (element: Element) => {
    let opacity = 1;
    for (
      let node: Element | null = element;
      node && node !== doc.body;
      node = node.parentElement
    ) {
      const style = view.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden")
        return false;
      opacity *= Number.parseFloat(style.opacity) || 0;
      if (opacity < 0.08) return false;
    }
    return true;
  };
  const boxes: Box[] = [];
  for (const element of doc.querySelectorAll(
    "#scenes .shot, #scenes svg path, #scenes .disp, #scenes .plate, #brand, #captions",
  )) {
    const rect = element.getBoundingClientRect();
    // A straight line has no height (or width): it still counts.
    if ((rect.width < 1 && rect.height < 1) || !seen(element)) continue;
    boxes.push({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    });
  }
  return boxes;
}
