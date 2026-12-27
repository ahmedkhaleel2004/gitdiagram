import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MainCard from "~/components/main-card";
import { recordRecentDiagram } from "~/features/recent/recent-diagrams";

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("~/lib/analytics-client", () => ({ captureAnalyticsEvent: capture }));

const credentials = vi.hoisted(() => ({ saveCredential: vi.fn() }));
vi.mock("~/features/credentials/api", () => ({
  saveCredential: credentials.saveCredential,
}));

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
      <MainCard activeExample="/pallets/flask" onExamplePreview={preview} />,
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

  describe("private repositories", () => {
    beforeEach(() => {
      credentials.saveCredential.mockReset();
      credentials.saveCredential.mockResolvedValue({
        openaiApiKeyConfigured: false,
        githubPatConfigured: true,
      });
    });

    it("hides the token field until the private box is ticked", () => {
      render(<MainCard />);
      const checkbox = screen.getByRole("checkbox", {
        name: "Private repository",
      });
      expect(checkbox).not.toBeChecked();
      expect(
        screen.queryByLabelText("GitHub personal access token"),
      ).not.toBeInTheDocument();

      fireEvent.click(checkbox);

      expect(checkbox).toBeChecked();
      const tokenInput = screen.getByLabelText("GitHub personal access token");
      expect(tokenInput).toHaveAttribute("type", "password");
      expect(tokenInput).toHaveClass("ph-no-capture");
      const link = screen.getByRole("link", {
        name: "Create token on GitHub",
      });
      const url = new URL(link.getAttribute("href")!);
      expect(url.origin + url.pathname).toBe(
        "https://github.com/settings/personal-access-tokens/new",
      );
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        contents: "read",
        expires_in: "30",
      });
      expect(link).toHaveAttribute("target", "_blank");
      expect(
        screen.getByText(
          /Your token is kept in a protected browser cookie for 30 days/,
        ),
      ).toBeInTheDocument();
    });

    it("prefills the token link with the owner typed in the field", () => {
      render(<MainCard />);
      fireEvent.change(
        screen.getByRole("textbox", { name: "GitHub repository" }),
        { target: { value: "acme/demo" } },
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Private repository" }),
      );

      const link = screen.getByRole("link", {
        name: "Create token on GitHub",
      });
      const url = new URL(link.getAttribute("href")!);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        contents: "read",
        expires_in: "30",
        target_name: "acme",
      });
    });

    it("saves a private repository token and opens the repository", async () => {
      render(<MainCard />);
      fireEvent.change(
        screen.getByRole("textbox", { name: "GitHub repository" }),
        { target: { value: "acme/demo" } },
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Private repository" }),
      );
      fireEvent.change(screen.getByLabelText("GitHub personal access token"), {
        target: { value: "  github_pat_fine_grained  " },
      });
      fireEvent.click(screen.getByRole("button", { name: "Diagram" }));

      await waitFor(() =>
        expect(credentials.saveCredential).toHaveBeenCalledWith(
          "github_pat",
          "github_pat_fine_grained",
        ),
      );
      await waitFor(() => expect(push).toHaveBeenCalledWith("/acme/demo"));
    });

    it("asks for a token when the box is ticked and the field is empty", async () => {
      render(<MainCard />);
      fireEvent.change(
        screen.getByRole("textbox", { name: "GitHub repository" }),
        { target: { value: "acme/demo" } },
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Private repository" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Diagram" }));

      expect(
        await screen.findByText(
          "Enter a GitHub token to open a private repository.",
        ),
      ).toBeInTheDocument();
      expect(credentials.saveCredential).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
    });

    it("shows a plain error and does not navigate when saving the token fails", async () => {
      credentials.saveCredential.mockRejectedValueOnce(new Error("nope"));
      render(<MainCard />);
      fireEvent.change(
        screen.getByRole("textbox", { name: "GitHub repository" }),
        { target: { value: "acme/demo" } },
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Private repository" }),
      );
      fireEvent.change(screen.getByLabelText("GitHub personal access token"), {
        target: { value: "github_pat_fine_grained" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Diagram" }));

      expect(
        await screen.findByText(
          "Could not save the GitHub token. Please try again.",
        ),
      ).toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
    });

    it("opens a public repository without touching the saved token", async () => {
      render(<MainCard />);
      fireEvent.change(
        screen.getByRole("textbox", { name: "GitHub repository" }),
        { target: { value: "facebook/react" } },
      );
      fireEvent.click(screen.getByRole("button", { name: "Diagram" }));

      await waitFor(() => expect(push).toHaveBeenCalledWith("/facebook/react"));
      expect(credentials.saveCredential).not.toHaveBeenCalled();
    });
  });
});
