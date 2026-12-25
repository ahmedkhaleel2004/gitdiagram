import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pageCards, VideoCatalog } from "~/components/explainer/video-catalog";
import { pickMoreVideos } from "~/components/explainer/more-videos";
import {
  looksBlankFromRgba,
  teaserText,
} from "~/components/explainer/video-grid";
import {
  getBrowsePageFromPreparedIndex,
  prepareBrowseIndex,
} from "~/features/browse/catalog";
import {
  VIDEO_PAGE_SIZE,
  type VideoCard,
  type VideoPage,
} from "~/features/explainer/catalog-types";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

function card(
  owner: string,
  repo: string,
  stars: number,
  createdAt: string,
): VideoCard {
  return {
    owner,
    repo,
    title: `${owner}/${repo}`,
    opening: "",
    durationSeconds: 60,
    stars,
    language: "TypeScript",
    createdAt,
  };
}

const cards = [
  card("vercel", "next.js", 130_000, "2026-09-20T12:00:00.000Z"),
  card("acme", "tiny", 5, "2026-09-24T12:00:00.000Z"),
  card("vercel", "swr", 32_000, "2026-09-22T12:00:00.000Z"),
];

/** The server's answer for a query over these cards (see getVideoPage). */
function pageOf(all: VideoCard[], params: URLSearchParams): VideoPage {
  const { items, ...page } = getBrowsePageFromPreparedIndex(
    prepareBrowseIndex(
      all.map((each) => ({
        username: each.owner,
        repo: each.repo,
        lastSuccessfulAt: each.createdAt,
        stargazerCount: each.stars,
        card: each,
      })),
    ),
    {
      q: params.get("q"),
      sort: params.get("sort"),
      minStars: params.get("minStars"),
      page: params.get("page"),
    },
    VIDEO_PAGE_SIZE,
  );
  return { ...page, cards: items.map((item) => item.card) };
}

/** A gallery API over these cards; records the queries it was asked. */
function serve(all: VideoCard[]) {
  const fetchMock = vi.fn(async (url: string) => {
    const params = new URL(url, "https://gitdiagram.com").searchParams;
    return Response.json(pageOf(all, params));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const first = (all: VideoCard[]) => pageOf(all, new URLSearchParams());

function shownRepos() {
  return screen.getAllByRole("link").map((link) => link.getAttribute("href"));
}

describe("VideoCatalog", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/videos");
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the first page it was given, by relevance, without asking again", () => {
    const fetchMock = serve(cards);
    render(<VideoCatalog initial={first(cards)} />);

    expect(shownRepos()).toEqual([
      "/vercel/swr/video",
      "/acme/tiny/video",
      "/vercel/next.js/video",
    ]);
    expect(document.body.textContent).toMatch(/1–3 of 3 videos/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("searches, sorts and filters on the server, and keeps the URL in sync", async () => {
    const fetchMock = serve(cards);
    render(<VideoCatalog initial={first(cards)} />);

    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "recent_desc" },
    });
    await waitFor(() =>
      expect(shownRepos()).toEqual([
        "/acme/tiny/video",
        "/vercel/swr/video",
        "/vercel/next.js/video",
      ]),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/video/catalog?sort=recent_desc",
      expect.objectContaining({ credentials: "omit" }),
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Minimum Stars" }), {
      target: { value: "1000" },
    });
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "SWR" },
    });
    await waitFor(() => expect(shownRepos()).toEqual(["/vercel/swr/video"]));
    expect(window.location.search).toBe(
      "?q=SWR&sort=recent_desc&minStars=1000",
    );

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "nothing" },
    });
    expect(
      await screen.findByText("No videos match these filters"),
    ).toBeTruthy();
  });

  it("restores the query from the URL and pages through results", async () => {
    const many = Array.from({ length: VIDEO_PAGE_SIZE + 2 }, (_, index) =>
      card(
        "owner",
        `repo-${String(index).padStart(2, "0")}`,
        index,
        "2026-09-24T12:00:00.000Z",
      ),
    );
    serve(many);
    window.history.replaceState(null, "", "/videos?sort=name_asc");
    render(<VideoCatalog initial={first(many)} />);

    await waitFor(() => expect(shownRepos()[0]).toBe("/owner/repo-00/video"));
    expect(shownRepos()).toHaveLength(VIDEO_PAGE_SIZE);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(shownRepos()).toEqual([
        "/owner/repo-24/video",
        "/owner/repo-25/video",
      ]),
    );
    expect(window.location.search).toBe("?sort=name_asc&page=2");
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
  });

  it("clears the search when a link opens /videos again", async () => {
    serve(cards);
    const at = (search: string) => (
      <SearchParamsContext.Provider value={new URLSearchParams(search)}>
        <VideoCatalog initial={first(cards)} />
      </SearchParamsContext.Provider>
    );
    const { rerender } = render(at(""));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "swr" },
    });
    rerender(at("q=swr"));
    await waitFor(() => expect(shownRepos()).toEqual(["/vercel/swr/video"]));

    window.history.pushState(null, "", "/videos");
    rerender(at(""));
    await waitFor(() => expect(shownRepos()).toHaveLength(3));
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "");
  });

  it("does not ask twice for a page it already has", async () => {
    const fetchMock = serve(cards);
    render(<VideoCatalog initial={first(cards)} />);
    const sort = screen.getByRole("combobox", { name: "Sort" });
    fireEvent.change(sort, { target: { value: "recent_desc" } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.change(sort, { target: { value: "stars_desc" } });
    fireEvent.change(sort, { target: { value: "recent_desc" } });
    await waitFor(() => expect(shownRepos()[0]).toBe("/acme/tiny/video"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says so when a page cannot be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 503 })),
    );
    render(<VideoCatalog initial={first(cards)} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "recent_desc" },
    });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("The videos could not be loaded")).toBeTruthy();
  });

  it("invites the first video when there are none", () => {
    render(<VideoCatalog initial={first([])} />);
    expect(screen.getByText(/No videos yet/)).toBeTruthy();
  });
});

