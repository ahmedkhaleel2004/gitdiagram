import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TextPage, linkified, sectionId } from "./text-page";

describe("TextPage", () => {
  it("links emails and addresses with the same visible text", () => {
    render(
      <p>
        {linkified(
          "Email ahmed@gitdiagram.com. See gitdiagram.com/privacy, github.com/ahmedkhaleel2004/gitdiagram and gitdiagram.com/mcp.",
        )}
      </p>,
    );
    expect(
      screen.getByRole("link", { name: "ahmed@gitdiagram.com" }),
    ).toHaveAttribute("href", "mailto:ahmed@gitdiagram.com");
    expect(
      screen.getByRole("link", { name: "gitdiagram.com/privacy" }),
    ).toHaveAttribute("href", "/privacy");
    expect(
      screen.getByRole("link", {
        name: "github.com/ahmedkhaleel2004/gitdiagram",
      }),
    ).toHaveAttribute("href", "https://github.com/ahmedkhaleel2004/gitdiagram");
    // The MCP endpoint is for clients, not a page to open.
    expect(
      screen.queryByRole("link", { name: "gitdiagram.com/mcp" }),
    ).toBeNull();
    expect(screen.getByText("gitdiagram.com/mcp").tagName).toBe("CODE");
  });

  it("lists its sections when asked, each linked to its anchor", () => {
    render(
      <TextPage
        title="Privacy Policy"
        updated="December 3, 2026"
        contents
        sections={[
          { heading: "What GitDiagram reads", body: ["One."] },
          {
            heading: "AI assistants (ChatGPT and others)",
            body: [{ caption: "Codex", code: "codex mcp add gitdiagram" }],
          },
        ]}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "On this page" });
    expect(nav.querySelectorAll("a")[1]).toHaveAttribute(
      "href",
      `#${sectionId("AI assistants (ChatGPT and others)")}`,
    );
    expect(sectionId("AI assistants (ChatGPT and others)")).toBe(
      "ai-assistants-chatgpt-and-others",
    );
    expect(
      screen.getByRole("button", { name: "Copy: Codex" }),
    ).toBeInTheDocument();
  });
});
