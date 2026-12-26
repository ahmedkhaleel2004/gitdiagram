import type { CarvedGeometry, Rect } from "~/components/e6/carved-geometry";
import { segmentsOf, type Segment } from "~/features/diagram/carved-layout";

/*
 * A group's engraved name, kept off the channels that run into the group
 * through it. Shared by the repository page's viewer
 * (mermaid-diagram-layout.ts) and the home page's showcase, so it stays
 * small: the home page's code imports it.
 */

/** Whether a straight run passes through a box. */
export const crosses = (segment: Segment, box: Rect) => {
  const x0 = Math.min(segment.a[0], segment.b[0]);
  const x1 = Math.max(segment.a[0], segment.b[0]);
  const y0 = Math.min(segment.a[1], segment.b[1]);
  const y1 = Math.max(segment.a[1], segment.b[1]);
  return x1 > box.x && x0 < box.x + box.w && y1 > box.y && y0 < box.y + box.h;
};

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// Room kept between a group's name and a channel beside it.
const NAME_CLEARANCE = 6;
// How far in from its group's edges a name may sit, and how far along.
const NAME_INSET = 10;
const NAME_REACH = 220;

/**
 * Moves a group's engraved name along the group's top edge, off any channel
 * that runs into the group through it (its cut would otherwise stop around
 * the name, leaving the channel broken). The leftmost clear place wins; a
 * name with none stays where it was.
 */
export function clearGroupNames(geometry: CarvedGeometry): CarvedGeometry {
  const runs = geometry.grooves.flatMap((groove) => segmentsOf(groove.d));
  let moved = false;
  const pockets = geometry.pockets.map((pocket) => {
    const { labelBox } = pocket;
    const blocked = (x: number) => {
      const box = {
        x: x - NAME_CLEARANCE,
        y: labelBox.y,
        w: labelBox.w + NAME_CLEARANCE * 2,
        h: labelBox.h,
      };
      return (
        runs.some((run) => crosses(run, box)) ||
        geometry.labels.some((label) => overlaps(label, box)) ||
        geometry.pockets.some(
          (other) => other !== pocket && overlaps(other.labelBox, box),
        )
      );
    };
    if (!blocked(labelBox.x)) return pocket;
    // Near the group's corner, where a name is looked for: past that it
    // reads as a stray label, so it stays put (its channel cut around it).
    const last = Math.min(
      pocket.x + pocket.w - NAME_INSET - labelBox.w,
      pocket.x + NAME_INSET + Math.max(NAME_REACH, labelBox.w),
    );
    for (let x = pocket.x + NAME_INSET; x <= last; x += 2) {
      if (blocked(x)) continue;
      moved = true;
      return { ...pocket, labelBox: { ...labelBox, x } };
    }
    return pocket;
  });
  return moved ? { ...geometry, pockets } : geometry;
}
