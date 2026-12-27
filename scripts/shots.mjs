#!/usr/bin/env node
// Screenshots of any pages at any sizes and themes, side by side in one
// browser. Each is taken as soon as its page has settled, not after a fixed
// wait, so a 12-picture round takes seconds instead of a minute or more.
//
//   bun run shots <origin> <out-dir> --paths /,/browse,/pallets/flask
//
//   --sizes 1440x900,402x874   viewports (this is the default)
//   --themes light,dark        default: light
//   --full                     the whole page, lazy pictures loaded first
//   --only <css>               just this element
//   --until <css>              also wait until this is visible
//   --run <file.mjs>           its default export gets the settled page, to
//                              click, hover or type before the picture
//   --scale 2                  device pixels per CSS pixel, default 1
//   --tabs 4                   pages open at once
//   --max 20                   seconds a page gets to settle
//
// Settled means: loaded, no request in flight, fonts and the pictures on
// screen ready, nothing visible marked aria-busy, and two frames in a row
// identical. A page that keeps moving (a video, a ticker) is still captured at
// --max and its line says STILL MOVING. Each line also gives the page's
// status, sideways overflow and errors. The exit status is 1 when a page could
// not be captured.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import puppeteer from "puppeteer-core";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    paths: { type: "string", default: "/" },
    sizes: { type: "string", default: "1440x900,402x874" },
    themes: { type: "string", default: "light" },
    full: { type: "boolean", default: false },
    only: { type: "string" },
    until: { type: "string" },
    run: { type: "string" },
    scale: { type: "string", default: "1" },
    tabs: { type: "string", default: "4" },
    max: { type: "string", default: "20" },
  },
});
const [origin, outDir] = positionals;
if (!origin || !outDir) {
  console.error(
    "Usage: bun run shots <origin> <out-dir> --paths /,/browse [--sizes 1440x900] [--themes light,dark]",
  );
  process.exit(2);
}

/** @param {string} list */
const split = (list) =>
  list
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
/** @param {number} ms */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The newest Chromium on this machine, unless VIDEO_RENDER_CHROME_PATH names one. */
function chromePath() {
  const named = process.env.VIDEO_RENDER_CHROME_PATH;
  if (named) return named;
  const cache = join(homedir(), ".cache/ms-playwright");
  const builds = existsSync(cache) ? readdirSync(cache) : [];
  const found = builds
    .filter((name) => /^chromium(_headless_shell)?-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    .flatMap((name) => [
      join(cache, name, "chrome-headless-shell-linux64/chrome-headless-shell"),
      join(cache, name, "chrome-linux64/chrome"),
    ])
    .concat("/usr/bin/google-chrome", "/usr/bin/chromium")
    .find((path) => existsSync(path));
  if (!found) {
    console.error(
      "No Chromium found. Set VIDEO_RENDER_CHROME_PATH, or run: bunx playwright install chromium-headless-shell",
    );
    process.exit(2);
  }
  return found;
}

const maxMs = Number(options.max) * 1000;
const prepare = options.run
  ? (await import(pathToFileURL(resolve(options.run)).href)).default
  : null;
const jobs = split(options.themes).flatMap((theme) =>
  split(options.sizes).flatMap((size) =>
    split(options.paths).map((path) => {
      const [width, height] = size.split("x").map(Number);
      if (!width || !height) throw new Error(`Bad size: ${size}`);
      const page = path.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
      return {
        path,
        theme,
        width,
        height,
        name: `${page || "home"}-${size}-${theme}.png`,
      };
    }),
  ),
);
const names = new Set(jobs.map((job) => job.name));
if (names.size !== jobs.length)
  throw new Error("Two of these pages would share a file name.");
mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: chromePath(),
  args: [
    "--no-sandbox",
    "--hide-scrollbars",
    // Older headless builds report no mouse, so a desktop page draws its touch
    // layout. A phone's own setting (hasTouch below) still wins.
    "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
  ],
});
// Tabs of one context share storage, so each theme gets its own.
/** @type {Map<string, Promise<import("puppeteer-core").BrowserContext>>} */
const contexts = new Map();
/** @param {string} theme */
const contextFor = (theme) => {
  const context = contexts.get(theme) ?? browser.createBrowserContext();
  contexts.set(theme, context);
  return context;
};

