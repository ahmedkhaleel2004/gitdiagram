import "server-only";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "puppeteer-core";

import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { checkLayout } from "~/features/diagram/layout-check";
import {
  checkTextWidths,
  storedTextWidths,
  type StoredTextWidths,
} from "~/features/diagram/text-widths";
import { VIEWER_TEXT } from "~/components/mermaid-diagram-carving";
import { sanitizeMermaidSourceForRender } from "~/features/diagram/mermaid-security";
import { logEvent } from "~/server/log";
import { videoSegmentsRunning } from "~/server/render-load";
import { currentLayoutVersion } from "./store";

/*
 * Lays a public diagram out in headless Chromium, on a render container (or
 * a local run): the page public/diagram-layout/engine.html runs the very
 * code a visitor's browser lays diagrams out with
 * (src/features/diagram/compute-layout.ts, built by
 * scripts/build-diagram-layout-engine.mjs), measuring text in the font the
 * site ships, so the layout is the one every browser would work out.
 *
 * One Chromium serves every layout on an instance, a few at once, and
 * closes a minute after the last. Layouts have a container of their own;
 * past a short queue there one is turned away at once (busy), and the router
 * (workers/render) tries a container of the film pool. That one renders paid
 * films, so it turns layouts away while a segment renders on it, and the
 * asker tries again later.
 */

const ENGINE_PATH = "/diagram-layout/engine.html";
const AT_ONCE = 3;
/**
 * Layouts that may wait for a place; past this one is turned away. Short,
 * so one that waits here, beside the browse index drain (up to half a minute
 * of work every five), still ends before its asker gives up
 * (REQUEST_TIMEOUT_MS in request.ts).
 */
const MAX_WAITING = 3;
const IDLE_CLOSE_MS = 60_000;
/** The whole layout: opening the engine page and laying the diagram out. */
const LAYOUT_TIMEOUT_MS = 45_000;
/** A page that will not close in this long takes its Chromium with it. */
const PAGE_CLOSE_TIMEOUT_MS = 5_000;

/**
 * On the 503 that says "busy", so the router knows another instance may have
 * room (LAYOUT_BUSY_HEADER in workers/render/src/router.ts; keep in step).
 */
export const LAYOUT_BUSY_HEADER = "X-Diagram-Layout-Busy";

/**
 * Why a layout was not worked out, when it is not a fault of this instance:
 * "busy" (try again later: the queue is full or a film is rendering here)
 * or "refused" (this diagram cannot be laid out by this release: it does not
 * check out, or it takes too long).
 */
export class DiagramLayoutError extends Error {
  constructor(
    message: string,
    readonly kind: "busy" | "refused",
  ) {
    super(message);
    this.name = "DiagramLayoutError";
  }
}

interface EngineResult {
  version: string;
  layout: unknown;
  text: unknown;
}

type EngineWindow = Window & {
  gitdiagramLayoutEngine?: {
    version: string;
    layout(chart: string): Promise<EngineResult>;
  };
};

let shared: Promise<Browser> | null = null;
let running = 0;
const queue: (() => void)[] = [];
let idleTimer: ReturnType<typeof setTimeout> | null = null;

async function launch(dir: string): Promise<Browser> {
  const puppeteer = (await import("puppeteer-core")).default;
  const executablePath = process.env.VIDEO_RENDER_CHROME_PATH?.trim();
  if (!executablePath)
    throw new Error(
      "Set VIDEO_RENDER_CHROME_PATH to a headless Chromium to lay diagrams out.",
    );
  // Extra Chromium flags for this host, such as a container's --no-sandbox.
  const args =
    process.env.VIDEO_RENDER_CHROME_ARGS?.split(/\s+/).filter(Boolean) ?? [];
  return puppeteer.launch({
    executablePath,
    headless: true,
    userDataDir: join(dir, "profile"),
    handleSIGTERM: false,
    handleSIGINT: false,
    handleSIGHUP: false,
    args,
  });
}

function browser(): Promise<Browser> {
  if (!shared) {
    const started = (async () => {
      const dir = await mkdtemp(join(tmpdir(), "gitdiagram-layout-"));
      try {
        const instance = await launch(dir);
        // A crashed Chromium is started afresh on the next layout.
        instance.once("disconnected", () => {
          if (shared === started) shared = null;
          void rm(dir, { recursive: true, force: true });
        });
        return instance;
      } catch (error) {
        void rm(dir, { recursive: true, force: true });
        throw error;
      }
    })();
    shared = started;
    started.catch(() => {
      if (shared === started) shared = null;
    });
  }
  return shared;
}

class TooLate extends Error {}