describe("video teasers", () => {
  it("never end on a dangling comma or clause", () => {
    expect(
      teaserText("You need weather data for a side project tonight,"),
    ).toBe("You need weather data for a side project tonight…");
    expect(
      teaserText("Every interface has the same headache: the data changes,  "),
    ).toBe("Every interface has the same headache: the data changes…");
    expect(
      teaserText("Most AI agents forget you the moment the chat closes."),
    ).toBe("Most AI agents forget you the moment the chat closes.");
    expect(teaserText("Is this the one?")).toBe("Is this the one?");
    expect(teaserText("A list of tools —")).toBe("A list of tools…");
  });

  it("keeps exact floating-point blank-still luma threshold without rounding 40.288 down to 40", () => {
    // 100 pixels: 99 black (luma 0 -> median paper = 0) and 1 pixel with
    // exact luma 0.299*48 + 0.587*37 + 0.114*37 = 40.289 (> 40, but Math.round = 40).
    // 1 / 100 = 0.01 >= BLANK_INK_SHARE (0.006), so the still is NOT blank.
    const aboveThreshold = new Uint8ClampedArray(100 * 4);
    aboveThreshold[0] = 48;
    aboveThreshold[1] = 37;
    aboveThreshold[2] = 37;
    aboveThreshold[3] = 255;
    expect(looksBlankFromRgba(aboveThreshold)).toBe(false);

    // Exact luma 40.000 (r=40, g=40, b=40) is NOT > 40, so the still IS blank.
    const atThreshold = new Uint8ClampedArray(100 * 4);
    atThreshold[0] = 40;
    atThreshold[1] = 40;
    atThreshold[2] = 40;
    atThreshold[3] = 255;
    expect(looksBlankFromRgba(atThreshold)).toBe(true);
  });
});

describe("a gallery page's cards", () => {
  const named = (owner: string, repo: string, stars: number) =>
    card(owner, repo, stars, "2026-09-24T12:00:00.000Z");
  const keys = (items: Array<{ item: VideoCard }>) =>
    items.map(({ item }) => `${item.owner}/${item.repo}`);

  it("shows one card per repository, under its current name once known", () => {
    const shown = pageCards({
      current: [
        named("react", "react", 250_828),
        named("facebook", "react", 250_741),
        named("vercel", "next.js", 130_000),
      ],
      isOldName: (each) => each.owner === "facebook",
      featuredOnly: false,
      pageSize: 3,
    });
    expect(keys(shown)).toEqual(["react/react", "vercel/next.js"]);
    expect(shown[0]?.formerly).toEqual({ username: "facebook", repo: "react" });
  });

  it("keeps tools never featured off the default first page and fills from the next", () => {
    const shown = pageCards({
      current: [
        named("massgravel", "microsoft-activation-scripts", 192_000),
        named("vercel", "next.js", 130_000),
      ],
      next: [named("vercel", "swr", 32_000), named("acme", "tiny", 5)],
      isOldName: () => undefined,
      featuredOnly: true,
      pageSize: 2,
    });
    expect(keys(shown)).toEqual(["vercel/next.js", "vercel/swr"]);
  });

  it("does not show again what the previous page borrowed", () => {
    const shown = pageCards({
      previous: [
        named("massgravel", "microsoft-activation-scripts", 192_000),
        named("vercel", "next.js", 130_000),
      ],
      current: [named("vercel", "swr", 32_000), named("acme", "tiny", 5)],
      isOldName: () => undefined,
      featuredOnly: false,
      previousFeaturedOnly: true,
      pageSize: 2,
    });
    expect(keys(shown)).toEqual(["acme/tiny"]);
  });
});

describe("more videos", () => {
  const named = (
    owner: string,
    repo: string,
    stars: number,
    language = "TypeScript",
  ) => ({
    ...card(owner, repo, stars, "2026-09-24T12:00:00.000Z"),
    language,
  });

  it("picks the same language first, never this one by either name, never a tool left out", () => {
    const current = named("react", "react", 250_828, "JavaScript");
    const picked = pickMoreVideos(
      [
        named("react", "react", 250_828, "JavaScript"),
        named("facebook", "react", 250_741, "JavaScript"),
        named(
          "massgravel",
          "microsoft-activation-scripts",
          192_000,
          "Batchfile",
        ),
        named("vercel", "next.js", 130_000),
        named("expressjs", "express", 60_000, "JavaScript"),
        named("vercel", "swr", 32_000),
      ],
      current,
    );
    expect(picked.map((each) => `${each.owner}/${each.repo}`)).toEqual([
      "expressjs/express",
      "vercel/next.js",
      "vercel/swr",
    ]);
  });
});
