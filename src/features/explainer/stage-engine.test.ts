import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  MARK_FACES,
  MARK_OUTLINE,
  MARK_RIM,
  MARK_SHINE,
} from "~/components/e6/brand-mark-drawing";
import fixture from "./__fixtures__/gitdiagram-video.json";
import { ENGINE_VERSION } from "./engine";
import {
  SHOT_ACTIONS,
  SHOT_KINDS,
  type ShotBeat,
  type ShotPlan,
  type ShotElement,
  type VideoTiming,
} from "./types";

// Smoke tests for the scene engine (public/video-engine): the real stage.js,
// shots.js and GSAP run in a JSDOM window and build a timeline that is then
// seeked like the player and the renderer do. JSDOM has no layout, canvas or
// fonts, so text is measured by length and sizes are not checked; what is
// checked is that plans build and elements appear, act and leave on time.

const ENGINE = "public/video-engine/";
const read = (name: string) => readFileSync(`${ENGINE}${name}`, "utf8");
const SOURCES = {
  html: read("stage.html"),
  css: read("engine.css"),
};
const STAGE_SCRIPTS = [
  ...SOURCES.html.matchAll(/<script src="([^"]+)"><\/script>/g),
].map((match) => match[1]!);
const scripts = new Map<string, string>();
/** An engine script by its URL in the stage (the version query dropped). */
function script(src: string): string {
  const name = src.replace(/\?.*$/, "");
  if (!scripts.has(name)) scripts.set(name, read(name));
  return scripts.get(name)!;
}

interface Gsap {
  getProperty(target: Element, property: string): number | string;
}
type StageWindow = JSDOM["window"] & {
  __renderSeek: (time: number) => void;
  gsap: Gsap;
};
interface Stage {
  window: StageWindow;
  duration: number;
  seek: (time: number) => void;
  node: (id: string) => HTMLElement;
  opacity: (node: Element) => number;
  captions: () => string;
}

const META = {
  owner: "acme",
  repo: "demo",
  url: "https://github.com/acme/demo",
  description: "",
  stars: 1,
  language: "TypeScript",
};

interface StageOptions {
  /** Runs in the stage window before any engine code (stubs, spies). */
  setup?: (window: StageWindow) => void;
  /** Called with each message the stage posts, before it resolves. */
  onMessage?: (data: { type?: string }) => void;
  /** Runs once the stage listens, before the player's own "load". */
  beforeLoad?: (window: StageWindow) => void;
  /** More fields for the "load" message (a reel's layout and insets). */
  load?: Record<string, unknown>;
}