/** Waits at most `ms` for `promise`; rejects with TooLate after. */
function within<T>(promise: Promise<T>, ms: number, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TooLate(message)), Math.max(0, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Closes a Chromium that stopped answering; the next layout starts another. */
function restart(instance: Browser) {
  void shared?.then((current) => {
    if (current === instance) shared = null;
  });
  logEvent("warn", "diagram_layout.browser_restarted", {
    reason: "a page would not close",
  });
  void within(instance.close(), PAGE_CLOSE_TIMEOUT_MS, "close timed out")
    .catch(() => instance.process()?.kill("SIGKILL"))
    .catch(() => undefined);
}

function closeWhenIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (running || !shared) return;
    const closing = shared;
    shared = null;
    void closing.then((instance) => instance.close()).catch(() => undefined);
  }, IDLE_CLOSE_MS);
}

async function slot<T>(work: () => Promise<T>): Promise<T> {
  const films = videoSegmentsRunning();
  if (films > 0)
    throw new DiagramLayoutError(
      `${films} film segment${films === 1 ? " is" : "s are"} rendering here`,
      "busy",
    );
  if (running >= AT_ONCE) {
    if (queue.length >= MAX_WAITING)
      throw new DiagramLayoutError(
        `${running} layouts running and ${queue.length} waiting here`,
        "busy",
      );
    await new Promise<void>((go) => queue.push(go));
  }
  running += 1;
  if (idleTimer) clearTimeout(idleTimer);
  try {
    return await work();
  } finally {
    running -= 1;
    queue.shift()?.();
    if (!running) closeWhenIdle();
  }
}

/**
 * Lays `diagram` out with the engine page served from `origin` (this same
 * release), and measures its text as the repository page draws it. Throws
 * with the reason when it cannot: a DiagramLayoutError when this instance is
 * busy or the diagram is refused (it does not check out, or takes over
 * LAYOUT_TIMEOUT_MS), a plain Error when the engine fails (another version,
 * the page or a font did not load, the widths do not check out).
 */
export function computeDiagramLayout(
  diagram: string,
  origin: string,
): Promise<{ layout: CarvedLayout; text: StoredTextWidths }> {
  return slot(async () => {
    const deadline = Date.now() + LAYOUT_TIMEOUT_MS;
    const instance = await browser();
    const page = await instance.newPage();
    try {
      page.setDefaultTimeout(LAYOUT_TIMEOUT_MS);
      // Mermaid's error and warning lines, for the failure log.
      const console: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error" || message.type() === "warn")
          console.push(message.text().slice(0, 300));
      });
      const response = await page.goto(new URL(ENGINE_PATH, origin).href, {
        waitUntil: "load",
      });
      // 304: this Chromium has the page from an earlier layout.
      if (!response || (!response.ok() && response.status() !== 304))
        throw new Error(
          `The layout engine page answered ${response?.status() ?? "nothing"}.`,
        );
      await page.waitForFunction(
        () => Boolean((window as EngineWindow).gitdiagramLayoutEngine),
        { timeout: Math.max(1, deadline - Date.now()) },
      );
      let result: EngineResult;
      try {
        // Puppeteer bounds evaluate only by its protocol timeout (minutes),
        // not the page's default: the layout gets what is left of its own.
        result = await within(
          page.evaluate(
            (chart) =>
              (window as EngineWindow).gitdiagramLayoutEngine!.layout(chart),
            diagram,
          ),
          deadline - Date.now(),
          "timed out",
        ).catch((error: unknown) => {
          if (error instanceof TooLate)
            throw new DiagramLayoutError(
              `Laying the diagram out took over ${LAYOUT_TIMEOUT_MS / 1000} s.`,
              "refused",
            );
          throw error;
        });
      } catch (error) {
        logEvent("warn", "diagram_layout.engine_console", {
          lines: console.slice(-5),
        });
        throw error;
      }
      if (result.version !== currentLayoutVersion())
        throw new Error(
          `The layout engine is version ${result.version}, this server ${currentLayoutVersion()}.`,
        );
      const checked = checkLayout(
        result.layout,
        sanitizeMermaidSourceForRender(diagram),
      );
      if (!checked.layout)
        throw new DiagramLayoutError(
          `The layout does not check out: ${checked.problem}.`,
          "refused",
        );
      const text = checkTextWidths(result.text, checked.layout, VIEWER_TEXT);
      if (!text.widths)
        throw new DiagramLayoutError(
          `The text widths do not check out: ${text.problem}.`,
          "refused",
        );
      return {
        layout: checked.layout,
        text: storedTextWidths(text.widths, checked.layout),
      };
    } finally {
      // A page still busy laying out (a timed out evaluate) may not close:
      // then its Chromium goes, so the place is always given back.
      await within(
        page.close(),
        PAGE_CLOSE_TIMEOUT_MS,
        "close timed out",
      ).catch((error: unknown) => {
        if (error instanceof TooLate) restart(instance);
      });
    }
  });
}
