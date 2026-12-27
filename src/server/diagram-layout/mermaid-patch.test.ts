import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";

import { requireMermaidPatch } from "../../../scripts/mermaid-patch.mjs";

/*
 * patches/mermaid@….patch: Mermaid's drawing code (its getConfig2) reads one
 * kept copy of the configuration instead of copying it on every call. That
 * holds only while nothing writes to the copy: here it is frozen, so a
 * writer on the path our flowcharts take throws.
 */

interface Bundle {
  runs: { kept: number; copies: number };
  mermaid: {
    initialize(config: object): void;
    render(id: string, text: string, into: Element): Promise<{ svg: string }>;
  };
  /** What the drawing code reads, and Mermaid's own fresh copy. */
  kept(): object;
  fresh(): object;
  config(mergeEdges: boolean, fontFamily?: string): object;
}

const chart = `flowchart TD

subgraph group_a["A group"]
  node_a["A part with a long name<br/>[a-long-file-name.ts]"]
  node_b["Another"]
end

node_s[("Store")]
node_u(("Visitor"))
node_h{{"Service"}}

node_u -->|"opens"| node_a
node_a -->|"calls"| node_b
node_b -.->|"reads"| node_s
node_b -.-> node_h
node_h -->|"goes back"| node_a

click node_a "https://github.com/a/b/blob/main/a.ts"
classDef toneBlue fill:#dbeafe,stroke:#2563eb,color:#172554
class node_a,node_b toneBlue
`;

let page: JSDOM["window"];
let bundle: Bundle;

beforeAll(async () => {
  const { chunk } = requireMermaidPatch(process.cwd());
  let frozen = false;
  const result = await build({
    absWorkingDir: process.cwd(),
    stdin: {
      contents: `
        import mermaid from "mermaid";
        import { getConfig, getConfig2 } from ${JSON.stringify(chunk)};
        import { buildMermaidConfig } from "./src/features/diagram/mermaid-config.ts";
        window.bundle = {
          mermaid, fresh: getConfig, kept: getConfig2, runs: globalThis.runs,
          config: (mergeEdges, fontFamily) =>
            buildMermaidConfig({ isDark: false, mergeEdges, fontFamily }),
        };`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
    // As modules run: a write to a frozen object throws.
    banner: { js: '"use strict";' },
    platform: "browser",
    logLevel: "error",
    plugins: [
      {
        name: "frozen",
        setup(builder) {
          builder.onLoad(
            { filter: new RegExp(`${chunk.split("/").at(-1)}$`) },
            async ({ path }) => {
              const { readFile } = await import("node:fs/promises");
              const source = await readFile(path, "utf8");
              const contents = source
                .replace(
                  "keptConfig = getConfig();",
                  "keptConfig = freeze(getConfig()); runs.copies += 1;",
                )
                .replace("return keptConfig;", "runs.kept += 1; $&");
              frozen = contents.includes("freeze(getConfig())");
              return {
                contents: `globalThis.runs = { kept: 0, copies: 0 };
                  const freeze = (value) => {
                    if (value && typeof value === "object") {
                      Object.freeze(value);
                      Object.values(value).forEach(freeze);
                    }
                    return value;
                  };
                  ${contents}`,
                loader: "js",
              };
            },
          );
        },
      },
    ],
  });
  expect(frozen).toBe(true);

  page = new JSDOM("<!doctype html><body></body>", {
    url: "https://gitdiagram.local/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  }).window;
  // What jsdom cannot measure or does not have.
  page.eval(`
    window.structuredClone ??= (value) => JSON.parse(JSON.stringify(value));
    window.CSS ??= {};
    CSS.escape ??= (text) => text;
    CSS.supports ??= () => false;
    const box = function () {
      const width = 8 * (this.textContent?.length ?? 0) + 10;
      return { x: 0, y: 0, top: 0, left: 0, width, height: 20 };
    };
    SVGElement.prototype.getBBox = box;
    SVGElement.prototype.getComputedTextLength = function () {
      return box.call(this).width;
    };
    SVGElement.prototype.getTotalLength = () => 100;
    SVGElement.prototype.getPointAtLength = () => ({ x: 0, y: 0 });
  `);
  page.eval(result.outputFiles[0]!.text);
  bundle = (page as unknown as { bundle: Bundle }).bundle;
}, 60_000);

async function draw(id: string, text: string, config = bundle.config(false)) {
  const stage = page.document.createElement("div");
  page.document.body.append(stage);
  bundle.mermaid.initialize(config);
  try {
    return (await bundle.mermaid.render(id, text, stage)).svg;
  } finally {
    stage.remove();
  }
}

describe("Mermaid's kept configuration", () => {
  it("is read, never written to, while a flowchart is laid out and drawn", async () => {
    bundle.runs.kept = 0;
    bundle.runs.copies = 0;
    const svg = await draw("plain", chart);
    expect(svg).toContain("a-long-file-name.ts");
    expect(svg.match(/<g class="node /g)).toHaveLength(5);
    // One copy for each change of the configuration, however many reads.
    expect(bundle.runs.kept).toBeGreaterThan(50);
    expect(bundle.runs.copies).toBeLessThan(10);
  }, 30_000);

  it("follows every change of the configuration", async () => {
    const same = () => expect(bundle.kept()).toEqual(bundle.fresh());
    bundle.mermaid.initialize(bundle.config(false));
    same();
    const before = bundle.kept();
    expect(bundle.kept()).toBe(before);
    bundle.mermaid.initialize(bundle.config(true, "Other"));
    same();
    expect(bundle.kept()).toMatchObject({
      elk: { mergeEdges: true },
      fontFamily: "Other",
    });
    expect(before).toMatchObject({ elk: { mergeEdges: false } });
  });

  it("keeps one diagram's own settings out of the next, one after another or at once", async () => {
    const own = `%%{init: {"flowchart": {"nodeSpacing": 170}, "themeVariables": {"lineColor": "#ff0000"}}}%%\n${chart}`;
    const alone = await draw("a", chart);
    const special = await draw("b", own);
    expect(special).toContain("#ff0000");
    expect(await draw("a", chart)).toBe(alone);
    const [first, second] = await Promise.all([
      draw("b", own),
      draw("a", chart),
    ]);
    expect(first).toBe(special);
    expect(second).toBe(alone);
  }, 30_000);
});
