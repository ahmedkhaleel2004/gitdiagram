import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiagramStreamState } from "~/features/diagram/types";
import { RepositoryWorkspace } from "./repository-workspace";

const renders = new Map<
  string,
  {
    zoomingEnabled: boolean;
    expanded?: boolean;
    onExpand?: () => void;
    onCollapse?: () => void;
    onRenderComplete?: () => void;
    onRenderError?: (message: string) => void;
  }
>();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("~/components/sponsor-slot", () => ({ SponsorSlot: () => null }));
type ChartProps = {
  chart: string;
  zoomingEnabled: boolean;
  expanded?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
  onRenderComplete?: () => void;
  onRenderError?: (message: string) => void;
};
// The diagram renderer is a stand-in.
vi.mock("~/components/mermaid-diagram", () => ({
  default: function Chart(props: ChartProps) {
    renders.set(props.chart, props);
    return (
      <div data-testid={`chart-${props.chart}`} className="mermaid">
        <svg data-chart={props.chart} />
      </div>
    );
  },
}));
// jsdom answers media queries as a desktop with a mouse. These tests start
// from a touch screen; the one about a mouse stubs its own.
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  renders.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const props = {
  repository: "acme/demo",
  loading: false,
  onRegenerate: vi.fn(),
  onCancel: vi.fn(),
  onRenderError: vi.fn(),
  onDrawAgain: vi.fn(),
};
const cached: DiagramStreamState = {
  status: "complete",
  diagram: "old",
  explanation: "An API calls a database.",
  sourceFileCount: 12,
};
const finish = (chart: string) =>
  act(() => renders.get(chart)?.onRenderComplete?.());
const visible = (chart: string) =>
  expect(screen.getByTestId(`chart-${chart}`).parentElement).toHaveAttribute(
    "data-diagram-visible",
    "true",
  );

