import { afterEach, expect, it, vi } from "vitest";

import type { TextWidths } from "~/features/diagram/text-widths";

import styles from "./carved-diagram.module.css";
import { measureTogether } from "./measure-together";
import { createTextMeasure } from "./text-measure";

const widths: TextWidths = {
  size: 1.12,
  title: new Map([
    ["Extension host", 90],
    ["Server", 40],
  ]),
  file: new Map([["src/server.ts", 80]]),
  label: new Map([["starts", 30]]),
  group: new Map([["Desktop startup", 100]]),
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** Every element measured while `run` runs, as it stood in the page. */
async function measuredBy(run: () => unknown) {
  const seen: { host: string; probe: string; texts: number }[] = [];
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const wrapper = this.parentElement!;
      const host = wrapper.parentElement!;
      expect(host.isConnected).toBe(true);
      seen.push({
        host: (host.cloneNode(false) as Element).outerHTML,
        probe: wrapper.outerHTML,
        texts: host.childElementCount,
      });
      return new DOMRect(0, 0, this.textContent.length * 7, 10);
    },
  );
  await run();
  return seen;
}

it("measures each text in the element createTextMeasure would", async () => {
  const oneByOne = await measuredBy(async () => {
    const measure = await createTextMeasure(styles, widths.size);
    for (const kind of ["title", "file", "label", "group"] as const)
      for (const text of widths[kind].keys()) measure(text, kind);
  });
  vi.restoreAllMocks();
  const together = await measuredBy(() => measureTogether(widths));
  expect(together.map(({ host, probe }) => [host, probe])).toEqual(
    oneByOne.map(({ host, probe }) => [host, probe]),
  );
});

it("puts every text in the page before it reads one, and cleans up", async () => {
  let measured: TextWidths | undefined;
  const before = document.body.childElementCount;
  const seen = await measuredBy(() => {
    measured = measureTogether(widths);
  });
  expect(seen.map(({ texts }) => texts)).toEqual([5, 5, 5, 5, 5]);
  expect(document.body.childElementCount).toBe(before);
  expect(measured).toEqual({
    size: 1.12,
    title: new Map([
      ["Extension host", 98],
      ["Server", 42],
    ]),
    file: new Map([["src/server.ts", 91]]),
    label: new Map([["starts", 42]]),
    group: new Map([["Desktop startup", 105]]),
  });
});
