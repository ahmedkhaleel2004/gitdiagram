import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReelsFeed } from "~/components/explainer/reels/reels-feed";
import type * as Reels from "~/features/explainer/reels";
import {
  VIDEO_PAGE_SIZE,
  type VideoCard,
  type VideoPage,
} from "~/features/explainer/catalog-types";

const output = vi.hoisted(() => ({
  context: {
    resume: vi.fn(() => Promise.resolve()),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    state: "suspended",
    currentTime: 3,
  },
  destination: { gain: { setTargetAtTime: vi.fn() } },
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("~/features/explainer/reels", async (original) => ({
  ...(await original<typeof Reels>()),
  // No stage in these tests: every video reads as missing.
  loadReelVideo: vi.fn(() => Promise.resolve(null)),
  reelOutput: () => output,
}));

const card = (owner: string, repo: string): VideoCard => ({
  owner,
  repo,
  title: `${repo}: explained`,
  opening: "",
  durationSeconds: 60,
  stars: 12_300,
  language: "Rust",
  createdAt: "2026-09-25T00:00:00.000Z",
});

const page = (cards: VideoCard[]): VideoPage => ({
  cards,
  total: cards.length,
  page: 1,
  pageSize: VIDEO_PAGE_SIZE,
  totalPages: 1,
  sort: "stars_desc",
  q: "",
  minStars: 0,
});

beforeEach(() => {
  window.localStorage.removeItem("gitdiagram.video.volume");
  output.destination.gain.setTargetAtTime.mockClear();
  output.context.resume.mockClear();
  window.history.replaceState(null, "", "/reels");
});

afterEach(cleanup);

describe("ReelsFeed", () => {
  it("shows each video with its repository, stars and links", () => {
    render(
      <ReelsFeed
        initial={page([card("acme", "rocket"), card("acme", "moon")])}
      />,
    );
    expect(screen.getAllByRole("region")).toHaveLength(2);
    expect(screen.getByTitle("acme/rocket").textContent).toBe("acme/rocket");
    expect(screen.getAllByText("12.3K")).toHaveLength(2);
    expect(
      screen
        .getByRole("link", { name: "Diagram of acme/rocket" })
        .getAttribute("href"),
    ).toBe("/acme/rocket");
    // The address names the video on screen, ready to share.
    expect(window.location.search).toBe("?v=acme%2Frocket");
  });

  it("shows a nearby reel's still while its stage builds", () => {
    const { container } = render(
      <ReelsFeed
        initial={page([card("acme", "rocket"), card("acme", "moon")])}
      />,
    );
    const stills = [...container.querySelectorAll("img")].map(
      (image) => new URL(image.src).searchParams,
    );
    expect(stills.map((params) => params.get("repo"))).toEqual([
      "rocket",
      "moon",
    ]);
    expect(stills.every((params) => params.get("format") === "still")).toBe(
      true,
    );
    // The star count is GitHub's, under GitHub's mark.
    expect(
      screen.getByRole("link", {
        name: "acme/rocket on GitHub, 12,300 stars",
      }),
    ).toBeTruthy();
  });

  it("says Copied for the whole time after a second press", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {
      ...window.navigator,
      share: undefined,
      clipboard: { writeText: () => Promise.resolve() },
    });
    render(<ReelsFeed initial={page([card("acme", "rocket")])} />);
    const key = screen.getByRole("button", { name: /Share/ });
    const press = () =>
      act(async () => {
        fireEvent.click(key);
        await vi.advanceTimersByTimeAsync(0);
      });
    await press();
    await act(() => vi.advanceTimersByTimeAsync(1200));
    await press();
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(key.textContent).toBe("Copied");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(key.textContent).toBe("Share");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("plays silently at once; the first tap brings the sound, then taps pause", () => {
    render(<ReelsFeed initial={page([card("acme", "rocket")])} />);
    // Playing already, without sound: the chip and the tap both offer it.
    expect(
      screen.getByRole("button", { name: "Turn on the sound" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Turn on the sound for acme/rocket" }),
    );
    expect(output.context.resume).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: "Turn on the sound" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pause acme/rocket" }));
    expect(
      screen.getByRole("button", { name: "Play acme/rocket" }),
    ).toBeTruthy();
  });

  it("turns the sound on from its key, then mutes every reel at once", () => {
    render(<ReelsFeed initial={page([card("acme", "rocket")])} />);
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(output.context.resume).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(output.destination.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      3,
      0.005,
    );
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(output.destination.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0.7,
      3,
      0.005,
    );
  });

  it("unlocks silent reels at the chosen volume and restores it after mute", () => {
    render(<ReelsFeed initial={page([card("acme", "rocket")])} />);
    const slider = screen.getByRole("slider", { name: "Volume" });
    expect(output.context.resume).not.toHaveBeenCalled();
    fireEvent.change(slider, { target: { value: 36 } });
    expect(output.context.resume).toHaveBeenCalledOnce();
    expect(output.destination.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0.36,
      3,
      0.005,
    );
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(slider.getAttribute("aria-valuetext")).toBe("0%");
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(output.destination.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0.36,
      3,
      0.005,
    );
  });

  it("says so when there are no videos yet", () => {
    render(<ReelsFeed initial={page([])} />);
    expect(screen.getByText("No videos yet.")).toBeTruthy();
  });
});
