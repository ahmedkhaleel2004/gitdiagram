import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MainCard from "~/components/main-card";
import { recordRecentDiagram } from "~/features/recent/recent-diagrams";

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("~/lib/analytics-client", () => ({ captureAnalyticsEvent: capture }));

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push,
  }),
  usePathname: () => "/",
}));

describe("MainCard", () => {
  beforeEach(() => {
    push.mockReset();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    capture.mockReset();
  });

  it.each([
    "facebook/react",
    "ssh://git@ssh.github.com:443/facebook/react.git",
  ])("opens the repository for %s", (value) => {
    render(<MainCard />);

    const input = screen.getByRole("textbox", {
      name: "GitHub repository",
    });
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Diagram" }));

    expect(push).toHaveBeenCalledWith("/facebook/react");
    expect(
      screen.queryByText(
        "Use owner/repo, like fastapi/fastapi, or paste a GitHub link.",
      ),
    ).not.toBeInTheDocument();
  });

  it("associates invalid input feedback with the repository field", () => {
    render(<MainCard />);

    const input = screen.getByRole("textbox", {
      name: "GitHub repository",
    });
    fireEvent.change(input, { target: { value: "not-a-repository" } });
    fireEvent.click(screen.getByRole("button", { name: "Diagram" }));

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(
      "Use owner/repo, like fastapi/fastapi, or paste a GitHub link.",
    );
  });

  it("lets example repositories navigate without submitting the required input", () => {
    render(<MainCard />);

    // A real link (search engines follow it), not a submit button.
    const exampleButton = screen.getByRole("link", { name: "FastAPI" });
    expect(exampleButton).toHaveAttribute("href", "/fastapi/fastapi");

    fireEvent.click(exampleButton);

    expect(push).toHaveBeenCalledWith("/fastapi/fastapi");
    expect(
      screen.queryByText(
        "Use owner/repo, like fastapi/fastapi, or paste a GitHub link.",
      ),
    ).not.toBeInTheDocument();
  });

  it("shows no recent row to a first-time visitor", () => {
    render(<MainCard />);
    expect(screen.queryByText("Recent")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear recent diagrams" }),
    ).not.toBeInTheDocument();
  });

  it("waits for a second recent diagram before showing the row", () => {
    recordRecentDiagram({ owner: "acme", repo: "only" });
    render(<MainCard />);
    expect(screen.queryByText("Recent")).not.toBeInTheDocument();
  });

  it("offers recent public diagrams, newest first, and can forget them", () => {
    recordRecentDiagram({ owner: "acme", repo: "older" });
    recordRecentDiagram({ owner: "facebook", repo: "react" });
    render(<MainCard />);

    // Real links to the diagrams, like the examples.
    const chips = screen
      .getAllByRole("link")
      .filter((link) => link.title.includes("/"));
    expect(chips.map((chip) => chip.title)).toEqual([
      "facebook/react",
      "acme/older",
    ]);
    expect(chips[0]).toHaveAttribute("href", "/facebook/react");

    fireEvent.click(screen.getByRole("link", { name: "facebook/react" }));
    expect(push).toHaveBeenCalledWith("/facebook/react");
    expect(capture).toHaveBeenCalledWith("recent_diagram_clicked", {
      repository: "facebook/react",
      position: 0,
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Clear recent diagrams" }),
    );
    expect(screen.queryByText("Recent")).not.toBeInTheDocument();
  });

  it("lights the example on show and previews one pointed at", () => {
    const preview = vi.fn();
    render(
      <MainCard
        sponsor={false}
        activeExample="/pallets/flask"
        onExamplePreview={preview}
      />,
    );
    const flask = screen.getByRole("link", { name: "Flask" });
    expect(flask).toHaveAttribute("data-on-show", "true");
    expect(screen.getByRole("link", { name: "FastAPI" })).not.toHaveAttribute(
      "data-on-show",
    );

    fireEvent.pointerEnter(screen.getByRole("link", { name: "Monkeytype" }), {
      pointerType: "mouse",
    });
    expect(preview).toHaveBeenCalledWith("/monkeytypegame/monkeytype");
    // A finger's tap opens the example; it does not preview it first.
    preview.mockClear();
    fireEvent.pointerEnter(flask, { pointerType: "touch" });
    expect(preview).not.toHaveBeenCalled();
  });
});
