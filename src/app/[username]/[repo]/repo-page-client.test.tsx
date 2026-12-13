import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as GitHubConnectModule from "~/features/credentials/github-connect";
import type { DiagramStreamState } from "~/features/diagram/types";
import RepoPageClient from "./repo-page-client";
import controls from "~/components/generation/workspace.module.css";
const { warningToast } = vi.hoisted(() => ({ warningToast: vi.fn() }));
const useDiagram = vi.fn();
const status = vi.hoisted(() => vi.fn());
vi.mock("~/features/credentials/api", () => ({ getCredentialStatus: status }));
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
