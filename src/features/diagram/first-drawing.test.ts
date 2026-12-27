// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  carveCandidate,
  FIRST_DRAWING_ROOMS,
  pickCompactCarving,
  VIEWER_TEXT,
} from "~/components/mermaid-diagram-carving";
import { prepareFirstDrawing } from "./first-drawing";
import { chart, layout, widthsFor } from "./first-drawing.fixture";
import {
  checkTextWidths,
  storedTextWidths,
  textsToMeasure,
  widthsMeasure,
  type StoredTextWidths,
} from "./text-widths";

describe("text widths", () => {
  it("asks for every name, and each file name's halves at each break", () => {
    const texts = textsToMeasure(layout);
    expect(texts.title).toEqual(["Web App", "API Server", "Database"]);
    expect(texts.file).toEqual(
      expect.arrayContaining([
        "src/app/page.tsx",
        "src/",
        "app/page.tsx",
        "src/app/",
        "page.tsx",
        "src/app/page.",
        "tsx",
        "server/",
        "api_main.py",
        "server/api_",
        "main.py",
      ]),
    );
    expect(texts.label).toEqual(["calls"]);
    expect(texts.group).toEqual(["Backend"]);
  });

  it("checks every entry and that none is missing", () => {
    const good = widthsFor(layout);
    expect(checkTextWidths(good, layout, VIEWER_TEXT).widths).toBeTruthy();
    expect(checkTextWidths(good, layout, 1).problem).toBe(
      "text widths at another size",
    );
    const missing = structuredClone(good);
    missing.widths.title.pop();
    expect(checkTextWidths(missing, layout, VIEWER_TEXT).problem).toBe(
      "no width for a title",
    );
    for (const width of [-1, Number.NaN, 1e9, "12"]) {
      const bad = structuredClone(good) as unknown as {
        widths: { file: unknown[][] };
      };
      bad.widths.file[0]![1] = width;
      expect(checkTextWidths(bad, layout, VIEWER_TEXT).problem).toBe(
        "bad file width",
      );
    }
    expect(checkTextWidths("nope", layout, VIEWER_TEXT).problem).toBe(
      "no text widths",
    );
  });

  it("never guesses a width it was not given", () => {
    const { widths } = checkTextWidths(widthsFor(layout), layout, VIEWER_TEXT);
    const measure = widthsMeasure(widths!);
    expect(measure("Web App", "title")).toBeCloseTo(7 * 7 * VIEWER_TEXT);
    expect(measure.size).toBe(VIEWER_TEXT);
    expect(() => measure("Elsewhere", "title")).toThrow(/No stored width/);
  });
});

describe("prepareFirstDrawing", () => {
  it("weighs every carving and picks the one the viewer would", () => {
    const { drawing, problem } = prepareFirstDrawing(
      { layout, text: widthsFor(layout) },
      chart,
    );
    expect(problem).toBeUndefined();
    expect(drawing!.candidates).toHaveLength(35);
    const measure = widthsMeasure(
      checkTextWidths(drawing!.text, layout, VIEWER_TEXT).widths!,
    );
    for (const [room, index] of [
      [FIRST_DRAWING_ROOMS.phone, drawing!.phone],
      [FIRST_DRAWING_ROOMS.desk, drawing!.desk],
    ] as const) {
      const picked = pickCompactCarving(
        layout,
        measure,
        room.width,
        room.height,
      );
      const candidate = drawing!.candidates[index]!;
      expect([candidate.scale, candidate.stretch]).toEqual([
        picked.scale,
        picked.stretch,
      ]);
      expect(carveCandidate(layout, candidate, measure)).toEqual(
        picked.geometry,
      );
    }
  });

  describe("with carvings stored", () => {
    const text = widthsFor(layout);
    const fresh = prepareFirstDrawing({ layout, text }, chart).drawing!;
    const stored = () =>
      JSON.parse(
        JSON.stringify({ version: "cv1", candidates: fresh.candidates }),
      ) as { version: string; candidates: Record<string, unknown>[] };
    const read = (carvings: unknown, version = "cv1") => {
      const { drawing, carved } = prepareFirstDrawing(
        { layout, text, carvings },
        chart,
        version,
      ) as Extract<
        ReturnType<typeof prepareFirstDrawing>,
        { problem?: undefined }
      >;
      // The same drawing to the byte, however it came about.
      expect(JSON.stringify(drawing)).toBe(JSON.stringify(fresh));
      return carved;
    };

    it("draws the same from them, without carving", () => {
      expect(read(stored())).toBeNull();
      // Fields nobody asked for stay out, and their order is not the store's.
      const odd = stored();
      odd.candidates = odd.candidates.map((each) => ({
        extra: "x",
        ...Object.fromEntries(Object.entries(each).reverse()),
      }));
      expect(read(odd)).toBeNull();
    });

    it("carves afresh when they are missing, or of another version", () => {
      expect(read(undefined)).toBe("none stored");
      expect(read(null)).toBe("not an object");
      expect(read(stored(), "cv2")).toBe("another version");
      // A build without a version trusts nothing, not even an empty one.
      expect(read({ ...stored(), version: "" }, "")).toBe("another version");
    });

    it("carves afresh when any field is not what a carving can be", () => {
      const short = stored();
      short.candidates.pop();
      expect(read(short)).toBe("bad list");
      expect(read({ version: "cv1" })).toBe("bad list");
      const swapped = stored();
      swapped.candidates.reverse();
      expect(read(swapped)).toBe("bad carving");
      const holed = stored() as { candidates: unknown[] };
      holed.candidates[7] = null;
      expect(read(holed)).toBe("bad carving");
      for (const field of Object.keys(fresh.candidates[0]!))
        for (const value of [undefined, null, "1", -1, 0.5, 1e9]) {
          const bad = stored();
          bad.candidates[34]![field] = value;
          expect(read(bad)).toBe("bad carving");
        }
    });
  });

  it("keeps only the checked entries", () => {
    const text = widthsFor(layout) as StoredTextWidths & { extra?: string };
    text.extra = "x";
    text.widths.title.push(["Not in the diagram", 10]);
    const { drawing } = prepareFirstDrawing({ layout, text }, chart);
    const { widths } = checkTextWidths(text, layout, VIEWER_TEXT);
    expect(drawing!.text).toEqual(storedTextWidths(widths!, layout));
    expect(drawing!.text).not.toHaveProperty("extra");
  });

  it("says why there is none", () => {
    expect(prepareFirstDrawing({ layout }, chart).problem).toBe(
      "no text widths",
    );
    expect(
      prepareFirstDrawing(
        { layout, text: widthsFor(layout) },
        'flowchart TD\n  other["Other"]',
      ).problem,
    ).toBe("layout: other parts");
    expect(
      prepareFirstDrawing({ layout: { nodes: [] }, text: {} }, chart).problem,
    ).toMatch(/^layout: /);
  });
});
