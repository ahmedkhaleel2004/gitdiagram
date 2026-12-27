// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

// The dashboard's page (workers/admin/public/index.html), run as a browser
// runs it. The test sits with the app because the dashboard installs no DOM.
const PAGE = readFileSync(
  join(process.cwd(), "workers/admin/public/index.html"),
  "utf8",
).replaceAll("%BASE%", "");

type Handler = (url: URL, init?: RequestInit) => unknown;

let page: JSDOM | undefined;
afterEach(() => {
  page?.window.close();
  page = undefined;
  vi.useRealTimers();
});

function open(tab: string, embedded: Record<string, unknown>, api: Handler) {
  const listeners = new Map<string, (event: { data: string }) => void>();
  const snapshots = Object.entries(embedded)
    .map(
      ([id, value]) =>
        `<script id="${id}" type="application/json">${JSON.stringify(value)}</script>`,
    )
    .join("");
  page = new JSDOM(
    PAGE.replace("<!-- dashboard-snapshots -->", () => snapshots),
    {
      url: `https://dashboard.test/#${tab}`,
      runScripts: "dangerously",
      pretendToBeVisual: true,
      beforeParse(window) {
        class Observer {
          observe() {}
          unobserve() {}
          disconnect() {}
        }
        Object.assign(window, {
          Date,
          ResizeObserver: Observer,
          IntersectionObserver: Observer,
          matchMedia: () => ({ matches: false }),
          EventSource: class {
            addEventListener(
              name: string,
              run: (event: { data: string }) => void,
            ) {
              listeners.set(name, run);
            }
            close() {}
          },
          fetch: async (path: string, init?: RequestInit) =>
            Response.json(
              await api(new URL(path, "https://dashboard.test"), init),
            ),
        });
        // A graph 660 px wide, 40 px of it the axis.
        Object.defineProperty(window.HTMLElement.prototype, "clientWidth", {
          get: () => 660,
        });
        window.HTMLElement.prototype.getBoundingClientRect = () =>
          ({ left: 0, top: 0, bottom: 0, width: 660 }) as DOMRect;
        window.HTMLElement.prototype.setPointerCapture = () => {};
        window.HTMLCanvasElement.prototype.getContext = () => null;
      },
    },
  );
  const { window } = page;
  const find = <T extends Element = HTMLElement>(selector: string) => {
    const element = window.document.querySelector<T>(selector);
    if (!element) throw new Error(`Nothing on the page matches ${selector}`);
    return element;
  };
  return {
    window,
    find,
    text: (selector: string) =>
      find(selector).textContent?.replace(/\s+/g, " ").trim(),
    /** What the server's stream sends. */
    send: (name: string, data: unknown) =>
      listeners.get(name)!({ data: JSON.stringify(data) }),
    pointer: (type: string, selector: string, clientX: number) =>
      find(selector).dispatchEvent(
        new window.PointerEvent(type, {
          bubbles: true,
          pointerType: "mouse",
          clientX,
        }),
      ),
  };
}

describe("the usage graph", () => {
  const NOW = Date.parse("2026-12-10T17:30:20Z");
  const METRICS = [
    "visitors",
    "pageviews",
    "diagrams",
    "views",
    "videos",
    "watched",
    "finished",
    "failed",
    "private",
    "mcp",
    "shares",
    "stars",
    "signins",
    "adviews",
    "adclicks",
    "revenue",
    "sponsorRevenue",
  ];
  /** The server's numbers at a moment: each minute counts its own minute of the hour. */
  function usage(now: number, v: number) {
    const minuteNow = Math.floor(now / 60_000) * 60;
    const start = minuteNow - 119 * 60;
    const minutes = Array.from(
      { length: 120 },
      (_, i) => ((start + i * 60) / 60) % 60,
    );
    const metrics = <T>(value: T) =>
      Object.fromEntries(METRICS.map((name) => [name, value]));
    return {
      v,
      now,
      ready: true,
      here: null,
      errors: {},
      hours: { start: minuteNow - 3600, m: metrics([]) },
      days: { start: "2026-12-01", m: metrics([]) },
      weeks: { visitors: {} },
      months: { visitors: {} },
      minutes: { start, m: metrics(minutes) },
      sums: {},
      since: {},
    };
  }

  function openHour() {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const dashboard = open("usage", { "gd-usage": usage(NOW, 1) }, (url) =>
      url.pathname === "/api/usage"
        ? usage(Date.now(), 2)
        : { rows: [], countries: [], pages: [] },
    );
    dashboard.pointer("click", '#u-range [data-r="h1"]', 0);
    return dashboard;
  }
  /** Drags across bars of the hour, each 10⅓ px wide after the 40 px axis. */
  function drag(dashboard: ReturnType<typeof open>, from: number, to: number) {
    const x = (bar: number) => 40 + ((bar + 0.5) * 620) / 60;
    dashboard.pointer("pointerdown", "#u-plot", x(from));
    dashboard.pointer("pointermove", "#u-plot", x(to));
    dashboard.pointer("pointerup", "#u-plot", x(to));
  }

  it("keeps picked bars on their own time when new numbers shift the graph", async () => {
    const dashboard = openHour();
    drag(dashboard, 10, 15);
    const picked = dashboard.text("#u-sub");
    // 11:31 to 12:30 are on the graph: bars 10 to 15 are 11:41 to 11:46.
    expect(picked).toContain("11:41 am to 11:46 am");
    expect(dashboard.text("#u-num")).toBe("261");

    vi.setSystemTime(NOW + 60_000);
    dashboard.send("usage", { v: 2 });
    await vi.waitFor(() => expect(dashboard.window.eval("U.d.v")).toBe(2));

    expect(dashboard.text("#u-sub")).toBe(picked);
    expect(dashboard.text("#u-num")).toBe("261");
    expect(Number(dashboard.find("#u-svg .sel").getAttribute("x"))).toBeCloseTo(
      (9 * 620) / 60,
    );
  });

  it("lets a pick go once part of it has left the graph", async () => {
    const dashboard = openHour();
    drag(dashboard, 0, 4);
    expect(dashboard.find("#t-pick").hidden).toBe(false);

    vi.setSystemTime(NOW + 60_000);
    dashboard.send("usage", { v: 2 });
    await vi.waitFor(() => expect(dashboard.window.eval("U.d.v")).toBe(2));

    expect(dashboard.window.document.querySelector("#u-svg .sel")).toBeNull();
    expect(dashboard.find("#t-pick").hidden).toBe(true);
  });

  it("leaves the keyboard on the metric menu's button after a choice", () => {
    const dashboard = openHour();
    // Enter on a button is a click with no pointer behind it.
    dashboard.find("#u-pick-btn").focus();
    dashboard.find("#u-pick-btn").click();
    dashboard.find('#u-menu [data-m="visitors"]').click();

    expect(dashboard.text("#u-pick-btn")).toBe("Visitors");
    expect(dashboard.window.document.activeElement?.id).toBe("u-pick-btn");
  });
});