/** @param {(typeof jobs)[number]} job */
async function capture(job) {
  const began = Date.now();
  const page = await (await contextFor(job.theme)).newPage();
  try {
    /** @type {string[]} */
    const errors = [];
    /** @type {Set<import("puppeteer-core").HTTPRequest>} */
    const inFlight = new Set();
    let quietSince = Date.now();
    page.on("pageerror", (error) =>
      errors.push(error instanceof Error ? error.message : String(error)),
    );
    page.on("request", (request) => {
      if (request.resourceType() !== "eventsource") inFlight.add(request);
    });
    /** @param {import("puppeteer-core").HTTPRequest} request */
    const done = (request) => {
      inFlight.delete(request);
      quietSince = Date.now();
    };
    page.on("requestfinished", done);
    page.on("requestfailed", done);

    await page.setViewport({
      width: job.width,
      height: job.height,
      deviceScaleFactor: Number(options.scale),
      isMobile: job.width < 600,
      hasTouch: job.width < 600,
    });
    await page.evaluateOnNewDocument((theme) => {
      try {
        localStorage.setItem("gitdiagram-theme", theme);
      } catch {
        // A frame without storage: nothing to set.
      }
    }, job.theme);
    const response = await page.goto(new URL(job.path, origin).href, {
      waitUntil: "load",
      timeout: Math.max(maxMs, 30_000),
    });

    // A blinking text cursor would keep two frames from ever matching.
    await page.addStyleTag({
      content: "* { caret-color: transparent !important }",
    });
    if (options.until)
      await page.waitForSelector(options.until, {
        visible: true,
        timeout: maxMs,
      });
    if (options.full)
      await page.evaluate(async () => {
        // Loads what is lazy, then goes back to the top.
        for (let y = 0; y < document.body.scrollHeight; y += innerHeight) {
          scrollTo(0, y);
          await new Promise((next) => setTimeout(next, 60));
        }
        scrollTo(0, 0);
      });

    const ready = () =>
      page.evaluate((whole) => {
        /** @param {Element} element */
        const onScreen = (element) => {
          const box = element.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.height > 0 &&
            (whole ||
              (box.bottom > 0 &&
                box.top < innerHeight &&
                box.right > 0 &&
                box.left < innerWidth))
          );
        };
        return (
          document.fonts.status === "loaded" &&
          [...document.images].every(
            (image) => image.complete || !onScreen(image),
          ) &&
          ![...document.querySelectorAll('[aria-busy="true"]')].some(onScreen)
        );
      }, options.full);
    const shoot = async () => {
      if (!options.only) return page.screenshot({ fullPage: options.full });
      const element = await page.$(options.only);
      if (!element) throw new Error(`Nothing matches ${options.only}`);
      return element.screenshot();
    };

    const settle = async () => {
      const deadline = Date.now() + maxMs;
      /** @type {Uint8Array | null} */
      let last = null;
      while (Date.now() < deadline) {
        if (
          inFlight.size > 0 ||
          Date.now() - quietSince < 250 ||
          !(await ready())
        ) {
          last = null;
          await sleep(50);
          continue;
        }
        const frame = await shoot();
        if (last && Buffer.compare(last, frame) === 0)
          return { frame, settled: true };
        last = frame;
        await sleep(150);
      }
      return { frame: last ?? (await shoot()), settled: false };
    };
    let { frame, settled } = await settle();
    if (prepare) {
      // The page is interactive by now, so a click is not lost.
      await prepare(page, job);
      ({ frame, settled } = await settle());
    }
    writeFileSync(join(outDir, job.name), frame);

    // Against the asked width: a phone's innerWidth grows with the overflow.
    const overflow = await page.evaluate(
      (width) => document.documentElement.scrollWidth - width,
      job.width,
    );
    const notes = [
      `${response?.status() ?? "no response"}`,
      settled ? "" : inFlight.size > 0 ? "STILL LOADING" : "STILL MOVING",
      overflow > 0 ? `OVERFLOWS ${overflow}px` : "",
      ...[...new Set(errors)].map((error) => `ERROR ${error.slice(0, 200)}`),
    ].filter(Boolean);
    const took = ((Date.now() - began) / 1000).toFixed(1);
    console.log(`${took.padStart(5)}s  ${job.name}  ${notes.join("  ")}`);
    return true;
  } catch (error) {
    console.log(
      `FAILED  ${job.name}  ${error instanceof Error ? error.message : error}`,
    );
    return false;
  } finally {
    await page.close().catch(() => {});
  }
}

const start = Date.now();
const queue = [...jobs];
let failed = 0;
await Promise.all(
  Array.from({ length: Math.max(1, Number(options.tabs)) }, async () => {
    for (let job = queue.shift(); job; job = queue.shift())
      if (!(await capture(job))) failed += 1;
  }),
);
await browser.close();
console.log(
  `${jobs.length - failed} of ${jobs.length} in ${((Date.now() - start) / 1000).toFixed(1)}s → ${resolve(outDir)}`,
);
process.exit(failed ? 1 : 0);
