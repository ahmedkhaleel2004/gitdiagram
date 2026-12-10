import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EditInMermaid } from "./edit-in-mermaid";

afterEach(cleanup);

describe("EditInMermaid", () => {
  it("links the diagram to Mermaid Chart's save page in a new tab", async () => {
    render(<EditInMermaid repository="owner/repo" diagram="flowchart TD" />);
    const link = screen.getByText("Edit in Mermaid").closest("a")!;
    await waitFor(() =>
      expect(link.getAttribute("href")).toMatch(
        /^https:\/\/mermaid\.ai\/app\/plugin\/save\?state=pako:[A-Za-z0-9_-]+&utm_source=gitdiagram&/,
      ),
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: "Edit in Mermaid" })).toBe(link);
  });

  it("goes nowhere while the diagram is still generating", async () => {
    render(
      <EditInMermaid repository="owner/repo" diagram="flowchart TD" disabled />,
    );
    const link = screen.getByText("Edit in Mermaid").closest("a")!;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(link).not.toHaveAttribute("href");
    expect(link).toHaveAttribute("aria-disabled", "true");
  });
});