describe("the controls", () => {
  const controls = {
    videosPaused: false,
    paidVideos: true,
    freeDiagramsOnly: false,
    videoAudience: "priority",
    priorityPlaces: "cities",
    limitedCountryAccess: "open",
  };
  const openControls = (api: Handler) =>
    open(
      "controls",
      { "gd-init": { state: { view: { controls, alerts: [] } } } },
      api,
    );

  it("dims the switch on the page while a change is being saved", async () => {
    let answer!: (body: unknown) => void;
    const saved = new Promise((resolve) => (answer = resolve));
    const dashboard = openControls((url) =>
      url.pathname === "/api/controls" ? saved : {},
    );
    const row = () =>
      dashboard.find('#sw [data-key="videosPaused"]').closest(".sw")!;
    dashboard.find('#sw [data-key="videosPaused"]').click();
    dashboard.find("[data-apply]").click();
    expect(row().classList.contains("busy")).toBe(true);

    answer({ controls: { ...controls, videosPaused: true } });
    await vi.waitFor(() =>
      expect(row().textContent).toContain("Paused for everyone"),
    );
    expect(row().classList.contains("busy")).toBe(false);
  });

  it("asks nothing when a phone's menu goes back to the saved option", () => {
    const dashboard = openControls(() => ({}));
    const pick = (value: string) => {
      const select = dashboard.find<HTMLSelectElement>(
        '.pick-opt[data-key="videoAudience"]',
      );
      select.value = value;
      select.dispatchEvent(
        new dashboard.window.Event("change", { bubbles: true }),
      );
    };
    pick("everyone");
    expect(dashboard.text(".pending span")).toBe(
      "Change from “Priority places” to “Everyone”?",
    );
    pick("priority");
    expect(dashboard.window.document.querySelector(".pending")).toBeNull();
  });
});

describe("the people list", () => {
  it("searches every company loaded so far, not only the last page", async () => {
    const companies = Array.from({ length: 80 }, (_, i) => ({
      company: `Company ${i + 1}`,
      count: 100 - i,
      top: [],
    }));
    const dashboard = open("people", {}, (url) => {
      // The answer to a search never comes: what shows is the page's own.
      if (url.searchParams.get("q")) return new Promise(() => {});
      const offset = Number(url.searchParams.get("offset"));
      return {
        total: companies.length,
        rows: companies.slice(offset, offset + 60),
      };
    });
    const shown = () => [
      ...dashboard.window.document.querySelectorAll("#p-list li.co"),
    ];
    dashboard.find('#p-view [data-v="stars"]').click();
    dashboard.find('#p-sort [data-s="orgs"]').click();
    await vi.waitFor(() => expect(shown()).toHaveLength(60));
    dashboard.find("#p-more").click();
    await vi.waitFor(() => expect(shown()).toHaveLength(80));

    const search = dashboard.find<HTMLInputElement>("#p-find");
    search.value = "Company 7";
    search.dispatchEvent(
      new dashboard.window.Event("input", { bubbles: true }),
    );
    // Company 7 from the first page, 70 to 79 from the second.
    expect(shown()).toHaveLength(11);
  });
});
