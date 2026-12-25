import { describe, expect, it } from "vitest";

import type { Measure } from "~/components/e6/carved-geometry";

import { carveBest, measureFrom, widthsFor } from "./carve";
import { HOME_EXAMPLES } from "./examples";
import { HOME_LAYOUTS } from "./layouts";

const PER_CHARACTER = { title: 7.1, file: 6.3, label: 6.1, group: 6.6 };
const measure: Measure = (text, kind) => text.length * PER_CHARACTER[kind];

describe("carving an example", () => {
  // A desk, a small laptop and a tablet.
  const slabs = [
    { area: { left: 704, right: 1336, top: 46, bottom: 690 }, stacked: false },
    { area: { left: 620, right: 976, top: 28, bottom: 540 }, stacked: false },
    { area: { left: 54, right: 666, top: 14, bottom: 634 }, stacked: true },
  ];

  it.each(HOME_EXAMPLES)(
    "carves $name the same from the widths a worker is sent",
    ({ path, focus }) => {
      const layout = HOME_LAYOUTS[path];
      for (const slab of slabs) {
        const job = { layout, focusGroup: focus, ...slab };
        const sent = structuredClone({
          job,
          widths: widthsFor(layout, measure),
        });
        // A text whose width was not sent would throw here.
        const apart = carveBest(sent.job, measureFrom(sent.widths, undefined));
        expect(structuredClone(apart)).toEqual(carveBest(job, measure));
        expect(apart!.geometry.tiles.length).toBeGreaterThan(0);
      }
    },
  );

  it("refuses a text whose width it was not sent", () => {
    expect(() => measureFrom([], 1)("main.py", "file")).toThrow(/main\.py/);
  });
});
