import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { BrowseCatalog } from "~/components/browse-catalog";
import { clearDiagramPreviewCacheForTest } from "~/components/browse-catalog-shared";
import type {
  BrowseIndexEntry,
  BrowsePageResult,
} from "~/features/browse/catalog";
import { clearBrowsePageCacheForTest } from "~/features/browse/index-client";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
    // Next-only props such as prefetch are not valid DOM attributes.
    prefetch: _prefetch,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
    prefetch?: boolean | null;
  }) => (
    <a href={href} className={className} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("~/components/browse-diagram-preview", () => ({
  BrowseDiagramPreview: ({
    repoLabel,
    status,
  }: {
    repoLabel: string;
    status: string;
  }) => (
    <div data-testid="mermaid-preview" data-status={status}>
      {repoLabel}
    </div>
  ),
  preloadCarvedPreview: () => {},
  carvePreviewAhead: async () => true,
  previewDrawsAtOnce: () => false,
}));

/** A repository name as a listing shows it: owner and name on one line. */
const repoName = (name: string) => (_: string, element: Element | null) =>
  element?.hasAttribute("data-repo-name") === true &&
  element.textContent === name;

vi.mock("~/components/mermaid-diagram", () => ({
  default: () => null,
}));

function createBrowseResult(
  items: BrowseIndexEntry[],
  overrides: Partial<BrowsePageResult> = {},
): BrowsePageResult {
  return {
    items,
    total: overrides.total ?? items.length,
    page: overrides.page ?? 1,
    pageSize: overrides.pageSize ?? 20,
    totalPages: overrides.totalPages ?? 1,
    sort: overrides.sort ?? "recent_desc",
    q: overrides.q ?? "",
    minStars: overrides.minStars ?? 0,
  };
}

function createEntry(
  repo: string,
  overrides: Partial<BrowseIndexEntry> = {},
): BrowseIndexEntry {
  return {
    username: overrides.username ?? "vercel",
    repo,
    lastSuccessfulAt: overrides.lastSuccessfulAt ?? "2026-03-29T12:00:00.000Z",
    stargazerCount: overrides.stargazerCount ?? 130000,
  };
}

describe("BrowseCatalog", () => {
  // The hover preview's code loads ahead of the first hover (readyLazy): in
  // a busy test run that import can outlast the fake timers below.
  beforeAll(async () => {
    await import("~/components/browse-diagram-preview");
  });

  let fetchSpy: ReturnType<typeof vi.spyOn> | undefined;
  let previewFetches = 0;
  let previewRequestInits: Array<RequestInit | undefined> = [];
  /**
   * The preview API's next answers' statuses (200 once they run out); 0 is
   * an answer whose connection drops in the middle of its body.
   */
  let previewStatuses: number[] = [];

  const createMatchMediaResult = (matches: boolean): MediaQueryList =>
    ({
      addEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      matches,
      media: "",
      onchange: null,
      removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList;

  function mockFetch(
    resolveBrowseResult: (
      url: URL,
    ) => BrowsePageResult | null | Promise<BrowsePageResult | null>,
  ) {
    fetchSpy = vi.spyOn(global, "fetch").mockImplementation((input, init) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof Request
            ? input.url
            : String(input);
      const url = new URL(rawUrl, "https://gitdiagram.com");

      if (url.pathname === "/api/diagram-preview") {
        previewFetches += 1;
        previewRequestInits.push(init);
        const status = previewStatuses.shift() ?? 200;
        if (status === 0)
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start: (body) => body.error(new TypeError("network error")),
              }),
            ),
          );
        return Promise.resolve(
          status === 200
            ? new Response(JSON.stringify({ diagram: "flowchart TD\nA-->B" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              })
            : new Response("Too Many Requests", { status }),
        );
      }

      return Promise.resolve(resolveBrowseResult(url)).then(
        (result) =>
          new Response(result ? JSON.stringify(result) : "", {
            status: result ? 200 : 404,
            headers: { "Content-Type": "application/json" },
          }),
      );
    });
  }

  function createDeferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((promiseResolve) => {
      resolve = promiseResolve;
    });

    return { promise, resolve };
  }

  async function flushPromises() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  afterEach(() => {
    cleanup();
    clearBrowsePageCacheForTest();
    clearDiagramPreviewCacheForTest();
    fetchSpy?.mockRestore();
    previewFetches = 0;
    previewRequestInits = [];
    previewStatuses = [];
    vi.useRealTimers();
  });

  beforeEach(() => {
    window.history.replaceState(null, "", "/browse");
    window.scrollTo = vi.fn();
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(false));
  });

  it("lists a search's best matches first until a sort is picked", async () => {
    const requests: URL[] = [];
    mockFetch((url) => {
      requests.push(url);
      const q = url.searchParams.get("q") ?? "";
      const sort = (url.searchParams.get("sort") ?? "relevance") as
        "recent_desc" | "stars_desc" | "relevance";
      return createBrowseResult(
        q
          ? [
              createEntry("react-native", { username: "facebook" }),
              createEntry("react", { username: "facebook" }),
            ]
          : [createEntry("next.js")],
        { q, sort },
      );
    });

    render(<BrowseCatalog initialQuery={{}} />);
    expect(
      await screen.findByText(repoName("vercel/next.js")),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("Relevance")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "react" },
    });
    expect(
      await screen.findByText(repoName("facebook/react")),
    ).toBeInTheDocument();
    // The default order (relevance) goes unwritten to the server too.
    expect(requests.at(-1)?.searchParams.get("sort")).toBeNull();
    // The address stays the plain search, so it opens the same way.
    expect(window.location.search).toBe("?q=react");
    expect(screen.getByDisplayValue("Best match")).toBeInTheDocument();
    // The exact name leads, ahead of more-starred near matches.
    const names = screen
      .getAllByText(
        (_, element) => element?.hasAttribute("data-repo-name") ?? false,
      )
      .map((element) => element.textContent);
    expect(names).toEqual(["facebook/react", "facebook/react-native"]);

    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "recent_desc" },
    });
    await waitFor(() =>
      expect(window.location.search).toBe("?q=react&sort=recent_desc"),
    );
  });

  it("lists by relevance, with Most stars and Newest one tap away", async () => {
    const requests: URL[] = [];
    mockFetch((url) => {
      requests.push(url);
      const sort = (url.searchParams.get("sort") ?? "relevance") as
        "recent_desc" | "stars_desc" | "relevance";
      return createBrowseResult([createEntry("next.js")], { sort });
    });

    render(<BrowseCatalog initialQuery={{}} />);
    await screen.findByText(repoName("vercel/next.js"));
    expect(requests.at(-1)?.searchParams.get("sort")).toBeNull();
    const switchGroup = screen.getByRole("group", { name: "Order" });
    expect(
      within(switchGroup).getByRole("button", { name: "Relevance" }),
    ).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(
      within(switchGroup).getByRole("button", { name: "Newest" }),
    );
    await waitFor(() =>
      expect(window.location.search).toBe("?sort=recent_desc"),
    );
    expect(requests.at(-1)?.searchParams.get("sort")).toBe("recent_desc");

    fireEvent.click(
      within(switchGroup).getByRole("button", { name: "Most stars" }),
    );
    await waitFor(() =>
      expect(window.location.search).toBe("?sort=stars_desc"),
    );

    fireEvent.click(
      within(switchGroup).getByRole("button", { name: "Relevance" }),
    );
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("opens a shared ?sort=newest address in the newest order", async () => {
    window.history.replaceState(null, "", "/browse?sort=newest");
    const requests: URL[] = [];
    mockFetch((url) => {
      requests.push(url);
      return createBrowseResult([createEntry("next.js")], {
        sort: "recent_desc",
      });
    });

    render(<BrowseCatalog initialQuery={{ sort: "newest" }} />);
    await screen.findByText(repoName("vercel/next.js"));
    expect(requests.at(-1)?.searchParams.get("sort")).toBe("recent_desc");
    expect(screen.getByDisplayValue("Newest")).toBeInTheDocument();
  });

  it("renders server-provided results without a hydration fetch", async () => {
    const initialResult = createBrowseResult([createEntry("next.js")]);
    mockFetch(() => initialResult);

    render(<BrowseCatalog initialQuery={{}} initialResult={initialResult} />);

    expect(screen.getByText(repoName("vercel/next.js"))).toBeInTheDocument();
    await flushPromises();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("debounces rapid search input into one catalog request", async () => {
    const initialResult = createBrowseResult([createEntry("next.js")]);
    const acmeResult = createBrowseResult([
      createEntry("demo", { username: "acme" }),
    ]);
    mockFetch(() => acmeResult);
    vi.useFakeTimers();

    render(<BrowseCatalog initialQuery={{}} initialResult={initialResult} />);

    const searchbox = screen.getByRole("searchbox");
    fireEvent.change(searchbox, { target: { value: "a" } });
    fireEvent.change(searchbox, { target: { value: "ac" } });
    fireEvent.change(searchbox, { target: { value: "acme" } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(149);
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flushPromises();

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(screen.getByText(repoName("acme/demo"))).toBeInTheDocument();
  });

  it("shows the updating indicator only after search results stay pending for five seconds", async () => {
    const slowResult = createDeferred<BrowsePageResult | null>();

    mockFetch((url) => {
      const q = url.searchParams.get("q") ?? "";

      if (q === "slow") {
        return slowResult.promise;
      }

      return createBrowseResult([createEntry("next.js")], { q });
    });

    render(<BrowseCatalog initialQuery={{}} />);

    expect(
      await screen.findByText(repoName("vercel/next.js")),
    ).toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "slow" },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999);
    });

    expect(screen.queryByText("Updating results...")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(screen.getByText("Updating results...")).toBeInTheDocument();

    slowResult.resolve(
      createBrowseResult([createEntry("slow-repo")], { q: "slow" }),
    );
    await flushPromises();

    expect(screen.getByText(repoName("vercel/slow-repo"))).toBeInTheDocument();
    expect(screen.queryByText("Updating results...")).not.toBeInTheDocument();
  });

  it("keeps the search controls on a failed read and retries it", async () => {
    let failing = true;
    mockFetch(() => {
      if (failing) throw new TypeError("Failed to fetch");
      return createBrowseResult([createEntry("next.js")]);
    });

    render(<BrowseCatalog initialQuery={{}} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Browse index unavailable");
    expect(alert).toHaveTextContent("Failed to fetch");
    expect(screen.getByRole("searchbox")).toBeInTheDocument();

    failing = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByText(repoName("vercel/next.js")),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("retries the same search immediately when the index returns 404", async () => {
    const requests: string[] = [];
    mockFetch((url) => {
      requests.push(url.search);
      if (requests.length === 1) return null;
      return createBrowseResult([createEntry("next.js")], {
        q: "next",
        minStars: 100,
      });
    });
    window.history.replaceState(null, "", "/browse?q=next&minStars=100");
    render(<BrowseCatalog initialQuery={{ q: "next", minStars: 100 }} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("unavailable in storage");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByText(repoName("vercel/next.js")),
    ).toBeInTheDocument();
    expect(requests).toEqual(["?q=next&minStars=100", "?q=next&minStars=100"]);
    expect(screen.getByRole("searchbox")).toHaveValue("next");
  });

  it("renders an empty state when no browse results match", async () => {
    mockFetch(() => createBrowseResult([], { total: 0 }));

    render(<BrowseCatalog initialQuery={{}} />);

    expect(
      await screen.findByText("No diagrams match these filters"),
    ).toBeInTheDocument();
  });

  it("offers to make the diagram when a search for one repository finds none", async () => {
    mockFetch((url) =>
      createBrowseResult([], { total: 0, q: url.searchParams.get("q") ?? "" }),
    );
    window.history.replaceState(null, "", "/browse?q=acme/rocket");

    render(<BrowseCatalog initialQuery={{ q: "acme/rocket" }} />);

    const link = await screen.findByRole("link", {
      name: "Make a diagram for acme/rocket",
    });
    // A link to its page: nothing starts until the visitor acts there.
    expect(link.getAttribute("href")).toBe("/acme/rocket");
  });

  it("folds an old name into the repository's current listing", async () => {
    mockFetch(() =>
      createBrowseResult([
        {
          ...createEntry("fastapi", {
            username: "tiangolo",
            stargazerCount: 105_341,
          }),
          renamed: true,
        },
        createEntry("fastapi", {
          username: "fastapi",
          stargazerCount: 102_536,
        }),
      ]),
    );

    render(<BrowseCatalog initialQuery={{}} />);

    expect(
      await screen.findByText(repoName("fastapi/fastapi")),
    ).toBeInTheDocument();
    expect(screen.getByText("formerly tiangolo/fastapi")).toBeInTheDocument();
    expect(
      screen.queryByText(repoName("tiangolo/fastapi")),
    ).not.toBeInTheDocument();
  });

  it("uses server pagination and preserves filters in the URL", async () => {
    mockFetch((url) => {
      const page = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
      return createBrowseResult([createEntry(`repo-${page === 1 ? 1 : 21}`)], {
        page,
        total: 60,
        totalPages: 3,
        q: "vercel",
        sort: "stars_desc",
        minStars: 100,
      });
    });
    window.history.replaceState(
      null,
      "",
      "/browse?q=vercel&sort=stars_desc&minStars=100&page=2",
    );

    render(
      <BrowseCatalog
        initialQuery={{
          q: "vercel",
          sort: "stars_desc",
          minStars: 100,
          page: "2",
        }}
      />,
    );

    expect(await screen.findByText("Page 2 of 3")).toBeInTheDocument();
    // Previous and Next are links crawlers can follow, with the filters kept.
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/browse?q=vercel&sort=stars_desc&minStars=100&page=3",
    );
    fireEvent.click(screen.getByRole("link", { name: "Previous" }));

    expect(await screen.findByText("Page 1 of 3")).toBeInTheDocument();
    expect(window.location.search).toBe(
      "?q=vercel&sort=stars_desc&minStars=100",
    );
    const firstRow = screen.getByText(repoName("vercel/repo-1")).closest("tr");

    expect(firstRow).not.toBeNull();
    expect(
      within(firstRow!).getByRole("link", { name: "vercel/repo-1" }),
    ).toHaveAttribute("href", "/vercel/repo-1");
    expect(screen.queryByTestId("mermaid-preview")).not.toBeInTheDocument();
    // Paging lands on the new page's first results, not the old page's keys.
    await waitFor(() => {
      expect(document.activeElement?.textContent).toContain("of 60");
    });
  });

  it("opens the plain list from a link after a Back that reloaded the page", async () => {
    mockFetch((url) =>
      createBrowseResult([createEntry("next.js")], {
        q: url.searchParams.get("q") ?? "",
      }),
    );
    const navigation = vi
      .spyOn(window.performance, "getEntriesByType")
      .mockReturnValue([
        { type: "back_forward" } as PerformanceNavigationTiming,
      ]);
    window.history.replaceState(null, "", "/browse?q=vercel");
    const search = render(<BrowseCatalog initialQuery={{ q: "vercel" }} />);
    await screen.findByText(repoName("vercel/next.js"));

    // A listing opens, then the header's Browse link.
    search.unmount();
    window.history.replaceState(null, "", "/browse");
    render(<BrowseCatalog initialQuery={{}} />);
    await screen.findByText(repoName("vercel/next.js"));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(window.location.search).toBe("");
    navigation.mockRestore();
  });

  it("clears the search when a link opens /browse again", async () => {
    mockFetch((url) => {
      const q = url.searchParams.get("q") ?? "";
      return createBrowseResult([createEntry(q || "next.js")], { q });
    });
    // As Next renders it: the catalog stays mounted, only the address's
    // search parameters change.
    const at = (search: string) => (
      <SearchParamsContext.Provider value={new URLSearchParams(search)}>
        <BrowseCatalog initialQuery={{}} />
      </SearchParamsContext.Provider>
    );
    const { rerender } = render(at(""));
    await screen.findByText(repoName("vercel/next.js"));
    const field = screen.getByRole("searchbox");
    fireEvent.change(field, { target: { value: "react " } });
    rerender(at("q=react"));
    await screen.findByText(repoName("vercel/react"));
    // The catalog's own address change leaves what was typed alone.
    expect(field).toHaveValue("react ");

    window.history.pushState(null, "", "/browse");
    rerender(at(""));
    expect(
      await screen.findByText(repoName("vercel/next.js")),
    ).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(window.location.search).toBe("");
  });

  it("keeps a search being typed in focus when the first results arrive", async () => {
    const first = createDeferred<BrowsePageResult | null>();
    mockFetch(() => first.promise);
    render(<BrowseCatalog initialQuery={{}} />);
    const field = screen.getByRole("searchbox");
    field.focus();
    first.resolve(createBrowseResult([createEntry("next.js")]));
    await screen.findByText(repoName("vercel/next.js"));
    expect(screen.getByRole("searchbox")).toBe(field);
    expect(field).toHaveFocus();
  });

  it("leaves focus in a search typed while the next page is on its way", async () => {
    const nextPage = createDeferred<BrowsePageResult | null>();
    mockFetch((url) =>
      url.searchParams.get("page") === "2"
        ? nextPage.promise
        : createBrowseResult([createEntry("react")], { q: "react" }),
    );
    render(
      <BrowseCatalog
        initialQuery={{}}
        initialResult={createBrowseResult([createEntry("next.js")], {
          total: 40,
          totalPages: 2,
        })}
      />,
    );
    fireEvent.click(screen.getByRole("link", { name: "Next" }));
    const field = screen.getByRole("searchbox");
    field.focus();
    fireEvent.change(field, { target: { value: "react" } });
    await screen.findByText(repoName("vercel/react"));
    expect(field).toHaveFocus();
  });

  it("prefers the live URL page over stale initial query state on mount", async () => {
    window.history.replaceState(
      null,
      "",
      "/browse?q=vercel&sort=stars_desc&minStars=100&page=2",
    );
    mockFetch((url) =>
      createBrowseResult([createEntry("repo-21")], {
        page: Number(url.searchParams.get("page") ?? "1"),
        total: 40,
        totalPages: 2,
        q: "vercel",
        sort: "stars_desc",
        minStars: 100,
      }),
    );

    render(
      <BrowseCatalog
        initialQuery={{
          q: "vercel",
          sort: "stars_desc",
          minStars: 100,
          page: "1",
        }}
      />,
    );

    expect(await screen.findByText("Page 2 of 2")).toBeInTheDocument();
  });

  it("opens a desktop hover preview for a row and reuses cached data", async () => {
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() => createBrowseResult([createEntry("next.js")]));

    render(<BrowseCatalog initialQuery={{}} />);

    const repoRow = (
      await screen.findByText(repoName("vercel/next.js"))
    ).closest("tr");

    expect(repoRow).not.toBeNull();
    vi.useFakeTimers();

    await act(async () => {
      fireEvent.mouseEnter(repoRow!);
      // The preview waits ~150 ms of hover intent; leave headroom for a busy run.
      await vi.advanceTimersByTimeAsync(600);
    });
    await Promise.resolve();

    expect(previewFetches).toBe(1);
    expect(screen.getByTestId("mermaid-preview")).toHaveTextContent(
      "vercel/next.js",
    );
    expect(previewRequestInits[0]).toEqual(
      expect.objectContaining({ credentials: "omit", method: "GET" }),
    );

    // Leaving the row for anywhere but another row closes it.
    act(() => {
      fireEvent.mouseLeave(repoRow!);
      vi.advanceTimersByTime(0);
    });
    expect(screen.queryByTestId("mermaid-preview")).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.mouseEnter(repoRow!);
      // The preview waits ~150 ms of hover intent; leave headroom for a busy run.
      await vi.advanceTimersByTimeAsync(600);
    });
    await Promise.resolve();

    expect(previewFetches).toBe(1);
  });

  it("hands the open card to the next row instead of closing it", async () => {
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() =>
      createBrowseResult([createEntry("next.js"), createEntry("swr")]),
    );
    render(<BrowseCatalog initialQuery={{}} />);
    const first = (await screen.findByText(repoName("vercel/next.js"))).closest(
      "tr",
    )!;
    const second = screen.getByText(repoName("vercel/swr")).closest("tr")!;
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(first);
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByTestId("mermaid-preview")).toHaveTextContent(
      "vercel/next.js",
    );

    // Straight onto the next row: the card stays until that row's opens.
    act(() => {
      fireEvent.mouseLeave(first);
      fireEvent.mouseEnter(second);
      vi.advanceTimersByTime(0);
    });
    expect(screen.getByTestId("mermaid-preview")).toHaveTextContent(
      "vercel/next.js",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByTestId("mermaid-preview")).toHaveTextContent(
      "vercel/swr",
    );
  });

  it("tries a preview again after a passing failure, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() => createBrowseResult([createEntry("next.js")]));
    // Fetched ahead (refused), then again as the card opens (refused).
    previewStatuses = [429, 429];
    render(<BrowseCatalog initialQuery={{}} />);
    const row = (await screen.findByText(repoName("vercel/next.js"))).closest(
      "tr",
    )!;
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(row);
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "No preview of vercel/next.js: the preview API answered 429",
      ),
    );
    expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
      "data-status",
      "loading",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(previewFetches).toBe(3);
    expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
      "data-status",
      "ready",
    );
    warn.mockRestore();
  });

  it("tries a preview again when its answer breaks off", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() => createBrowseResult([createEntry("next.js")]));
    // Fetched ahead, then again as the card opens.
    previewStatuses = [0, 0];
    render(<BrowseCatalog initialQuery={{}} />);
    const row = (await screen.findByText(repoName("vercel/next.js"))).closest(
      "tr",
    )!;
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(row);
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
      "data-status",
      "loading",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
      "data-status",
      "ready",
    );
    warn.mockRestore();
  });

  it("still tries again after the pointer slips to another row and back", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() =>
      createBrowseResult([createEntry("next.js"), createEntry("swr")]),
    );
    previewStatuses = [429, 429];
    render(<BrowseCatalog initialQuery={{}} />);
    const first = (await screen.findByText(repoName("vercel/next.js"))).closest(
      "tr",
    )!;
    const second = screen.getByText(repoName("vercel/swr")).closest("tr")!;
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(first);
      await vi.advanceTimersByTimeAsync(600);
    });
    await act(async () => {
      fireEvent.mouseLeave(first);
      fireEvent.mouseEnter(second);
      await vi.advanceTimersByTimeAsync(20);
      fireEvent.mouseLeave(second);
      fireEvent.mouseEnter(first);
      await vi.advanceTimersByTimeAsync(2000);
    });
    const preview = screen.getByTestId("mermaid-preview");
    expect(preview).toHaveTextContent("vercel/next.js");
    expect(preview).toHaveAttribute("data-status", "ready");
    warn.mockRestore();
  });

  it("gives up on a preview that has no diagram, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() => createBrowseResult([createEntry("next.js")]));
    previewStatuses = [404];
    render(<BrowseCatalog initialQuery={{}} />);
    const row = (await screen.findByText(repoName("vercel/next.js"))).closest(
      "tr",
    )!;
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(row);
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(previewFetches).toBe(1);
    expect(screen.getByTestId("mermaid-preview")).toHaveAttribute(
      "data-status",
      "error",
    );
    expect(warn).toHaveBeenCalledWith(
      "[gitdiagram] No preview of vercel/next.js: no diagram (404).",
    );
    warn.mockRestore();
  });

  it("brings the preview back on the row under the pointer after a scroll", async () => {
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() => createBrowseResult([createEntry("next.js")]));
    render(<BrowseCatalog initialQuery={{}} />);
    const row = (await screen.findByText(repoName("vercel/next.js"))).closest(
      "tr",
    )!;
    // jsdom keeps no hover state: the pointer rests on this row.
    const matches = row.matches.bind(row);
    Object.defineProperty(row, "matches", {
      value: (selector: string) => selector === ":hover" || matches(selector),
    });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(row);
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByTestId("mermaid-preview")).toBeInTheDocument();

    // The rows move under the card: it goes away while they do...
    act(() => {
      fireEvent.scroll(document);
    });
    expect(screen.queryByTestId("mermaid-preview")).not.toBeInTheDocument();
    // ...and comes back, with no new mouseenter, once they settle.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(screen.getByTestId("mermaid-preview")).toHaveTextContent(
      "vercel/next.js",
    );
  });

  it("ignores scrolling inside something that holds no rows", async () => {
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() => createBrowseResult([createEntry("next.js")]));
    render(<BrowseCatalog initialQuery={{}} />);
    const row = (await screen.findByText(repoName("vercel/next.js"))).closest(
      "tr",
    )!;
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(row);
      await vi.advanceTimersByTimeAsync(600);
    });
    act(() => {
      fireEvent.scroll(screen.getByRole("searchbox"));
    });
    expect(screen.getByTestId("mermaid-preview")).toBeInTheDocument();
  });

  it("closes the hover preview when the search field takes focus", async () => {
    window.matchMedia = vi
      .fn()
      .mockImplementation(() => createMatchMediaResult(true));
    mockFetch(() => createBrowseResult([createEntry("next.js")]));

    render(<BrowseCatalog initialQuery={{}} />);

    const repoRow = (
      await screen.findByText(repoName("vercel/next.js"))
    ).closest("tr");
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.mouseEnter(repoRow!);
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(screen.getByTestId("mermaid-preview")).toBeInTheDocument();

    act(() => {
      screen.getByRole("searchbox").focus();
    });
    expect(screen.queryByTestId("mermaid-preview")).not.toBeInTheDocument();
  });

  it("links the repository name to its diagram, with GitHub as a small second link", async () => {
    mockFetch(() => createBrowseResult([createEntry("next.js")]));

    render(<BrowseCatalog initialQuery={{}} />);

    const repoRow = (
      await screen.findByText(repoName("vercel/next.js"))
    ).closest("tr");

    expect(repoRow).not.toBeNull();
    expect(
      within(repoRow!).getByRole("link", { name: "vercel/next.js" }),
    ).toHaveAttribute("href", "/vercel/next.js");
    expect(
      within(repoRow!).getByRole("link", { name: "vercel/next.js on GitHub" }),
    ).toHaveAttribute("href", "https://github.com/vercel/next.js");
  });
});
