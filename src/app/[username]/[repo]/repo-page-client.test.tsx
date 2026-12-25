import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as GitHubConnectModule from "~/features/credentials/github-connect";
import type {
  DiagramStateResponse,
  DiagramStreamMessage,
  DiagramStreamState,
} from "~/features/diagram/types";
import { readRecentDiagrams } from "~/features/recent/recent-diagrams";
import type * as UseDiagramModule from "~/hooks/useDiagram";
import RepoPageClient from "./repo-page-client";
import controls from "~/components/generation/workspace.module.css";
const { warningToast } = vi.hoisted(() => ({ warningToast: vi.fn() }));
const useDiagram = vi.fn();
const status = vi.hoisted(() => vi.fn());
vi.mock("~/features/credentials/api", () => ({
  getCredentialStatus: status,
  migrateLegacyCredentialStorage: vi.fn(),
}));
const retry = vi.fn();
const push = vi.fn();
const flags = vi.hoisted(() => ({ connect: false }));
vi.mock("~/features/credentials/github-connect", async (importOriginal) => ({
  ...(await importOriginal<typeof GitHubConnectModule>()),
  get GITHUB_CONNECT_ENABLED() {
    return flags.connect;
  },
}));
const openKey = vi.fn();
vi.mock("sonner", () => ({
  Toaster: () => null,
  toast: { warning: warningToast },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("~/hooks/useDiagram", () => ({
  useDiagram: (...args: unknown[]) => useDiagram(...args),
}));
vi.mock("~/hooks/useStarReminder", () => ({ useStarReminder: vi.fn() }));
vi.mock("~/components/sponsor-slot", () => ({ SponsorSlot: () => null }));
vi.mock("~/components/mermaid-diagram", () => ({
  default: ({
    chart,
    onRenderComplete,
  }: {
    chart: string;
    onRenderComplete?: () => void;
  }) => (
    <div data-testid="diagram">
      {chart}
      <button onClick={onRenderComplete}>Finish rendering</button>
    </div>
  ),
}));
const engine = vi.hoisted(() => ({
  loadDiagramRenderer: vi.fn(),
  stop: vi.fn(),
  warmDiagramEngine: vi.fn(),
}));
vi.mock("~/components/generation/load-diagram-renderer", () => ({
  loadDiagramRenderer: engine.loadDiagramRenderer,
  warmDiagramEngine: engine.warmDiagramEngine,
}));
vi.mock("~/components/api-key-dialog", () => ({ ApiKeyDialog: () => null }));
function setup(state: DiagramStreamState) {
  useDiagram.mockReturnValue({
    diagram: state.diagram ?? "",
    error: state.error ?? "",
    loading: false,
    showApiKeyDialog: false,
    handleRegenerate: retry,
    handleCancel: vi.fn(),
    handleDiagramRenderError: vi.fn(),
    handleOpenApiKeyDialog: openKey,
    state,
  });
}
describe("RepoPageClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    status.mockResolvedValue({ githubAppConnected: false });
  });
  afterEach(() => {
    flags.connect = false;
    cleanup();
  });
  it("warms the layout engine only while a new diagram is written", () => {
    engine.warmDiagramEngine.mockReturnValue(engine.stop);
    const show = (state: DiagramStreamState, loading: boolean) => {
      setup(state);
      useDiagram.mockReturnValue({
        ...(useDiagram.getMockImplementation()?.() as object),
        loading,
      });
      return <RepoPageClient username="Acme" repo="Demo" />;
    };
    // Looking for a stored diagram, then showing it: no run.
    const page = render(show({ status: "idle" }, true));
    const chart = "flowchart TD\nA-->B";
    page.rerender(show({ status: "complete", diagram: chart }, false));
    expect(engine.warmDiagramEngine).not.toHaveBeenCalled();

    // A run, its words arriving, then its diagram.
    const startedAt = 1;
    page.rerender(show({ status: "started", startedAt }, true));
    page.rerender(
      show({ status: "explanation_chunk", startedAt, explanation: "A" }, true),
    );
    expect(engine.warmDiagramEngine).toHaveBeenCalledOnce();
    expect(engine.stop).not.toHaveBeenCalled();
    page.rerender(
      show({ status: "diagram_compiling", startedAt, diagram: chart }, true),
    );
    expect(engine.stop).toHaveBeenCalledOnce();

    // A run the visitor stops.
    page.rerender(show({ status: "started", startedAt }, true));
    expect(engine.warmDiagramEngine).toHaveBeenCalledTimes(2);
    page.rerender(show({ status: "error", startedAt }, false));
    expect(engine.stop).toHaveBeenCalledTimes(2);
  });
  it("offers direct GitHub sign-in and accepts a corrected repository without retrying the typo", () => {
    flags.connect = true;
    setup({ status: "error", errorCode: "REPOSITORY_NOT_FOUND" });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    expect(
      screen.getByRole("link", { name: "Continue with GitHub" }),
    ).toHaveAttribute("href", "/api/github/connect?repo=acme%2Fdemo");
    expect(
      screen.getByRole("button", { name: "Access options" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit URL" }));
    const input = screen.getByRole("textbox");
    expect(input).toHaveFocus();
    expect(input).toHaveValue("acme/demo");
    fireEvent.change(input, { target: { value: "bad/.." } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(input).toBeInvalid();
    expect(push).not.toHaveBeenCalled();
    fireEvent.change(input, {
      target: { value: "https://github.com/acme/example/tree/main" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(push).toHaveBeenCalledWith("/acme/example");
    expect(retry).not.toHaveBeenCalled();
  });
  it("takes an existing sign-in directly to repository selection", async () => {
    flags.connect = true;
    status.mockResolvedValue({ githubAppConnected: true });
    setup({ status: "error", errorCode: "REPOSITORY_NOT_FOUND" });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    expect(
      await screen.findByRole("link", {
        name: "Choose repositories on GitHub",
      }),
    ).toHaveAttribute("href", "/api/github/connect?repo=acme%2Fdemo&install=1");
  });
  it("keeps a cached diagram available alongside latest failure recovery", async () => {
    setup({
      status: "error",
      diagram: "flowchart TD\nA-->B",
      error: "Latest regeneration failed.",
    });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Finish rendering",
        hidden: true,
      }),
    );
    expect(screen.getByTestId("diagram").parentElement).toHaveAttribute(
      "aria-hidden",
      "false",
    );
    expect(screen.getByText("Latest regeneration failed.")).toBeVisible();
    // Regenerate asks before using a run.
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate now" }));
    expect(retry).toHaveBeenCalledOnce();
  });
  it("warns when a completed diagram could not be persisted", () => {
    const persistenceWarning =
      "The diagram was generated, but could not be cached.";
    setup({
      status: "complete",
      diagram: "flowchart TD\nA-->B",
      persistenceWarning,
    });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    expect(warningToast).toHaveBeenCalledWith(
      "Diagram generated, but not saved",
      expect.objectContaining({ description: persistenceWarning }),
    );
  });
  it("offers the API key escape hatch on rate limits", () => {
    setup({
      status: "error",
      error: "Too many free generations. Try again later.",
      errorCode: "RATE_LIMITED",
    });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    fireEvent.click(screen.getByRole("button", { name: /use your ai key/i }));
    expect(openKey).toHaveBeenCalledOnce();
  });
  it("does not suggest API keys for unrelated failures", () => {
    setup({ status: "error", error: "Something went wrong." });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    expect(
      screen.queryByRole("button", { name: /use your ai key/i }),
    ).not.toBeInTheDocument();
  });
  it("shows final cost within Info", async () => {
    setup({
      status: "complete",
      diagram: "flowchart TD\nA-->B",
      costSummary: {
        kind: "estimate",
        approximate: true,
        amountUsd: 0.01,
        display: "$0.0100 USD",
        pricingModel: "gpt-5.6-terra",
        usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
      },
    });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
    expect(screen.queryByText("≈ $0.0100")).not.toBeInTheDocument();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Finish rendering",
        hidden: true,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    expect(screen.getByRole("region", { name: "Info" })).toHaveTextContent(
      "Cost≈ $0.0100Estimate",
    );
  });
  it("offers GitHub access recovery and retries the current repository", () => {
    setup({
      status: "error",
      error: "Check your GitHub access.",
      errorCode: "GITHUB_TOKEN_INVALID",
    });
    render(<RepoPageClient username="Acme" repo="Demo" />);
    expect(
      screen.getByRole("button", { name: "Add GitHub access" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /use your ai key/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open repository on GitHub" }),
    ).toHaveAttribute("href", "https://github.com/acme/demo");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
  it.each([
    ["REPOSITORY_NOT_FOUND", "Private repository?"],
    ["GITHUB_AUTH_REQUIRED", "This repository needs GitHub access"],
    ["GITHUB_ACCESS_DENIED", "Your token needs repository access"],
    ["GITHUB_TOKEN_INVALID", "Update your GitHub token"],
  ])(
    "presents %s as an access step instead of a generation failure",
    (errorCode, title) => {
      setup({
        status: "error",
        errorCode,
        error: "Add GitHub access to continue.",
      });
      render(<RepoPageClient username="Acme" repo="Demo" />);
      expect(screen.getByRole("alert")).toHaveTextContent(title);
      expect(
        screen.queryByText("Couldn’t generate the diagram"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Add GitHub access" }),
      ).toHaveClass(controls.actionButton!, controls.primary!);
      expect(
        screen.getByRole("link", { name: "Open repository on GitHub" }),
      ).toHaveClass(controls.actionButton!);
    },
  );
});

// The real hooks and stream reader, with only the network replaced.
describe("RepoPageClient README embeds", () => {
  const OLD = "2026-09-01T00:00:00.000Z";
  const NEW = "2026-09-02T00:00:00.000Z";
  const stored = (
    over: Partial<DiagramStateResponse> = {},
  ): DiagramStateResponse => ({
    diagram: "flowchart TD\nOld-->Stored",
    explanation: "Stored",
    graph: null,
    latestSessionAudit: null,
    lastSuccessfulAt: OLD,
    visibility: "public",
    ...over,
  });
  const nothingStored = stored({
    diagram: null,
    explanation: null,
    lastSuccessfulAt: null,
    visibility: undefined,
  });
  const publicRun: DiagramStreamMessage = {
    status: "complete",
    diagram: "flowchart TD\nNew-->Run",
    explanation: "New",
    generated_at: NEW,
    repository_visibility: "public",
  };
  const requests: string[] = [];
  let run: DiagramStreamMessage;
  let state: DiagramStateResponse;

  beforeEach(async () => {
    const actual =
      await vi.importActual<typeof UseDiagramModule>("~/hooks/useDiagram");
    useDiagram.mockImplementation((...args: unknown[]) =>
      actual.useDiagram(...(args as Parameters<typeof actual.useDiagram>)),
    );
    status.mockResolvedValue({ githubAppConnected: false });
    requests.length = 0;
    run = publicRun;
    state = nothingStored;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);
        requests.push(url);
        if (url === "/api/diagram-state") return Response.json(state);
        if (url === "/api/generate/stream")
          return new Response(`data: ${JSON.stringify(run)}\n\n`);
        // An older public copy, which a private run must never be taken for.
        if (url.startsWith("/api/diagram-preview"))
          return Response.json({ diagram: "x", lastSuccessfulAt: OLD });
        return new Response("{}", { status: 404 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    useDiagram.mockReset();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const embed = () =>
    screen.queryByRole("button", { name: /README picture/, hidden: true });
  const previews = () =>
    requests.filter((url) => url.includes("diagram-preview"));
  const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
  const shown = (text: string) =>
    waitFor(() =>
      expect(
        screen
          .getAllByTestId("diagram")
          .some((diagram) => diagram.textContent?.includes(text)),
      ).toBe(true),
    );
  const openStoredPage = async () => {
    render(
      <RepoPageClient
        username="acme"
        repo="demo"
        initialState={stored()}
        initialStateIsAuthoritative
      />,
    );
    await shown("Old-->Stored");
    fireEvent.click(
      screen.getByRole("button", { name: "Finish rendering", hidden: true }),
    );
    await waitFor(() => expect(embed()).not.toBeNull());
  };
  const regenerate = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate now" }));
    await shown("New-->Run");
    await settle();
  };

  it("offers a new public diagram from the end of its run alone", async () => {
    render(<RepoPageClient username="acme" repo="demo" />);
    await shown("New-->Run");
    await waitFor(() => expect(embed()).not.toBeNull());
    expect(readRecentDiagrams()).toMatchObject([
      { owner: "acme", repo: "demo", lastSuccessfulAt: NEW },
    ]);
    expect(previews()).toEqual([]);
  });

  const notPublic: Array<[string, Partial<DiagramStreamMessage>]> = [
    ["private", { repository_visibility: "private" }],
    ["of unknown visibility", { repository_visibility: undefined }],
    ["not saved", { persistence_warning: "It could not be cached." }],
    ["without a time", { generated_at: undefined }],
  ];
  it.each(notPublic)(
    "keeps a new diagram that is %s to the page",
    async (_, over) => {
      run = { ...publicRun, ...over };
      render(<RepoPageClient username="acme" repo="demo" />);
      await shown("New-->Run");
      await settle();
      expect(embed()).toBeNull();
      expect(readRecentDiagrams()).toEqual([]);
      expect(previews()).toEqual([]);
    },
  );

  it.each(notPublic)(
    "takes the offer back when a public page's new run is %s",
    async (_, over) => {
      run = { ...publicRun, ...over };
      await openStoredPage();
      await regenerate();
      expect(embed()).toBeNull();
      expect(previews()).toEqual([]);
    },
  );

  it("offers a public page's new public run", async () => {
    await openStoredPage();
    await regenerate();
    expect(embed()).not.toBeNull();
    expect(readRecentDiagrams()[0]?.lastSuccessfulAt).toBe(NEW);
  });

  it("offers a stored public diagram the page had to load itself", async () => {
    state = stored();
    render(<RepoPageClient username="acme" repo="demo" />);
    await shown("Old-->Stored");
    await waitFor(() => expect(embed()).not.toBeNull());
    expect(previews()).toEqual([]);
  });

  it("never offers a stored private diagram to its owner", async () => {
    state = stored({ visibility: "private" });
    render(<RepoPageClient username="acme" repo="demo" />);
    await shown("Old-->Stored");
    await settle();
    expect(embed()).toBeNull();
    expect(readRecentDiagrams()).toEqual([]);
    expect(previews()).toEqual([]);
  });

  it("takes the offer back when the owner's private copy replaces the public one", async () => {
    state = stored({
      diagram: "flowchart TD\nMine-->Private",
      visibility: "private",
    });
    status.mockResolvedValue({ githubAppConnected: true });
    render(
      <RepoPageClient
        username="acme"
        repo="demo"
        initialState={stored()}
        initialStateIsAuthoritative
      />,
    );
    await shown("Mine-->Private");
    await settle();
    expect(embed()).toBeNull();
    expect(previews()).toEqual([]);
  });
});
