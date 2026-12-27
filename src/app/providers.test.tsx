import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CSPostHogProvider } from "~/app/providers";

const mocks = vi.hoisted(() => ({
  address: "/browse?q=react",
  captureAnalyticsEvent: vi.fn(),
  migrateLegacyCredentialStorage: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.address.split("?")[0],
  useSearchParams: () => new URLSearchParams(mocks.address.split("?")[1]),
}));
vi.mock("next-themes", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("~/features/credentials/api", () => ({
  migrateLegacyCredentialStorage: mocks.migrateLegacyCredentialStorage,
}));
vi.mock("~/lib/analytics-client", () => ({
  captureAnalyticsEvent: mocks.captureAnalyticsEvent,
}));

describe("CSPostHogProvider credential migration gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.address = "/browse?q=react";
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the app immediately but starts analytics only after migration", async () => {
    let completeMigration!: (complete: boolean) => void;
    mocks.migrateLegacyCredentialStorage.mockReturnValue(
      new Promise<boolean>((resolve) => {
        completeMigration = resolve;
      }),
    );

    render(
      <CSPostHogProvider>
        <main>Application content</main>
      </CSPostHogProvider>,
    );

    expect(screen.getByText("Application content")).toBeInTheDocument();
    expect(mocks.migrateLegacyCredentialStorage).toHaveBeenCalledOnce();
    expect(mocks.captureAnalyticsEvent).not.toHaveBeenCalled();

    completeMigration(true);

    await waitFor(() =>
      expect(mocks.captureAnalyticsEvent).toHaveBeenCalledOnce(),
    );
    expect(mocks.captureAnalyticsEvent).toHaveBeenCalledWith("$pageview", {
      $current_url: "http://localhost:3000/browse?q=react",
    });
  });

  it("keeps analytics disabled after a failed migration", async () => {
    mocks.migrateLegacyCredentialStorage.mockResolvedValue(false);

    render(
      <CSPostHogProvider>
        <main>Application content</main>
      </CSPostHogProvider>,
    );

    expect(screen.getByText("Application content")).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.migrateLegacyCredentialStorage).toHaveBeenCalledOnce(),
    );
    expect(mocks.captureAnalyticsEvent).not.toHaveBeenCalled();
  });
});

describe("page views", () => {
  let view: ReturnType<typeof render>;
  const show = (address: string) => {
    mocks.address = address;
    view.rerender(<CSPostHogProvider>{null}</CSPostHogProvider>);
  };
  /** Types `text` one letter at a time, `gap` ms apart, on `address`. */
  const type = (text: string, gap = 150, address = "/browse?q=") => {
    for (let length = 1; length <= text.length; length++) {
      show(address + encodeURIComponent(text.slice(0, length)));
      act(() => vi.advanceTimersByTime(gap));
    }
  };
  const rest = () => act(() => vi.advanceTimersByTime(2_000));
  const counted = () =>
    mocks.captureAnalyticsEvent.mock.calls.map(([name, properties]) => {
      expect(name).toBe("$pageview");
      return properties.$current_url.replace("http://localhost:3000", "");
    });
  const open = async (address: string) => {
    mocks.address = address;
    view = render(<CSPostHogProvider>{null}</CSPostHogProvider>);
    await act(async () => undefined);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.migrateLegacyCredentialStorage.mockResolvedValue(true);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each(["/browse", "/videos"])(
    "counts opening %s and the search settled on, not each letter",
    async (page) => {
      await open(page);
      type("next.js framework", 150, `${page}?q=`);
      rest();
      expect(counted()).toEqual([page, `${page}?q=next.js+framework`]);
      type("vue", 150, `${page}?q=`);
      rest();
      expect(counted().slice(2)).toEqual([`${page}?q=vue`]);
    },
  );

  it("counts going from one search page to the other at once", async () => {
    await open("/browse?q=react");
    show("/videos?q=vue");
    show("/browse");
    expect(counted()).toEqual(["/browse?q=react", "/videos?q=vue", "/browse"]);
  });

  it("counts a shared search at once", async () => {
    await open("/browse?q=react");
    expect(counted()).toEqual(["/browse?q=react"]);
  });

  it("counts no search that was emptied, left at once, or typed back to", async () => {
    await open("/browse?q=react");
    show("/browse?q=reac");
    show("/browse?q=react");
    rest();
    show("/browse");
    rest();
    type("vue");
    show("/vuejs/core");
    rest();
    expect(counted()).toEqual(["/browse?q=react", "/vuejs/core"]);
  });

  it("counts paging, sorting and filters at once, during a search too", async () => {
    await open("/browse");
    const steps = [
      "/browse?page=2",
      "/browse?sort=stars_desc",
      "/browse?sort=stars_desc&minStars=100",
    ];
    steps.forEach(show);
    type("vue", 150, "/browse?sort=stars_desc&q=");
    rest();
    show("/browse?q=vue&sort=stars_desc&page=2");
    show("/browse?q=vue&sort=recent_desc");
    expect(counted()).toEqual([
      "/browse",
      ...steps,
      "/browse?sort=stars_desc&q=vue",
      "/browse?q=vue&sort=stars_desc&page=2",
      "/browse?q=vue&sort=recent_desc",
    ]);
  });

  it("counts every address on other pages as it changes", async () => {
    const steps = ["/reels/a/b", "/reels/c/d", "/a/b?q=x", "/a/b?q=y", "/"];
    await open("/reels");
    steps.forEach(show);
    expect(counted()).toEqual(["/reels", ...steps]);
  });
});
