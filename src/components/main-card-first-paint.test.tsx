import { act, cleanup, render } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { X } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MainCard from "~/components/main-card";
import { FIRST_PAINT_GLOBAL } from "~/components/main-card-first-paint";
import {
  RECENT_DIAGRAMS_STORAGE_KEY,
  readRecentDiagrams,
} from "~/features/recent/recent-diagrams";

vi.mock("~/lib/analytics-client", () => ({ captureAnalyticsEvent: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/",
}));

const entry = (owner: string, repo: string, viewedAt = 1) => ({
  owner,
  repo,
  lastSuccessfulAt: null,
  viewedAt,
});

function store(value: unknown) {
  localStorage.setItem(RECENT_DIAGRAMS_STORAGE_KEY, JSON.stringify(value));
}

/** The server's HTML, as the browser parses it, with its script run. */
function serverPage() {
  // The server has no window, so nothing drawn before.
  delete (window as unknown as Record<string, unknown>)[FIRST_PAINT_GLOBAL];
  const html = renderToString(<MainCard sponsor={false} />);
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  const script = container.querySelector("script");
  expect(script).not.toBeNull();
  Object.defineProperty(document, "currentScript", {
    configurable: true,
    get: () => script,
  });
  try {
    new Function(script!.textContent ?? "")();
  } finally {
    delete (document as { currentScript?: unknown }).currentScript;
  }
  return container;
}

const hasRecentRow = (container: HTMLElement) =>
  [...container.querySelectorAll("span")].some(
    (span) => span.textContent === "Recent",
  );

function stubWidth(narrow: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(max-width: 430px)" ? narrow : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

describe("the form's first paint", () => {
  let root: Root | null = null;

  beforeEach(() => {
    stubWidth(false);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    cleanup();
    document.body.innerHTML = "";
    localStorage.clear();
    delete (window as unknown as Record<string, unknown>)[FIRST_PAINT_GLOBAL];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Hydrates the page, failing on any mismatch React reports. */
  function hydrate(container: HTMLElement) {
    const errors: unknown[] = [];
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation((...args) => errors.push(args));
    act(() => {
      root = hydrateRoot(container, <MainCard sponsor={false} />, {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    consoleError.mockRestore();
    expect(errors).toEqual([]);
  }

  it("draws the recent row before hydration, exactly as React renders it", () => {
    store([
      entry("vercel", "next.js", 3),
      entry("fastapi", "fastapi", 2),
      entry("pallets", "flask", 1),
    ]);
    const container = serverPage();
    const card = container.firstElementChild!;
    expect(card).toHaveAttribute("data-recent", "true");
    const row = container.querySelector('[title="vercel/next.js"]')!
      .parentElement!.parentElement!;
    expect(row.textContent).toBe("Recentvercel/next.jsfastapi/fastapi");
    const drawn = row.outerHTML;

    hydrate(container);
    // React took over the drawn row rather than drawing its own, and its
    // script is gone.
    expect(row.isConnected).toBe(true);
    expect(container.querySelector("script")).toBeNull();
    expect(row.outerHTML).toBe(drawn);

    // The same row the form draws when it mounts in the app.
    const app = render(<MainCard sponsor={false} />);
    const appRow = app.container.querySelector('[title="vercel/next.js"]')!
      .parentElement!.parentElement!;
    expect(appRow.outerHTML).toBe(drawn);
  });

  it("draws nothing for fewer than two entries, and hydrates cleanly", () => {
    store([entry("vercel", "next.js")]);
    const container = serverPage();
    expect(container.firstElementChild).not.toHaveAttribute("data-recent");
    expect(hasRecentRow(container)).toBe(false);
    hydrate(container);
    expect(hasRecentRow(container)).toBe(false);
  });

  it("survives storage that is broken or tampered with", () => {
    localStorage.setItem(RECENT_DIAGRAMS_STORAGE_KEY, "{not json");
    const container = serverPage();
    expect(hasRecentRow(container)).toBe(false);
    hydrate(container);
  });

  it("picks the same two entries as the recent list", () => {
    const cases: unknown[] = [
      [
        entry("Vercel", "next.js"),
        entry("a", "."),
        entry("b", ".."),
        { ...entry("c", "d"), lastSuccessfulAt: "x".repeat(65) },
        { ...entry("e", "f"), viewedAt: Number.NaN },
        null,
        "fastapi/fastapi",
        entry("ok", "one"),
        entry("ok", "one"),
        entry("-bad", "x"),
        entry("ok", "two"),
        entry("ok", "three"),
      ],
      [
        entry("<img>", "x"),
        entry("a", "b c"),
        entry("a", "b"),
        entry("c", "d"),
      ],
      { owner: "a", repo: "b" },
    ];
    for (const value of cases) {
      store(value);
      const container = serverPage();
      const drawn = [...container.querySelectorAll("a[title]")]
        .map((chip) => chip.getAttribute("title"))
        .filter((title) => title?.includes("/"));
      const expected = readRecentDiagrams();
      expect(drawn).toEqual(
        expected.length > 1
          ? expected.slice(0, 2).map(({ owner, repo }) => `${owner}/${repo}`)
          : [],
      );
      hydrate(container);
      act(() => root?.unmount());
      root = null;
      document.body.innerHTML = "";
    }
  });

  it("puts the placeholder for the screen in the field before hydration", () => {
    stubWidth(true);
    let container = serverPage();
    expect(container.querySelector("input")).toHaveAttribute(
      "placeholder",
      "owner/repo or URL",
    );
    hydrate(container);
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";

    stubWidth(false);
    container = serverPage();
    const input = container.querySelector("input");
    expect(input).toHaveAttribute("placeholder", "GitHub URL or owner/repo");
    hydrate(container);
    expect(input).toHaveAttribute("placeholder", "GitHub URL or owner/repo");
  });

  it("draws the clear key's icon as lucide renders it", () => {
    store([entry("a", "b"), entry("c", "d")]);
    const container = serverPage();
    const clear = container.querySelector(
      'button[aria-label="Clear recent diagrams"]',
    )!;
    expect(clear.innerHTML).toBe(
      renderToStaticMarkup(<X aria-hidden="true" />),
    );
  });
});