async function openStage(
  spec: ShotPlan,
  timing: VideoTiming,
  options: StageOptions = {},
): Promise<Stage> {
  const dom = new JSDOM(SOURCES.html, {
    url: `https://gitdiagram.test/video-engine/stage.html?v=${ENGINE_VERSION}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const window = dom.window as StageWindow;
  const { document } = window;
  window.HTMLCanvasElement.prototype.getContext = (() => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 12 }),
  })) as never;
  Object.defineProperty(document, "fonts", {
    value: { load: () => Promise.resolve([]) },
  });
  // stage.js loads shots.js with a script tag; run it in place.
  const append = document.body.appendChild.bind(document.body);
  document.body.appendChild = (<T extends Node>(node: T): T => {
    if (node instanceof window.HTMLScriptElement) {
      window.eval(script(node.getAttribute("src") ?? ""));
      return node;
    }
    return append(node);
  }) as typeof document.body.appendChild;
  options.setup?.(window);
  // stage.html's own scripts, in its order (gsap, the kit, then stage.js).
  for (const src of STAGE_SCRIPTS) window.eval(script(src));

  const ready = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("The stage did not build.")),
      5_000,
    );
    window.addEventListener("message", (event: MessageEvent) => {
      const data = event.data as { type?: string; duration?: number };
      options.onMessage?.(data);
      if (data?.type === "ready") {
        clearTimeout(timer);
        resolve(Number(data.duration));
      } else if (data?.type === "error") {
        clearTimeout(timer);
        reject(new Error(JSON.stringify(data)));
      }
    });
  });
  const send = (data: unknown) =>
    window.dispatchEvent(
      new window.MessageEvent("message", {
        data,
        origin: window.location.origin,
        source: window as never,
      }),
    );
  options.beforeLoad?.(window);
  send({
    type: "load",
    spec,
    meta: META,
    timing,
    captions: true,
    ...options.load,
  });
  const duration = await ready;
  const stage: Stage = {
    window,
    duration,
    seek: (time) => window.__renderSeek(time),
    node: (id) => {
      const found = document.querySelector<HTMLElement>(`[data-id="${id}"]`);
      if (!found) throw new Error(`No element ${id}`);
      return found;
    },
    opacity: (node) => {
      const value = window.gsap.getProperty(node, "opacity");
      return Number(value);
    },
    captions: () => document.getElementById("captions")?.textContent ?? "",
  };
  return stage;
}

/** A timing where each beat's words are spoken one per `step` seconds. */
function timingFor(narrations: string[], step = 0.5): VideoTiming {
  let clock = 0.4;
  const beats = narrations.map((narration) => {
    const start = clock;
    const words = narration.split(/\s+/).map((word) => {
      const s = clock;
      clock += step;
      return {
        w: word.toLowerCase().replace(/[^a-z0-9.#/]/g, ""),
        s,
        e: s + step * 0.8,
      };
    });
    const end = clock - step * 0.2;
    clock += 0.1;
    return { start, end, words };
  });
  const end = beats.at(-1)!.end;
  return { DURATION: end + 3.5, SPEECH_END: end, beats };
}

const box = (
  id: string,
  x: number,
  y: number,
  extra: Partial<ShotElement> = {},
): ShotElement => ({
  id,
  kind: "box",
  x,
  y,
  w: 3,
  h: 1,
  at: "",
  label: id,
  sub: "",
  icon: "none",
  tone: "plain",
  ...extra,
});

const arrow = (
  id: string,
  from: string,
  to: string,
  extra: Partial<ShotElement> = {},
): ShotElement => ({
  id,
  kind: "arrow",
  x: 0,
  y: 0,
  w: 0,
  h: 0,
  at: "",
  from,
  to,
  label: "",
  dashed: false,
  flow: false,
  ...extra,
});

function plan(beats: Array<Partial<ShotBeat> & { narration: string }>) {
  return {
    title: "Demo",
    outro: "Done",
    beats: beats.map((beat) => ({
      scene: "one",
      transition: "",
      elements: [],
      actions: [],
      ...beat,
    })),
  };
}

describe("video engine", () => {
  it("draws the site's own mark", () => {
    // The film's mark must be the one the site and favicon draw.
    const kit = read("kit.js");
    expect(kit).toContain(`"${MARK_OUTLINE}"`);
    for (const [points, fill] of MARK_FACES)
      expect(kit).toContain(`["${points}", "${fill}"]`);
    for (const [d, width, opacity] of MARK_SHINE)
      expect(kit).toContain(`["${d}", ${width}, ${opacity}]`);
    expect(kit).toContain(
      `{ width: ${MARK_RIM.width}, color: "${MARK_RIM.light}" }`,
    );
  });

  it("versions every file the stage and its styles load", () => {
    // Assets are cached for a day: a new engine must not meet an old font,
    // texture or GSAP build.
    const references = [
      ...[...SOURCES.html.matchAll(/(?:src|href)="([^"]+)"/g)].map(
        (match) => match[1]!,
      ),
      ...[...SOURCES.css.matchAll(/url\("?([^")]+)"?\)/g)].map(
        (match) => match[1]!,
      ),
    ];
    expect(references.length).toBeGreaterThan(5);
    for (const reference of references)
      expect(reference).toMatch(new RegExp(`\\?v=${ENGINE_VERSION}$`));
  });

  it("builds and plays a real production plan", async () => {
    const artifact = fixture as unknown as {
      plan: { title: string; outro: string; beats: ShotBeat[] };
      timing: VideoTiming;
    };
    const stage = await openStage(artifact.plan, artifact.timing);
    expect(stage.duration).toBeCloseTo(artifact.timing.DURATION, 1);
    for (let t = 0; t <= stage.duration; t += 0.25) stage.seek(t);
    // "Generate API" pops in on "architecture" in the third beat.
    const cue = artifact.timing.beats[2]!.words.find(
      (word) => word.w === "architecture",
    )!;
    stage.seek(cue.s - 0.3);
    expect(stage.opacity(stage.node("b_api"))).toBe(0);
    stage.seek(cue.s + 0.6);
    expect(stage.opacity(stage.node("b_api"))).toBe(1);
    expect(stage.captions()).toBe(artifact.plan.beats[2]!.narration);
  });

  it("gives the camera, packet and trail the same position after a seek", async () => {
    const { plan: spec, timing } = fixture as unknown as {
      plan: ShotPlan;
      timing: VideoTiming;
    };
    const stage = await openStage(spec, timing, {
      load: {
        layout: "reel",
        feed: true,
        height: 1920,
        insets: { top: 140, bottom: 320, right: 150 },
      },
    });
    const cam = stage.node("server").parentElement!;
    const read = () =>
      ["x", "y", "scale"].map((prop) =>
        Number(stage.window.gsap.getProperty(cam, prop)),
      );
    stage.seek(17.6);
    const forward = read();
    stage.seek(20);
    stage.seek(17.6);
    expect(read()).toEqual(forward);
    const wire = stage.node("a4");
    const trail = wire.querySelector("path.trail")!;
    const packet =
      wire.parentElement!.querySelector<HTMLElement>('[data-packet="a4"]')!;
    const replay = () => {
      stage.seek(13.4);
      stage.seek(13.8);
      expect(stage.opacity(trail)).toBe(1);
      expect(stage.opacity(packet)).toBe(1);
      return [
        stage.window.gsap.getProperty(packet, "x"),
        stage.window.gsap.getProperty(packet, "y"),
        stage.window.gsap.getProperty(trail, "strokeDashoffset"),
      ];
    };
    const first = replay();
    stage.seek(14.23);
    expect(replay()).toEqual(first);
  });

  it("keeps a visible subject through each scene transition, even if a stored opening shot is missing", async () => {
    for (const transition of ["slide", "push", "zoom", "cut"]) {
      const lines = [
        "Here is the request.",
        "It enters the server.",
        "Then the reply arrives.",
      ];
      const timing = timingFor(lines);
      const stage = await openStage(
        plan([
          { narration: lines[0]!, elements: [box("from", 1, 3)] },
          { narration: lines[1]!, scene: "two", transition },
          { narration: lines[2]!, scene: "two", elements: [box("to", 5, 2)] },
        ]),
        timing,
      );
      const visible = (node: HTMLElement) => {
        const scene = node.closest("section")!;
        if (scene.style.visibility === "hidden") return 0;
        return (
          stage.opacity(node) * stage.opacity(scene.querySelector(".inner")!)
        );
      };
      const start = timing.beats[1]!.start;
      for (let frame = -12; frame <= 12; frame++) {
        stage.seek(start + frame / 30);
        expect(
          Math.max(visible(stage.node("from")), visible(stage.node("to"))),
        ).toBeGreaterThan(0.1);
      }
    }
  });

  it("splits a long wide caption into readable phrases and restores each phrase on rewind", async () => {
    const narration =
      "The scheduler reads every job from the queue and sorts them by deadline, then hands each one to a worker that can run it right away.";
    const timing = timingFor([narration]);
    const stage = await openStage(plan([{ narration }]), timing);
    const parts = new Set<string>();
    for (const word of timing.beats[0]!.words) {
      stage.seek(word.s + 0.01);
      parts.add(stage.captions());
      expect(
        stage.window.document.querySelectorAll("#captions .now"),
      ).toHaveLength(1);
    }
    expect(parts.size).toBeGreaterThan(1);
    expect([...parts].join(" ")).toBe(narration);
    stage.seek(timing.beats[0]!.start);
    expect(stage.captions()).toBe([...parts][0]);
  });

  it("draws every element kind and runs every action", async () => {
    const narration = "every kind appears and then every action runs here";
    const elements: ShotElement[] = [
      { ...box("h", 1, 1), kind: "heading", text: "A *real* title" },
      { ...box("t", 5, 1), kind: "text", text: "Some text", size: "m" },
      {
        ...box("c", 1, 2),
        kind: "code",
        w: 6,
        h: 3,
        title: "src/a.ts",
        lines: ["const constructor = 1;", "return constructor;"],
        focus: [1],
      },
      {
        ...box("term", 8, 2),
        kind: "terminal",
        w: 5,
        h: 2,
        title: "sh",
        lines: ["$ npm test", "ok"],
      },
      box("b", 1, 6),
      { ...box("chip", 5, 6), kind: "chip", text: "chip", h: 0.6 },
      { ...box("f", 9, 6), kind: "file", path: "src/app/page.tsx" },
      {
        ...box("tree", 13, 1),
        kind: "tree",
        w: 2,
        h: 2,
        paths: ["src/a.ts", "src/b.ts"],
        focus: [1],
      },
      {
        ...box("tab", 1, 7),
        kind: "table",
        columns: ["a", "b"],
        rows: [["1", "2"]],
      },
      {
        ...box("bars", 5, 7),
        kind: "bars",
        items: [{ label: "x", value: 3 }],
        unit: "ms",
      },
      { ...box("n", 9, 7), kind: "number", value: 12, label: "files" },
      { ...box("stamp", 13, 7), kind: "stamp", text: "OK", tone: "ok" },
      { ...box("br", 13, 4), kind: "browser", url: "example.test" },
      {
        ...box("req", 13, 5),
        kind: "request",
        method: "GET",
        url: "/x",
        status: 200,
        lines: ["{}"],
      },
      { ...box("l", 9, 4), kind: "list", items: ["one", "two"] },
      {
        ...box("svg", 9, 5),
        kind: "svg",
        viewBox: "0 0 10 10",
        shapes: [{ shape: "circle", cx: 5, cy: 5, r: 4, fill: "none" }],
      },
      { ...box("pic", 1, 7), kind: "image", src: "img1", fit: "contain" },
      arrow("wire", "b", "chip", { label: "calls" }),
    ];
    const act = (name: string, target: string[], extra = {}) => ({
      do: name,
      at: "",
      target,
      ...extra,
    });
    const actions = [
      act("highlight", ["c"], { lines: [2] }),
      act("dim", ["t"]),
      act("restore", ["t"]),
      act("strike", ["b"]),
      act("pulse", ["wire"]),
      act("shake", ["chip"]),
      act("check", ["wire"]),
      act("cross", ["f"]),
      act("replace", ["chip"], { text: "new chip" }),
      act("count", ["n"], { value: 40 }),
      act("move", ["stamp"], { x: 12, y: 7 }),
      act("type", ["term"], { line: "$ npm run build" }),
      act("flow", ["wire"]),
      act("scan", ["tree"]),
      act("focus", ["wire"]),
      act("reset", []),
      act("exit", ["h"]),
    ] as ShotBeat["actions"];
    expect(actions.map((action) => action.do).sort()).toEqual(
      [...SHOT_ACTIONS].sort(),
    );
    const stage = await openStage(
      {
        ...plan([
          { narration, elements },
          { narration: "and it all holds together", actions },
        ]),
        images: { img1: "/api/video/file?format=picture&id=img1" },
      },
      timingFor([narration, "and it all holds together"]),
    );
    for (const kind of SHOT_KINDS)
      expect(
        stage.window.document.querySelector(`[data-kind="${kind}"]`),
      ).not.toBeNull();
    for (let t = 0; t <= stage.duration; t += 0.1) stage.seek(t);
  });

  it("shows only the cued figures, even after repeated counts and seeking back", async () => {
    const narration = "start here then grow hold steady then shrink again";
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            {
              ...box("n", 2, 2),
              kind: "number",
              value: 0,
              suffix: "ms",
              label: "latency",
            },
          ],
          actions: [
            { do: "count", target: ["n"], at: "grow", value: 1234.5 },
            { do: "count", target: ["n"], at: "steady", value: 1234.5 },
            { do: "count", target: ["n"], at: "shrink", value: 3 },
          ],
        },
      ]),
      timingFor([narration]),
    );
    const number = stage.node("n");
    const visibleText = (time: number) => {
      stage.seek(time);
      const read = (node: Element): string =>
        stage.opacity(node) === 0
          ? ""
          : node.children.length
            ? Array.from(node.children, read).join("")
            : (node.textContent ?? "");
      return read(number);
    };
    expect(visibleText(0.6)).toBe("0mslatency");
    expect(visibleText(2.3)).toBe("1,234.5mslatency");
    expect(visibleText(2.97)).toBe("1,234.5mslatency");
    expect(visibleText(4.3)).toBe("3mslatency");
    expect(visibleText(1)).toBe("0mslatency");
    expect(visibleText(2.5)).toBe("1,234.5mslatency");
  });

  it.each(["pulse", "highlight"] as const)(
    "keeps a card's size stable on replay when it enters on its %s",
    async (action) => {
      const narration = "a request reaches the router and returns a response";
      const timing = timingFor([narration]);
      const stage = await openStage(
        plan([
          {
            narration,
            elements: [box("api", 1, 2), box("router", 8, 2, { at: "router" })],
            actions: [{ do: action, target: ["router"], at: "router" }],
          },
        ]),
        timing,
      );
      const width = () =>
        Number(stage.window.gsap.getProperty(stage.node("router"), "scale"));
      const cue = timing.beats[0]!.words[4]!.s;
      for (let i = -4; i <= 0; i++) stage.seek(cue + i / 60);
      const entering = width();
      stage.seek(cue + 1);
      expect(width()).toBeCloseTo(1, 4);
      stage.seek(cue);
      expect(width()).toBeCloseTo(entering, 4);
    },
  );

  it("opens on the content of a browser even after an empty title", async () => {
    const narration = "a request reaches the router";
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            { ...box("title", 1, 1), kind: "heading", text: "" },
            {
              ...box("window", 2, 2),
              kind: "browser",
              url: "/demo",
              w: 10,
              h: 5,
            },
            box("router", 4, 4, { at: "router" }),
          ],
        },
      ]),
      timingFor([narration]),
    );
    stage.seek(0.5);
    for (const id of ["window", "router"])
      expect(stage.opacity(stage.node(id))).toBeGreaterThan(0.8);
  });

  it("accepts ids that name object prototype members", async () => {
    const narration = "the constructor builds it";
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [box("constructor", 1, 2), box("__proto__", 6, 2)],
          actions: [
            {
              do: "pulse",
              at: "builds",
              target: ["constructor", "__proto__"],
            },
          ],
        },
      ]),
      timingFor([narration]),
    );
    stage.seek(2);
    expect(stage.opacity(stage.node("constructor"))).toBe(1);
  });

  it("draws arrows listed before the elements they join, once both are up", async () => {
    const narration = "a client calls the server";
    const timing = timingFor([narration]);
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            arrow("link", "client", "server", { at: "a" }),
            box("client", 1, 3, { at: "client" }),
            box("server", 9, 3, { at: "server" }),
          ],
        },
      ]),
      timing,
    );
    const link = stage.node("link");
    expect(link.querySelector("path.cut")?.getAttribute("d")).toMatch(/^M/);
    // The channel's lit lip runs the same route under it.
    expect(link.querySelector("path.lip")?.getAttribute("d")).toBe(
      link.querySelector("path.cut")?.getAttribute("d"),
    );
    const head = link.querySelector("path.head")!;
    const server = timing.beats[0]!.words.at(-1)!.s;
    stage.seek(server - 0.2);
    expect(stage.opacity(head)).toBe(0);
    stage.seek(server + 1);
    expect(stage.opacity(head)).toBe(1);
  });

  it("hides every part of an arrow, and an element's badges, on exit", async () => {
    const first = "the api calls the database";
    const second = "then both of them leave";
    const stage = await openStage(
      plan([
        {
          narration: first,
          elements: [
            box("api", 1, 3),
            box("db", 9, 3),
            arrow("wire", "api", "db", { label: "query", flow: true }),
          ],
          actions: [{ do: "check", at: "database", target: ["db"] }],
        },
        {
          narration: second,
          actions: [{ do: "exit", at: "leave", target: ["wire", "db"] }],
        },
      ]),
      timingFor([first, second]),
    );
    const document = stage.window.document;
    const label = [...document.querySelectorAll("div")].find(
      (node) => node.textContent === "query",
    )!;
    const badge = document.querySelector(".badge")!;
    // "flow": packets run along the arrow without a flow action.
    let ran = false;
    for (let t = 0; t < 5 && !ran; t += 0.05) {
      stage.seek(t);
      const packet = stage
        .node("wire")
        .parentElement!.querySelector("div > div[style*='border-radius: 50%']");
      ran = packet !== null && stage.opacity(packet) === 1;
    }
    expect(ran).toBe(true);
    stage.seek(4.6);
    expect(stage.opacity(label)).toBe(1);
    expect(stage.opacity(badge)).toBe(1);
    stage.seek(stage.duration - 3);
    expect(stage.opacity(stage.node("wire"))).toBe(0);
    expect(stage.opacity(label)).toBe(0);
    expect(stage.opacity(badge)).toBe(0);
  });

  it("cues the exact spoken word before a longer one that starts with it", async () => {
    const narration = "the database keeps rows and the data flows";
    const timing = timingFor([narration]);
    // The scene's first element opens it; the one under test comes later.
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            box("first", 8, 3, { at: "the" }),
            box("data", 1, 3, { at: "data" }),
          ],
        },
      ]),
      timing,
    );
    const words = timing.beats[0]!.words;
    const database = words.find((word) => word.w === "database")!.s;
    const data = words.find((word) => word.w === "data")!.s;
    stage.seek((database + data) / 2);
    expect(stage.opacity(stage.node("data"))).toBe(0);
    stage.seek(data + 0.6);
    expect(stage.opacity(stage.node("data"))).toBe(1);
  });

  it("opens a scene on its first element even when that is cued late", async () => {
    const narrations = [
      "one two three four five six seven database",
      "and the next scene starts with a late cache",
    ];
    const timing = timingFor(narrations);
    const stage = await openStage(
      plan([
        {
          narration: narrations[0]!,
          elements: [box("db", 1, 3, { at: "database" })],
        },
        {
          narration: narrations[1]!,
          scene: "two",
          elements: [
            box("cache", 1, 3, { at: "cache" }),
            box("later", 6, 3, { at: "cache" }),
          ],
        },
      ]),
      timing,
    );
    stage.seek(1.2);
    expect(stage.opacity(stage.node("db"))).toBe(1);
    const second = timing.beats[1]!;
    stage.seek(second.start + 0.9);
    expect(stage.opacity(stage.node("cache"))).toBe(1);
    // Only the opening element is brought forward; the rest keep their word.
    expect(stage.opacity(stage.node("later"))).toBe(0);
  });

  it("draws a browser window that holds nothing as its address bar", async () => {
    const narration = "open the page and change the address";
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            {
              ...box("win", 1, 2, { at: "page" }),
              kind: "browser",
              w: 7,
              h: 4,
              url: "github.com/acme/demo",
            },
            {
              ...box("chip", 9, 3, { at: "address" }),
              kind: "chip",
              text: "hub → diagram",
              h: 0.7,
            },
          ],
        },
      ]),
      timingFor([narration]),
    );
    const win = stage.node("win");
    expect(win.style.height).toBe("84px");
    expect(win.textContent).toContain("github.com/acme/demo");
  });

  it("numbers a code line only once it is typed", async () => {
    const narration = "the first line and then another one types";
    const timing = timingFor([narration]);
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            {
              ...box("c", 1, 2, { at: "first" }),
              kind: "code",
              w: 6,
              h: 3,
              title: "src/a.ts",
              lines: ["const a = 1;"],
              focus: [],
            },
          ],
          actions: [
            { do: "type", at: "types", target: ["c"], line: "const b = 2;" },
          ],
        },
      ]),
      timing,
    );
    const second = Array.from(
      stage.node("c").querySelectorAll<HTMLElement>(".mono"),
    ).find((node) => node.textContent === "2")!;
    const types = timing.beats[0]!.words.find((word) => word.w === "types")!.s;
    stage.seek(types - 0.3);
    expect(stage.opacity(second)).toBe(0);
    stage.seek(types + 0.3);
    expect(stage.opacity(second)).toBe(1);
  });

  it("sends a part out when another lands in its place", async () => {
    const narrations = [
      "the stored value sits here",
      "then a broken value takes its place",
    ];
    const timing = timingFor(narrations);
    const chip = (id: string, x: number, w: number, at: string) => ({
      ...box(id, x, 3, { at }),
      kind: "chip" as const,
      text: id,
      w,
      h: 0.6,
    });
    const stage = await openStage(
      plan([
        {
          narration: narrations[0]!,
          elements: [chip("stored", 2, 3.7, "stored"), box("aside", 8, 3)],
        },
        {
          narration: narrations[1]!,
          elements: [chip("broken", 2.6, 2.4, "broken")],
        },
      ]),
      timing,
    );
    const broken = timing.beats[1]!.words.find((w) => w.w === "broken")!.s;
    stage.seek(broken - 0.2);
    expect(stage.opacity(stage.node("stored"))).toBe(1);
    stage.seek(broken + 0.5);
    expect(stage.opacity(stage.node("stored"))).toBe(0);
    expect(stage.opacity(stage.node("broken"))).toBe(1);
    // A part beside it stays.
    expect(stage.opacity(stage.node("aside"))).toBe(1);
  });

  it("rests the poster where nothing stands dimmed", async () => {
    const narrations = [
      "the api and the worker both appear here",
      "then the worker dims away and later it comes back",
      "a second scene follows",
    ];
    const timing = timingFor(narrations);
    let rest = -1;
    const stage = await openStage(
      plan([
        {
          narration: narrations[0]!,
          elements: [
            box("api", 1, 3, { at: "api" }),
            box("worker", 6, 3, { at: "worker" }),
          ],
        },
        {
          narration: narrations[1]!,
          actions: [
            { do: "dim", at: "dims", target: ["worker"] },
            { do: "restore", at: "back", target: ["worker"] },
          ],
        },
        { narration: narrations[2]!, scene: "two" },
      ]),
      timing,
      {
        onMessage: (data) => {
          if (data.type === "ready")
            rest = Number((data as { rest?: number }).rest);
        },
      },
    );
    stage.seek(rest);
    expect(stage.opacity(stage.node("worker"))).toBe(1);
    expect(stage.opacity(stage.node("api"))).toBe(1);
  });

  it("frames an arrow's route when the camera focuses on it", async () => {
    const first = "the queue feeds the worker";
    const second = "look closely at that handoff";
    const stage = await openStage(
      plan([
        {
          narration: first,
          elements: [
            box("queue", 4, 4),
            box("worker", 9, 4),
            arrow("feed", "queue", "worker"),
          ],
        },
        {
          narration: second,
          actions: [{ do: "focus", at: "closely", target: ["feed"] }],
        },
      ]),
      timingFor([first, second]),
    );
    stage.seek(stage.duration - 3.2);
    const cam = stage.node("feed").parentElement!;
    const get = (property: string) =>
      Number(stage.window.gsap.getProperty(cam, property));
    const scale = get("scale");
    expect(scale).toBeGreaterThan(1);
    // The route runs from x 7 to 9 units at y 4.5: the view centres near it,
    // not on the canvas's top-left corner.
    expect((960 - get("x")) / scale).toBeGreaterThan(700);
    expect((540 - get("y")) / scale).toBeGreaterThan(400);
  });

  it("shakes a moved element where it stands", async () => {
    const narration = "the box moves over and then it shakes";
    const timing = timingFor([narration]);
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [box("b", 1, 3)],
          actions: [
            { do: "move", at: "moves", target: ["b"], x: 5, y: 3 },
            { do: "shake", at: "shakes", target: ["b"] },
          ],
        },
      ]),
      timing,
    );
    const x = () => Number(stage.window.gsap.getProperty(stage.node("b"), "x"));
    // Mid-shake it swings about its new place, then settles there.
    stage.seek(timing.beats[0]!.words.at(-1)!.s + 0.02);
    expect(x()).toBeGreaterThan(480);
    expect(x()).toBeLessThanOrEqual(490);
    stage.seek(stage.duration - 3.2);
    expect(x()).toBe(480);
  });

  it("switches captions to the next beat as soon as it starts", async () => {
    const lines = ["first line here", "second line now"];
    const timing = timingFor(lines);
    const stage = await openStage(
      plan(lines.map((narration) => ({ narration }))),
      timing,
    );
    const next = timing.beats[1]!;
    stage.seek(next.start + 0.05);
    // The first beat ended under 0.35 s ago, but the new one has started.
    expect(timing.beats[0]!.end + 0.35).toBeGreaterThan(next.start + 0.05);
    expect(stage.captions()).toBe("second line now");
  });

  it("keeps arrows and their packets on the elements they join as those move", async () => {
    const first = "the api calls the worker";
    const second = "now the worker moves down and calls come here";
    const timing = timingFor([first, second]);
    const stage = await openStage(
      plan([
        {
          narration: first,
          elements: [
            box("api", 1, 3),
            box("worker", 9, 3),
            arrow("wire", "api", "worker", { label: "jobs" }),
          ],
        },
        {
          narration: second,
          actions: [
            { do: "move", at: "moves", target: ["worker"], x: 9, y: 6 },
            { do: "flow", at: "come", target: ["wire"] },
          ],
        },
      ]),
      timing,
    );
    const wire = stage.node("wire");
    const path = wire.querySelector("path.cut");
    const head = wire.querySelector("path.head");
    const end = () => {
      const points = path!.getAttribute("d")!.match(/-?[\d.]+,-?[\d.]+/g)!;
      return points.at(-1)!.split(",").map(Number);
    };
    const label = [...stage.window.document.querySelectorAll("div")].find(
      (node) => node.textContent === "jobs",
    )!;
    const moves = timing.beats[1]!.words.find((word) => word.w === "moves")!.s;

    // Before the move: a straight wire into the worker's left side (y 420).
    stage.seek(moves - 0.3);
    expect(end()).toEqual([1070, 420]);
    const labelTop = label.style.top;
    // Mid-move the wire's end travels with the box.
    stage.seek(moves + 0.25);
    const [, midY] = end();
    expect(midY).toBeGreaterThan(420);
    expect(midY).toBeLessThan(780);
    // After it, the wire ends at the box's new place, head and label with it.
    stage.seek(moves + 1);
    expect(end()).toEqual([1070, 780]);
    expect(head!.getAttribute("transform")).toBe(
      "translate(1070,780) rotate(0)",
    );
    expect(label.style.top).not.toBe(labelTop);
    // Seeking back puts everything where it was.
    stage.seek(moves - 0.3);
    expect(end()).toEqual([1070, 420]);
    expect(label.style.top).toBe(labelTop);

    // Packets sent after the move ride the new route down to y 780.
    const packet = wire.parentElement!.querySelector<HTMLElement>(
      "div > div[style*='border-radius: 50%']",
    )!;
    let lowest = 0;
    for (let t = moves + 0.6; t < stage.duration; t += 0.05) {
      stage.seek(t);
      if (stage.opacity(packet) > 0)
        lowest = Math.max(
          lowest,
          Number(stage.window.gsap.getProperty(packet, "y")),
        );
    }
    expect(lowest).toBeCloseTo(780 - 420, 0);
  });

  it("shows a part cued on a scene's last word for a moment before the scene leaves", async () => {
    const narrations = [
      "the request goes to the model",
      "a second scene follows here",
    ];
    const timing = timingFor(narrations);
    const stage = await openStage(
      plan([
        {
          narration: narrations[0]!,
          elements: [box("req", 1, 3), box("model", 8, 3, { at: "model" })],
        },
        {
          narration: narrations[1]!,
          scene: "two",
          elements: [box("next", 1, 3)],
        },
      ]),
      timing,
    );
    const leaves = timing.beats[1]!.start - 0.22;
    stage.seek(leaves - 0.5);
    expect(stage.opacity(stage.node("model"))).toBe(1);
  });

  it("never runs packets along an arrow before it is drawn", async () => {
    const narration = "a prompt goes out and reaches the model at last";
    const timing = timingFor([narration]);
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            box("route", 1, 3, { at: "prompt" }),
            box("model", 9, 3, { at: "model" }),
            arrow("wire", "route", "model", { at: "prompt" }),
          ],
          actions: [{ do: "flow", at: "prompt", target: ["wire"] }],
        },
      ]),
      timing,
    );
    const packet = stage
      .node("wire")
      .parentElement!.querySelector<HTMLElement>(
        "div > div[style*='border-radius: 50%']",
      )!;
    const model = timing.beats[0]!.words.find((word) => word.w === "model")!.s;
    let early = 0;
    let later = 0;
    for (let t = 0; t < stage.duration; t += 0.05) {
      stage.seek(t);
      if (stage.opacity(packet) === 0) continue;
      if (t < model) early++;
      else later++;
    }
    expect(early).toBe(0);
    expect(later).toBeGreaterThan(0);
  });

  it("sends packets already planned for a flowing arrow along its new route", async () => {
    const first = "api calls worker";
    const second = "then worker moves down while packets keep flowing along";
    const timing = timingFor([first, second]);
    const stage = await openStage(
      plan([
        {
          narration: first,
          elements: [
            box("api", 1, 3),
            box("worker", 9, 3),
            arrow("wire", "api", "worker", { flow: true }),
          ],
        },
        {
          narration: second,
          actions: [
            { do: "move", at: "moves", target: ["worker"], x: 9, y: 6 },
          ],
        },
      ]),
      timing,
    );
    const packet = stage
      .node("wire")
      .parentElement!.querySelector<HTMLElement>(
        "div > div[style*='border-radius: 50%']",
      )!;
    const moves = timing.beats[1]!.words.find((word) => word.w === "moves")!.s;
    const y = () => Number(stage.window.gsap.getProperty(packet, "y"));
    let before = 0;
    let during = 0;
    let after = 0;
    for (let t = 0; t < stage.duration; t += 0.05) {
      stage.seek(t);
      if (stage.opacity(packet) === 0) continue;
      if (t < moves - 0.1) before = Math.max(before, y());
      else if (t < moves + 0.1) continue;
      else if (t < moves + 0.5) during = Math.max(during, 1);
      else after = Math.max(after, y());
    }
    // Along the straight wire first, none while the box moves, then down
    // the new route to the box's new place.
    expect(before).toBe(0);
    expect(during).toBe(0);
    expect(after).toBeCloseTo(780 - 420, 0);
  });

  it("waits for every picture to decode before it is ready", async () => {
    const narration = "here is the logo and a broken one";
    const events: string[] = [];
    await openStage(
      {
        ...plan([
          {
            narration,
            elements: [
              { ...box("logo", 1, 2), kind: "image", src: "a", fit: "contain" },
              { ...box("gone", 8, 2), kind: "image", src: "b", fit: "cover" },
            ],
          },
        ]),
        images: { a: "/pictures/a.png", b: "/pictures/b.png" },
      },
      timingFor([narration]),
      {
        setup: (window) => {
          window.HTMLImageElement.prototype.decode = function (
            this: HTMLImageElement,
          ) {
            const src = this.getAttribute("src");
            return new Promise<void>((resolve, reject) =>
              setTimeout(() => {
                events.push(`decoded ${src}`);
                if (src?.endsWith("b.png")) reject(new Error("broken"));
                else resolve();
              }, 50),
            );
          };
        },
        onMessage: (data) => {
          if (data.type === "ready") events.push("ready");
        },
      },
    );
    // A picture that fails to decode does not hold the stage back forever.
    expect(events).toEqual([
      "decoded /pictures/a.png",
      "decoded /pictures/b.png",
      "ready",
    ]);
  });

  it("only draws pictures from this site", async () => {
    const narration = "three pictures and one of them is ours";
    const picture = (id: string, x: number): ShotElement => ({
      ...box(id, x, 2),
      kind: "image",
      src: id,
      fit: "contain",
    });
    const stage = await openStage(
      {
        ...plan([
          {
            narration,
            elements: [
              picture("ours", 1),
              picture("slashes", 5),
              picture("backslash", 9),
            ],
          },
        ]),
        images: {
          ours: "/api/video/file?format=picture&id=ours",
          slashes: "//evil.test/a.png",
          backslash: "/\\evil.test/a.png",
        },
      },
      timingFor([narration]),
    );
    const sources = [
      ...stage.window.document.querySelectorAll("#scenes img"),
    ].map((img) => img.getAttribute("src"));
    expect(sources).toEqual(["/api/video/file?format=picture&id=ours"]);
  });

  it("draws only plain shapes in an svg element", async () => {
    const narration = "a shape and some that are not";
    const stage = await openStage(
      plan([
        {
          narration,
          elements: [
            {
              ...box("art", 1, 2),
              kind: "svg",
              viewBox: "0 0 10 10",
              shapes: [
                { shape: "script" },
                { shape: "foreignObject", width: 10, height: 10 },
                { shape: "a" },
                { shape: "constructor" },
                { shape: "circle", cx: 5, cy: 5, r: 4, fill: "soft" },
              ],
            },
          ],
        },
      ]),
      timingFor([narration]),
    );
    const svg = stage.node("art").querySelector("svg")!;
    expect([...svg.children].map((node) => node.tagName)).toEqual(["circle"]);
  });

  it("shows model text as text in every element that carries it", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const first = "every kind carries the text";
    const second = "then it changes again";
    const elements: ShotElement[] = [
      { ...box("h", 1, 0), kind: "heading", text: `*${evil}* ${evil}` },
      { ...box("t", 5, 0), kind: "text", text: evil, size: "m" },
      {
        ...box("c", 1, 1),
        kind: "code",
        w: 6,
        h: 3,
        title: evil,
        lines: [evil],
      },
      {
        ...box("term", 8, 1),
        kind: "terminal",
        w: 5,
        h: 2,
        title: evil,
        lines: [`$ ${evil}`, evil],
      },
      box("b", 1, 5, { label: evil, sub: evil }),
      { ...box("chip", 5, 5), kind: "chip", text: evil, h: 0.6 },
      { ...box("f", 9, 5), kind: "file", path: `src/${evil}` },
      {
        ...box("tree", 13, 0),
        kind: "tree",
        w: 2,
        h: 2,
        paths: [evil],
      },
      {
        ...box("tab", 1, 6),
        kind: "table",
        columns: [evil],
        rows: [[evil]],
      },
      {
        ...box("bars", 5, 6),
        kind: "bars",
        items: [{ label: evil, value: 3 }],
        unit: evil,
      },
      {
        ...box("n", 9, 6),
        kind: "number",
        value: 12,
        label: evil,
        prefix: evil,
        suffix: evil,
      },
      { ...box("stamp", 13, 6), kind: "stamp", text: evil, tone: "ok" },
      { ...box("br", 13, 3), kind: "browser", url: evil },
      {
        ...box("req", 13, 4),
        kind: "request",
        method: evil,
        url: evil,
        status: evil,
        lines: [evil],
      },
      { ...box("l", 9, 3), kind: "list", items: [evil] },
      arrow("wire", "b", "chip", { label: evil }),
    ];
    const stage = await openStage(
      {
        ...plan([
          { narration: first, elements },
          {
            narration: second,
            actions: [
              { do: "replace", at: "changes", target: ["chip"], text: evil },
              { do: "replace", at: "changes", target: ["h"], text: evil },
              { do: "type", at: "again", target: ["term"], line: evil },
            ],
          },
        ]),
        title: evil,
        outro: evil,
      },
      timingFor([first, second]),
    );
    for (let t = 0; t <= stage.duration; t += 0.5) stage.seek(t);
    const { document } = stage.window;
    expect(document.querySelectorAll("img")).toHaveLength(0);
    expect(document.querySelectorAll("[onerror]")).toHaveLength(0);
    const shown = document.getElementById("scenes")!.textContent!;
    // Each element keeps the markup as visible characters.
    expect(shown.split(evil.slice(0, 8)).length - 1).toBeGreaterThan(20);
  });

  it("ignores messages from other origins and other windows", async () => {
    const narration = "only the player may drive the stage";
    const timing = timingFor([narration]);
    const foreign = plan([{ narration, elements: [box("evil", 1, 2)] }]);
    const stage = await openStage(
      plan([{ narration, elements: [box("real", 1, 2)] }]),
      timing,
      {
        beforeLoad: (window) => {
          const load = { type: "load", spec: foreign, meta: META, timing };
          window.dispatchEvent(
            new window.MessageEvent("message", {
              data: load,
              origin: "https://evil.test",
              source: window as never,
            }),
          );
          window.dispatchEvent(
            new window.MessageEvent("message", {
              data: load,
              origin: window.location.origin,
              source: null,
            }),
          );
        },
      },
    );
    const { document } = stage.window;
    expect(document.querySelector('[data-id="evil"]')).toBeNull();
    expect(stage.node("real")).toBeTruthy();

    stage.seek(1);
    const hair = document.querySelector<HTMLElement>("#rail > div")!;
    const at = Number(stage.window.gsap.getProperty(hair, "scaleX"));
    for (const [origin, source] of [
      ["https://evil.test", stage.window],
      [stage.window.location.origin, null],
    ] as const)
      stage.window.dispatchEvent(
        new stage.window.MessageEvent("message", {
          data: { type: "seek", time: 3 },
          origin,
          source: source as never,
        }),
      );
    expect(Number(stage.window.gsap.getProperty(hair, "scaleX"))).toBe(at);
  });
});

describe("reel layout", () => {
  const REEL = {
    layout: "reel",
    height: 1920,
    insets: { top: 150, bottom: 330, right: 170 },
  };
  interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
  }
  const rectOf = (node: HTMLElement): Rect => ({
    x: parseFloat(node.style.left),
    y: parseFloat(node.style.top),
    w: parseFloat(node.style.width),
    h: parseFloat(node.style.height),
  });
  const overlap = (a: Rect, b: Rect) =>
    a.x < b.x + b.w - 1 &&
    b.x < a.x + a.w - 1 &&
    a.y < b.y + b.h - 1 &&
    b.y < a.y + a.h - 1;

  it("turns a flow across the wide frame into one down the tall one", async () => {
    const spec = plan([
      {
        narration: "A request goes to the router and then the handler.",
        elements: [
          box("request", 1, 3.5),
          box("router", 6.5, 3.5),
          box("handler", 12, 3.5),
          arrow("a1", "request", "router"),
          arrow("a2", "router", "handler"),
        ],
      },
    ]);
    const stage = await openStage(spec, timingFor([spec.beats[0]!.narration]), {
      load: REEL,
    });
    const root = stage.window.document.documentElement;
    expect(root.classList.contains("reel")).toBe(true);
    const [request, router, handler] = ["request", "router", "handler"].map(
      (id) => rectOf(stage.node(id)),
    );
    // Stacked top to bottom, in the order they ran left to right.
    expect(router!.y).toBeGreaterThan(request!.y + request!.h);
    expect(handler!.y).toBeGreaterThan(router!.y + router!.h);
    // Inside the tall frame's width.
    for (const rect of [request!, router!, handler!]) {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.w).toBeLessThanOrEqual(1080);
    }
    // The camera frames the scene inside the tall frame.
    const camera = stage.node("request").parentElement!;
    expect(camera.style.width).toBe("1080px");
    expect(camera.style.height).toBe("1920px");
  });

  it("re-lays a real film without drawing parts over each other", async () => {
    const artifact = fixture as unknown as {
      plan: { title: string; outro: string; beats: ShotBeat[] };
      timing: VideoTiming;
    };
    const stage = await openStage(artifact.plan, artifact.timing, {
      load: REEL,
    });
    for (let t = 0; t <= stage.duration; t += 0.25) stage.seek(t);
    const kit = (
      stage.window as unknown as {
        ShotKit: {
          reflow: (spec: unknown, room: Rect) => { beats: ShotBeat[] };
        };
      }
    ).ShotKit;
    const room = { x: 0.4, y: 1.6, w: 8.2, h: 10 };
    const before = JSON.stringify(artifact.plan);
    const tall = kit.reflow(artifact.plan, room);
    // The plan it was given is left as it was.
    expect(JSON.stringify(artifact.plan)).toBe(before);
    const scenes = new Map<string, ShotElement[][]>();
    tall.beats.forEach((beat, index) => {
      const wide = artifact.plan.beats[index]!;
      const pairs = scenes.get(beat.scene) ?? [];
      beat.elements.forEach((element, k) =>
        pairs.push([element, wide.elements[k]!]),
      );
      scenes.set(beat.scene, pairs);
    });
    for (const pairs of scenes.values()) {
      const parts = pairs.filter(([element]) => element!.kind !== "arrow");
      for (let i = 0; i < parts.length; i++)
        for (let j = i + 1; j < parts.length; j++) {
          const [a, wideA] = parts[i]!;
          const [b, wideB] = parts[j]!;
          // Only parts the designer drew over each other may overlap.
          if (overlap(a!, b!)) expect(overlap(wideA!, wideB!)).toBe(true);
        }
      // Nothing wider than the tall frame's free width.
      for (const [element] of parts)
        expect(element!.w).toBeLessThanOrEqual(8.21);
    }
  });

  it("re-wraps wide text narrower and taller", async () => {
    const spec = plan([
      {
        narration: "Every change is checked before it ships.",
        elements: [
          {
            id: "title",
            kind: "heading",
            x: 1,
            y: 1,
            w: 14,
            h: 1.6,
            at: "",
            text: "Every change is checked before it ships",
          },
        ],
      },
    ]);
    const stage = await openStage(spec, timingFor([spec.beats[0]!.narration]), {
      load: REEL,
    });
    const title = rectOf(stage.node("title"));
    expect(title.w).toBeLessThanOrEqual(1000);
    expect(title.h).toBeGreaterThan(1.6 * 120);
  });

  it("captions a few words at a time, the one being said marked", async () => {
    const narration =
      "The scheduler reads every job from the queue, sorts them by deadline, and hands each one to a worker.";
    const spec = plan([{ narration }]);
    const timing = timingFor([narration]);
    const stage = await openStage(spec, timing, { load: REEL });
    const words = timing.beats[0]!.words;
    const seen = new Set<string>();
    for (const word of words) {
      stage.seek(word.s + 0.01);
      const shown = stage.captions();
      expect(shown.length).toBeLessThanOrEqual(40);
      seen.add(shown);
      const now = stage.window.document.querySelectorAll("#captions .now");
      expect(now).toHaveLength(1);
    }
    // The whole line is shown over the beat, run by run.
    expect(seen.size).toBeGreaterThan(2);
    expect([...seen].join(" ").split(/\s+/)).toEqual(
      expect.arrayContaining(narration.split(/\s+/)),
    );
  });
});

describe("feed cut (the vertical MP4)", () => {
  const INSETS = { top: 140, bottom: 320, right: 150 };
  const FEED = { layout: "reel", feed: true, height: 1920, insets: INSETS };
  const REEL = { layout: "reel", height: 1920, insets: INSETS };
  const narrations = [
    "A request reaches the router first.",
    "The router picks a handler for it.",
    "Then the handler writes the answer back to the caller and the whole trip is logged for later.",
  ];
  const spec = () =>
    plan([
      {
        narration: narrations[0]!,
        elements: [
          box("request", 1, 3.5, { at: "request" }),
          box("router", 6.5, 3.5, { at: "router" }),
          arrow("a1", "request", "router"),
        ],
      },
      {
        narration: narrations[1]!,
        elements: [box("handler", 12, 3.5, { at: "handler" })],
      },
      { narration: narrations[2]!, scene: "two" },
    ]);
  const endCard = (stage: Stage) => {
    const sections = stage.window.document.querySelectorAll("#scenes section");
    return sections[sections.length - 1] as HTMLElement;
  };
  const visible = (stage: Stage, node: HTMLElement) =>
    node.style.visibility === "visible";

  it("opens on its first beat already built, under a header with the whole title", async () => {
    const timing = timingFor(narrations);
    const stage = await openStage(spec(), timing, { load: FEED });
    const { document } = stage.window;
    // The first frame the cut shows is just before the first word.
    stage.seek(timing.beats[0]!.start - 0.06);
    for (const id of ["request", "router"])
      expect(stage.opacity(stage.node(id))).toBeGreaterThan(0.95);
    // Later beats still come in on their words.
    expect(stage.opacity(stage.node("handler"))).toBe(0);
    expect(document.getElementById("feed-tag")?.textContent).toBe(
      "gitdiagram.com/acme/demo",
    );
    expect(document.getElementById("feed-headline")?.textContent).toBe("Demo");
    // The scene is laid out below the header.
    const kit = (
      stage.window as unknown as {
        ShotKit: { frame: { TOP: number; R: number } };
      }
    ).ShotKit;
    expect(kit.frame.TOP).toBe(140 + 44 + 18 + 200 + 34);
    expect(kit.frame.R).toBeLessThanOrEqual(1080 - INSETS.right);
  });

  it("finishes late terminal output before the feed cuts away", async () => {
    const { plan: spec, timing } = fixture as unknown as {
      plan: ShotPlan;
      timing: VideoTiming;
    };
    const stage = await openStage(spec, timing, { load: FEED });
    stage.seek(timing.SPEECH_END - 1.25);
    const typed = stage
      .node("term")
      .querySelector<HTMLElement>("div:last-child > div:last-child")!;
    expect(typed.textContent).toContain("Generation streams");
    expect(stage.opacity(typed)).toBe(1);
    expect(typed.style.clipPath).toBe("none");
  });

  it("stands the closing line in for a title that was cut short", async () => {
    const clipped = { ...spec(), title: "Linux: the layer every…" };
    const stage = await openStage(clipped, timingFor(narrations), {
      load: FEED,
    });
    expect(
      stage.window.document.getElementById("feed-headline")?.textContent,
    ).toBe("Done");
  });

  it("brings its end card in under the last line, signed with the diagram's address", async () => {
    const timing = timingFor(narrations);
    const stage = await openStage(spec(), timing, { load: FEED });
    const card = endCard(stage);
    stage.seek(timing.SPEECH_END - 1.2);
    expect(visible(stage, card)).toBe(false);
    stage.seek(timing.SPEECH_END);
    expect(visible(stage, card)).toBe(true);
    expect(card.textContent).toContain("gitdiagram.com/acme/demo");
    // Captions still show the last line while it plays.
    expect(stage.captions()).toContain("later.");
  });

  it("leaves the live reel as it was: built on its words, end card after the last one", async () => {
    const timing = timingFor(narrations);
    const stage = await openStage(spec(), timing, { load: REEL });
    const { document } = stage.window;
    expect(document.getElementById("feed-head")).toBeNull();
    stage.seek(0);
    expect(stage.opacity(stage.node("request"))).toBe(0);
    const router = timing.beats[0]!.words.find((word) => word.w === "router");
    stage.seek(router!.s - 0.06);
    expect(stage.opacity(stage.node("router"))).toBe(0);
    stage.seek(timing.SPEECH_END);
    expect(visible(stage, endCard(stage))).toBe(false);
    stage.seek(timing.SPEECH_END + 0.6);
    expect(visible(stage, endCard(stage))).toBe(true);
    expect(endCard(stage).textContent).toContain("github.com/acme/demo");
  });
});
