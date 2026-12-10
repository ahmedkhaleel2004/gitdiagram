import "server-only";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "puppeteer-core";

import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { checkLayout } from "~/features/diagram/layout-check";
import { sanitizeMermaidSourceForRender } from "~/features/diagram/mermaid-security";
import { logEvent } from "~/server/log";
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
 * closes a minute after the last.
 */

const ENGINE_PATH = "/diagram-layout/engine.html";
const AT_ONCE = 3;
const IDLE_CLOSE_MS = 60_000;
const LAYOUT_TIMEOUT_MS = 45_000;

interface EngineResult {
  version: string;
  layout: unknown;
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
  if (running >= AT_ONCE) await new Promise<void>((go) => queue.push(go));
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
 * release). Throws with the reason when it cannot: the engine is another
 * version, the font did not load, the layout does not check out.
 */
export function computeDiagramLayout(
  diagram: string,
  origin: string,
): Promise<CarvedLayout> {
  return slot(async () => {
    const page = await (await browser()).newPage();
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
      await page.waitForFunction(() =>
        Boolean((window as EngineWindow).gitdiagramLayoutEngine),
      );
      let result: EngineResult;
      try {
        result = await page.evaluate(
          (chart) =>
            (window as EngineWindow).gitdiagramLayoutEngine!.layout(chart),
          diagram,
        );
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
        throw new Error(`The layout does not check out: ${checked.problem}.`);
      return checked.layout;
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}
