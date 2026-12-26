// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  repositoryMarkdownPath,
  repositoryPageDescription,
  repositoryPageTitle,
} from "./repository-page";

describe("repository page titles", () => {
  it("leads with the repository name and how it is structured", () => {
    expect(repositoryPageTitle("denoland", "deno")).toBe(
      "Deno architecture diagram: how denoland/deno is structured",
    );
  });

  it("shortens to fit about 60 characters", () => {
    expect(repositoryPageTitle("microsoft", "vscode")).toBe(
      "Vscode architecture diagram: how microsoft/vscode works",
    );
    expect(repositoryPageTitle("huggingface", "transformers")).toBe(
      "Transformers architecture diagram (huggingface/transformers)",
    );
    expect(repositoryPageTitle("langchain-ai", "langchain-community")).toBe(
      "langchain-ai/langchain-community architecture diagram",
    );
    for (const [owner, repo] of [
      ["denoland", "deno"],
      ["microsoft", "vscode"],
      ["huggingface", "transformers"],
    ] as const) {
      expect(repositoryPageTitle(owner, repo).length).toBeLessThanOrEqual(60);
    }
  });

  it("spells a mixed-case name as given and never lowercases it", () => {
    expect(repositoryPageTitle("microsoft", "TypeScript")).toBe(
      "TypeScript architecture diagram (microsoft/TypeScript)",
    );
    expect(repositoryPageTitle("fastapi", "fastapi")).toBe(
      "Fastapi architecture diagram: how fastapi/fastapi works",
    );
    expect(repositoryPageTitle("GuillaumeSD", "Chesskit")).toBe(
      "Chesskit architecture diagram (GuillaumeSD/Chesskit)",
    );
  });

  it("keeps a name's own capitals, even when it starts in lowercase", () => {
    expect(repositoryPageTitle("libbpf", "eBPF")).toBe(
      "eBPF architecture diagram: how libbpf/eBPF is structured",
    );
    expect(repositoryPageTitle("apple", "iOS-Samples")).toBe(
      "iOS-Samples architecture diagram (apple/iOS-Samples)",
    );
  });

  it("keeps a long owner/repo path that opens the title as written", () => {
    expect(
      repositoryPageTitle("a-very-long-owner-name", "an-extremely-long-name"),
    ).toBe(
      "a-very-long-owner-name/an-extremely-long-name architecture diagram",
    );
  });

  it("describes a repository without a diagram plainly", () => {
    expect(repositoryPageDescription("acme", "demo", null)).toMatch(
      /^Interactive architecture diagram of acme\/demo/,
    );
  });

  it("links the lowercase Markdown twin", () => {
    expect(repositoryMarkdownPath("Acme", "Next.js")).toBe("/acme/next.js.md");
  });
});
