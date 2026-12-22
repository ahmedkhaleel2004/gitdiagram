import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MainCard from "~/components/main-card";
import { ExplainerShare } from "~/components/explainer/explainer-share";
import { RepositorySource } from "~/components/generation/repository-source";
import type { VideoArtifact } from "~/features/explainer/types";

vi.mock("~/lib/analytics-client", () => ({ captureAnalyticsEvent: vi.fn() }));
vi.mock("~/features/explainer/watch-analytics", () => ({
  captureVideoEvent: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/",
}));

/**
 * What a browser's page translation (Google Translate in Chrome) does to the
 * page: every text goes into a new <font>, so a text React put there is no
 * longer where it left it. React taking such a text out, or putting something
 * in ahead of it, throws, and the whole page is replaced by "This page
 * couldn't load".
 */
function translatePage() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.trim() || text.parentElement?.tagName === "FONT") continue;
    const font = document.createElement("font");
    font.textContent = text.data;
    text.replaceWith(font);
  }
}

describe("a page the browser translates", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps the home form through a mistyped repository", () => {
    render(<MainCard />);
    translatePage();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Diagram" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    translatePage();
    fireEvent.change(input, { target: { value: "fastapi/fastapi" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the repository page through Try again, a stop and Edit URL", () => {
    const source = (active: boolean, editable = false) => (
      <RepositorySource
        repository="acme/demo"
        active={active}
        editable={editable}
        stopRef={createRef()}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
      />
    );
    const { rerender } = render(source(false));
    translatePage();
    rerender(source(true));
    rerender(source(false, true));
    translatePage();
    rerender(source(true));
    expect(
      screen.getByRole("button", { name: "Stop generation" }),
    ).toBeInTheDocument();
  });

  it("keeps the video page through Copy link", async () => {
    vi.stubGlobal("navigator", {
      userAgent: "test",
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    render(
      <ExplainerShare
        video={{ meta: { owner: "acme", repo: "demo" } } as VideoArtifact}
      />,
    );
    translatePage();
    fireEvent.click(screen.getByRole("button", { name: /Copy link/ }));
    await vi.waitFor(() =>
      expect(document.querySelector(".lucide-check")).toBeInTheDocument(),
    );
  });
});