const openVersions = () => {
  fireEvent.click(screen.getByRole("button", { name: "Info" }));
  const trigger = screen.getByRole("button", { name: /^Version \d/ });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  return trigger;
};
const selectVersion = (number: number) => {
  openVersions();
  fireEvent.click(
    screen.getByRole("button", {
      name: new RegExp(`^Version ${number}`),
      pressed: false,
    }),
  );
  expect(screen.getByRole("button", { name: "Info" })).toHaveFocus();
  expect(screen.queryByRole("region", { name: "Info" })).toBeNull();
};
const expectNoVersions = () => {
  fireEvent.click(screen.getByRole("button", { name: "Info" }));
  expect(screen.queryByRole("button", { name: /^Version / })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Info" }));
};
describe("repository generation workspace", () => {
  it("tells the readout below when the stored diagram is drawn and when a run starts", () => {
    const { container, rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    const workspace = container.querySelector("[data-repository-workspace]")!;
    expect(workspace).toHaveAttribute("data-opening", "true");
    expect(workspace).toHaveAttribute("data-live-run", "false");
    finish("old");
    expect(workspace).toHaveAttribute("data-opening", "false");
    rerender(
      <RepositoryWorkspace
        {...props}
        loading
        state={{ status: "started", startedAt: 1 }}
      />,
    );
    expect(workspace).toHaveAttribute("data-live-run", "true");
  });

  it("restores a saved diagram without replaying generation activity", () => {
    render(<RepositoryWorkspace {...props} state={cached} />);
    expect(
      screen.getByRole("heading", { name: "acme/demo", level: 1 }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
    expect(screen.queryByText("Drawing your diagram")).not.toBeInTheDocument();
    expect(screen.queryByText("12 source files read")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading diagram");
    expect(screen.getByRole("status")).toHaveClass("sr-only");
    expect(screen.queryByText("Loading diagram…")).not.toBeInTheDocument();
    expect(renders.get("old")?.zoomingEnabled).toBe(false);
    finish("old");
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Drawing your diagram" }),
    ).not.toBeInTheDocument();
    const activity = screen.getByRole("button", { name: "Info" });
    expect(activity).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(activity);
    expect(activity).toHaveAttribute("aria-expanded", "true");
    expect(
      document.getElementById(activity.getAttribute("aria-controls")!),
    ).toHaveTextContent("Source files12");
    // A touch screen reads the diagram in the page and explores it full screen.
    expect(renders.get("old")?.expanded).toBe(false);
    act(() => renders.get("old")?.onExpand?.());
    expect(renders.get("old")?.expanded).toBe(true);
    act(() => renders.get("old")?.onCollapse?.());
    expect(renders.get("old")?.expanded).toBe(false);
  });
  it("explores the diagram in the page with a mouse", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: fine"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(<RepositoryWorkspace {...props} state={cached} />);
    finish("old");
    expect(renders.get("old")?.zoomingEnabled).toBe(true);
  });
  it("opens one toolbar panel at a time and returns focus on Escape", async () => {
    render(
      <RepositoryWorkspace
        {...props}
        state={cached}
        video={<p>explainer panel</p>}
      />,
    );
    finish("old");
    const info = screen.getByRole("button", { name: "Info" });
    const video = screen.getByRole("button", { name: "Video" });
    const exportKey = screen.getByRole("button", { name: "Export" });
    expect(
      await screen.findByRole("link", { name: "Edit in Mermaid" }),
    ).toHaveAccessibleDescription(/may ask you to sign in/);
    fireEvent.click(video);
    expect(screen.getByText("explainer panel")).toBeVisible();
    fireEvent.click(info);
    expect(screen.queryByText("explainer panel")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Info" })).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(info).toHaveFocus();
    fireEvent.click(exportKey);
    expect(screen.getByRole("button", { name: "Download PNG" })).toBeVisible();
    const trigger = screen.getByRole("button", { name: "Regenerate" });
    fireEvent.focusIn(trigger);
    expect(exportKey).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger).toHaveFocus();
  });
  it("keeps saved generation time and cost in Info, including after a cancelled replacement", () => {
    const savedAt = new Date("2026-09-18T08:32:40Z");
    const cost = {
      kind: "actual" as const,
      approximate: false,
      amountUsd: 0.0076,
      display: "$0.0076 USD",
      pricingModel: "test",
      usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
    };
    const { rerender } = render(
      <RepositoryWorkspace
        {...props}
        lastGenerated={savedAt}
        state={{ ...cached, costSummary: cost }}
      />,
    );
    expect(screen.queryByText("$0.0076")).not.toBeInTheDocument();
    finish("old");
    expect(
      screen.queryByRole("region", { name: "Info" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    expect(screen.getByRole("region", { name: "Info" })).toHaveTextContent(
      "Cost$0.0076",
    );
    expect(document.querySelector("time")).toHaveAttribute(
      "dateTime",
      savedAt.toISOString(),
    );
    expect(screen.getByRole("button", { name: "Info" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // In plain view, not under a disclosure.
    expect(screen.getByText("$0.0076").closest("details")).toBeNull();
    rerender(
      <RepositoryWorkspace
        {...props}
        state={{
          status: "error",
          errorCode: "GENERATION_CANCELLED",
          startedAt: 20,
          costSummary: { ...cost, display: "$0.9999 USD" },
        }}
      />,
    );
    expect(screen.getByText("$0.0076")).toBeInTheDocument();
    expect(screen.queryByText("$0.9999")).not.toBeInTheDocument();
  });
  it("shows the diagram age under the repository name", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    try {
      render(
        <RepositoryWorkspace
          {...props}
          lastGenerated={new Date("2026-09-21T12:00:00Z")}
          state={cached}
        />,
      );
      finish("old");
      const age = screen.getByText("Generated 3 months ago");
      expect(age).toBeVisible();
      expect(
        screen.getByRole("heading", { name: "acme/demo", level: 1 })
          .parentElement,
      ).toContainElement(age);
    } finally {
      vi.useRealTimers();
    }
  });
  it("uses a quiet loading state during a repository lookup", () => {
    render(
      <RepositoryWorkspace {...props} loading state={{ status: "idle" }} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading diagram");
    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Info" }),
    ).not.toBeInTheDocument();
  });
  it("links the repository name to GitHub", () => {
    render(<RepositoryWorkspace {...props} state={cached} />);
    finish("old");
    expect(screen.getByRole("link", { name: "acme/demo" })).toHaveAttribute(
      "href",
      "https://github.com/acme/demo",
    );
    visible("old");
  });
  it("keeps the previous result through streaming and waits for the replacement render", () => {
    const { rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    finish("old");
    // Regenerate asks before using a run, on a desktop as on a phone.
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    screen.getByRole("button", { name: "Regenerate now" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Regenerate now" }));
    expect(props.onRegenerate).toHaveBeenCalledOnce();
    rerender(
      <RepositoryWorkspace
        {...props}
        loading
        state={{ status: "started", startedAt: 10 }}
      />,
    );
    visible("old");
    expect(
      screen.getByRole("button", { name: "Stop generation" }),
    ).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "Stop generation" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Export" }),
    ).not.toBeInTheDocument();
    rerender(
      <RepositoryWorkspace
        {...props}
        state={{ status: "complete", startedAt: 10, diagram: "new" }}
      />,
    );
    visible("old");
    expect(screen.getByTestId("chart-new").parentElement).toHaveAttribute(
      "inert",
    );
    finish("new");
    visible("new");
    expect(screen.getByRole("button", { name: "Regenerate" })).toHaveFocus();
    expect(screen.getByTestId("chart-old").parentElement).toHaveAttribute(
      "inert",
    );
    expect(screen.queryByRole("button", { name: /^Version / })).toBeNull();
    const trigger = openVersions();
    expect(
      screen.getByRole("button", { name: /Version 2 · Latest/, pressed: true }),
    ).toBeVisible();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    fireEvent.click(
      screen.getByRole("button", { name: "Version 1", pressed: false }),
    );
    visible("old");
    expect(screen.getByTestId("chart-new").parentElement).toHaveAttribute(
      "inert",
    );
    selectVersion(2);
    visible("new");
    expect(props.onRegenerate).toHaveBeenCalledTimes(1);
  });
  it("shows a compiled diagram as soon as it is drawn, and Info the run's end once it is saved", () => {
    const run = { startedAt: 10, diagram: "new" };
    const { rerender } = render(
      <RepositoryWorkspace
        {...props}
        loading
        state={{ ...run, status: "diagram_compiling" }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Stop generation" }),
    ).toBeInTheDocument();
    finish("new");
    visible("new");
    expect(
      screen.queryByRole("button", { name: "Stop generation" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
    rerender(
      <RepositoryWorkspace
        {...props}
        state={{ ...run, status: "complete", sourceFileCount: 7 }}
      />,
    );
    visible("new");
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    expect(screen.getByRole("region", { name: "Info" })).toHaveTextContent(
      "Source files7",
    );
    expect(screen.queryByRole("button", { name: /^Version / })).toBeNull();
  });
  it("adds a version when a regenerated diagram is drawn, before it is saved", () => {
    const { rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    finish("old");
    const run = { startedAt: 10, diagram: "new" };
    rerender(
      <RepositoryWorkspace
        {...props}
        loading
        state={{ ...run, status: "diagram_compiling" }}
      />,
    );
    visible("old");
    finish("new");
    visible("new");
    rerender(
      <RepositoryWorkspace {...props} state={{ ...run, status: "complete" }} />,
    );
    selectVersion(1);
    visible("old");
  });
  it("shows a diagram drawn before its run broke off", () => {
    const run = { startedAt: 10, diagram: "new" };
    const { rerender } = render(
      <RepositoryWorkspace
        {...props}
        loading
        state={{ ...run, status: "diagram_compiling" }}
      />,
    );
    finish("new");
    rerender(
      <RepositoryWorkspace
        {...props}
        state={{ ...run, status: "error", error: "Generation timed out." }}
      />,
    );
    visible("new");
  });
  it("keeps the selected version on failure and through bounded history", () => {
    const readme = { owner: "acme", repo: "demo" };
    const view = (state: DiagramStreamState) => (
      <RepositoryWorkspace
        {...props}
        overviewBelow
        readme={readme}
        state={state}
      />
    );
    const { rerender, container } = render(view(cached));
    finish("old");
    expectNoVersions();
    rerender(view({ ...cached, startedAt: 10, diagram: "new" }));
    finish("new");
    selectVersion(1);
    visible("old");
    expect(container.querySelector("[data-live-run]")).toHaveAttribute(
      "data-live-run",
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.queryByText("README picture")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    rerender(
      view({
        status: "error",
        startedAt: 20,
        errorCode: "GENERATION_CANCELLED",
        diagram: "partial",
      }),
    );
    visible("old");
    expect(screen.queryByTestId("chart-partial")).toBeNull();
    selectVersion(2);
    visible("new");
    selectVersion(1);
    rerender(view({ ...cached, startedAt: 30, diagram: "third" }));
    finish("third");
    visible("third");
    selectVersion(2);
    visible("new");
    selectVersion(1);
    rerender(view({ ...cached, startedAt: 40, diagram: "fourth" }));
    finish("fourth");
    visible("fourth");
    expect(screen.queryByTestId("chart-new")).toBeNull();
    expect(screen.getAllByTestId(/^chart-/)).toHaveLength(3);
    selectVersion(1);
    visible("old");
    expect(props.onRegenerate).not.toHaveBeenCalled();
  });
  it("does not create versions from background updates", () => {
    const { rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    finish("old");
    rerender(
      <RepositoryWorkspace
        {...props}
        state={{ ...cached, diagram: "synced" }}
      />,
    );
    finish("synced");
    visible("synced");
    expectNoVersions();
  });
  it("requires a fresh render for identical output from another run", () => {
    const { rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    finish("old");
    rerender(
      <RepositoryWorkspace {...props} state={{ ...cached, startedAt: 20 }} />,
    );
    expect(
      screen.getByRole("heading", { name: "Drawing your diagram" }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("chart-old")).toHaveLength(2);
    finish("old");
    expect(screen.getAllByTestId("chart-old")).toHaveLength(1);
    expectNoVersions();
    expect(screen.getByRole("status")).toHaveTextContent("Diagram ready");
  });
  it.each(["GENERATION_CANCELLED", "STREAM_FAILED"])(
    "retains the previous diagram after %s",
    (errorCode) => {
      const { rerender } = render(
        <RepositoryWorkspace {...props} state={cached} />,
      );
      finish("old");
      rerender(
        <RepositoryWorkspace
          {...props}
          loading
          state={{ status: "started", startedAt: 20 }}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Stop generation" }));
      expect(props.onCancel).toHaveBeenCalledOnce();
      rerender(
        <RepositoryWorkspace
          {...props}
          state={{
            status: "error",
            startedAt: 20,
            errorCode,
            error: "Connection interrupted.",
          }}
        />,
      );
      visible("old");
      expect(
        screen.getByRole("button", { name: "Export" }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
      expect(
        screen.getByRole("button", { name: "Regenerate now" }),
      ).toBeInTheDocument();
    },
  );
  it("does not discard a valid result when its replacement fails to render", () => {
    const { rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    finish("old");
    rerender(
      <RepositoryWorkspace
        {...props}
        state={{ status: "complete", startedAt: 20, diagram: "broken" }}
      />,
    );
    act(() => renders.get("broken")?.onRenderError?.("Invalid graph"));
    visible("old");
    expect(screen.queryByTestId("chart-broken")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t display the diagram",
    );
    expect(props.onRenderError).toHaveBeenCalledWith("Invalid graph");
  });
  it.each([
    ["a press of Try again", true, "Try again won’t start a new run"],
    ["the phone coming back online", false, "You’re offline"],
  ])(
    "draws a finished diagram again on %s, without a new run",
    (_, onLine, words) => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(onLine);
      const state = {
        status: "diagram_compiling",
        startedAt: 20,
        diagram: "new",
      } as const;
      const { rerender } = render(
        <RepositoryWorkspace {...props} loading state={state} />,
      );
      act(() =>
        renders
          .get("new")
          ?.onRenderError?.(
            "Mermaid render failed: The layout engine did not load: offline",
          ),
      );
      // The run ends as usual meanwhile: the message stays.
      rerender(
        <RepositoryWorkspace
          {...props}
          state={{ ...state, status: "complete" }}
        />,
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Couldn’t display the diagram",
      );
      expect(screen.getByText(words, { exact: false })).toBeVisible();
      expect(screen.queryByTestId("chart-new")).not.toBeInTheDocument();
      if (onLine)
        fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
      else act(() => void window.dispatchEvent(new Event("online")));
      expect(props.onDrawAgain).toHaveBeenCalledOnce();
      expect(props.onRegenerate).not.toHaveBeenCalled();
      finish("new");
      visible("new");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      // Drawn: another drop in the connection draws nothing again.
      act(() => void window.dispatchEvent(new Event("online")));
      expect(props.onDrawAgain).toHaveBeenCalledOnce();
      vi.restoreAllMocks();
    },
  );
  it("still starts a new run for a diagram that cannot be drawn", () => {
    render(
      <RepositoryWorkspace
        {...props}
        state={{ status: "complete", startedAt: 20, diagram: "broken" }}
      />,
    );
    act(() => renders.get("broken")?.onRenderError?.("Invalid graph"));
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(props.onRegenerate).toHaveBeenCalledOnce();
    expect(props.onDrawAgain).not.toHaveBeenCalled();
  });
  it("distinguishes a healthy long wait from a connection without updates", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const { rerender } = render(
      <RepositoryWorkspace
        {...props}
        loading
        state={{
          status: "explanation_sent",
          startedAt: 60_000,
          lastActivityAt: 99_000,
        }}
      />,
    );
    expect(
      screen.getByText("Still working · receiving updates"),
    ).toBeInTheDocument();
    rerender(
      <RepositoryWorkspace
        {...props}
        loading
        state={{
          status: "explanation_sent",
          startedAt: 60_000,
          lastActivityAt: 61_000,
        }}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Waiting for an update" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Still working · receiving updates"),
    ).not.toBeInTheDocument();
  });
  it("opens export with keyboard-accessible actions and restores focus on Escape", () => {
    render(<RepositoryWorkspace {...props} state={cached} />);
    finish("old");
    const trigger = screen.getByRole("button", { name: "Export" });
    fireEvent.click(trigger);
    expect(
      screen.getByRole("button", { name: "Download PNG" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy Mermaid" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("button", { name: "Download PNG" }),
    ).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
  it("keeps the diagram as the default view and opens the explainer video on request", () => {
    const { rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    finish("old");
    expect(
      screen.queryByRole("button", { name: /^Video/ }),
    ).not.toBeInTheDocument();
    const preload = vi.fn();
    rerender(
      <RepositoryWorkspace
        {...props}
        state={cached}
        video={<p>explainer panel</p>}
        preloadVideoPlayer={preload}
      />,
    );
    const toggle = screen.getByRole("button", { name: /^Video/ });
    expect(preload).not.toHaveBeenCalled();
    fireEvent.pointerEnter(toggle);
    fireEvent.focus(toggle);
    expect(preload).toHaveBeenCalledTimes(2);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("explainer panel")).not.toBeInTheDocument();
    visible("old");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // Open, it says so, and its label (so its width) stays the same.
    expect(toggle).toHaveAccessibleName("Hide video");
    expect(toggle).toHaveTextContent(/^Video$/);
    expect(
      document.getElementById(toggle.getAttribute("aria-controls")!),
    ).toHaveTextContent("explainer panel");
    visible("old");
    fireEvent.click(toggle);
    expect(screen.queryByText("explainer panel")).not.toBeInTheDocument();
  });
  it("tells the phone layout whether a Video key leads the toolbar", () => {
    const toolbar = () =>
      screen
        .getByRole("button", { name: "Export" })
        .closest("[data-video]")
        ?.getAttribute("data-video");
    const { rerender } = render(
      <RepositoryWorkspace {...props} state={cached} />,
    );
    finish("old");
    expect(toolbar()).toBe("false");
    rerender(
      <RepositoryWorkspace
        {...props}
        state={cached}
        video={<p>explainer panel</p>}
      />,
    );
    expect(toolbar()).toBe("true");
  });
  it("retains example regeneration protection", () => {
    const { rerender } = render(
      <RepositoryWorkspace {...props} regenerateDisabled state={cached} />,
    );
    finish("old");
    // An example diagram has the same trigger, with confirmation off
    // and the reason under it.
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    const off = screen.getByRole("button", { name: "Regenerate now" });
    expect(off).toHaveAttribute("aria-disabled", "true");
    expect(off).toHaveAccessibleDescription(
      "Featured examples stay as they are.",
    );
    fireEvent.click(off);
    expect(props.onRegenerate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    rerender(<RepositoryWorkspace {...props} state={cached} />);
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(
      screen.getByRole("button", { name: "Regenerate now" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Regenerate now" }),
    ).toHaveAccessibleDescription("Uses one run to draw the latest code.");
  });
});

describe("the page holding still around a run", () => {
  const run = (rest: Partial<DiagramStreamState> = {}): DiagramStreamState => ({
    status: "explanation_chunk",
    startedAt: 1,
    explanation: "An API calls a database.",
    ...rest,
  });
  const done = run({ status: "complete", diagram: "new" });
  const animate = vi.fn((..._args: unknown[]) => ({
    cancel: vi.fn(),
    pause: vi.fn(),
    play: vi.fn(),
  }));
  // jsdom lays nothing out: `landing` says where the diagram is.
  beforeEach(() => {
    animate.mockClear();
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: animate,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(Element.prototype, "animate");
  });
  const view = (state: DiagramStreamState, loading = false) => (
    <RepositoryWorkspace {...props} state={state} loading={loading} />
  );
  // The layout changes with the commit that `change` makes.
  const landing = (from: number, to: number, change: () => void) => {
    let reads = 0;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const top = this.hasAttribute("data-fullscreen")
          ? reads++ === 0
            ? from
            : to
          : 0;
        return new DOMRect(0, top, 100, 100);
      },
    );
    change();
  };

  it("has the run's slab in place before the run starts, and no other", () => {
    const { container, rerender } = render(view({ status: "idle" }, true));
    const slab = container.querySelector("[data-run-slab]")!;
    expect(slab).toHaveAttribute("data-run-slab", "true");
    expect(container.querySelectorAll(".e6-slab")).toHaveLength(1);
    rerender(view(run({ status: "started" }), true));
    expect(slab).toHaveAttribute("data-run-slab", "true");
    expect(container.querySelectorAll(".e6-slab")).toHaveLength(1);
  });

  it("leaves a finished run's panel looking as it did while it fades", () => {
    const { rerender } = render(view(run(), true));
    rerender(view(done));
    finish("new");
    expect(
      screen.getByLabelText("Stop generation", { selector: "button" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("keeps the previous diagram's label on the panel as it leaves", () => {
    const { rerender } = render(view(cached));
    finish("old");
    rerender(view(run(), true));
    expect(screen.getByText("Showing previous diagram")).toBeInTheDocument();
    rerender(view(done));
    finish("new");
    expect(screen.getByText("Showing previous diagram")).toBeInTheDocument();
  });

  it("puts the first diagram in its place without moving it there", () => {
    const { rerender } = render(view(run(), true));
    rerender(view(done));
    landing(700, 150, () => finish("new"));
    expect(animate).not.toHaveBeenCalled();
  });

  it("glides a diagram already on screen to where the new one belongs", () => {
    const { rerender } = render(view(cached));
    finish("old");
    rerender(view(run(), true));
    rerender(view(done));
    landing(700, 150, () => finish("new"));
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]?.[0]).toEqual({
      transform: ["translateY(550px)", "none"],
    });
  });

  it("starts from where things are when a glide is cut short", () => {
    const { rerender } = render(view(cached));
    finish("old");
    landing(150, 400, () => rerender(view(run({ status: "started" }), true)));
    const first = animate.mock.results[0]?.value as { cancel: () => void };
    // Stopped a third of the way down.
    landing(230, 150, () =>
      rerender(
        view(run({ status: "error", errorCode: "GENERATION_CANCELLED" })),
      ),
    );
    expect(first.cancel).toHaveBeenCalled();
    expect(animate.mock.calls.at(-1)?.[0]).toEqual({
      transform: ["translateY(80px)", "none"],
    });
  });

  it("moves nothing for a visitor who asked for less motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { rerender } = render(view(cached));
    finish("old");
    rerender(view(run(), true));
    rerender(view(done));
    landing(700, 150, () => finish("new"));
    expect(animate).not.toHaveBeenCalled();
  });
});
