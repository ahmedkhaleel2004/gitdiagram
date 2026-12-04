import { describe, expect, it } from "vitest";
import {
  repositoryMarkdownPath,
  repositoryPageDescription,
  architectureTitle,
  repositoryPageTitle,
  TITLE_TEST,
  titleTestArm,
  whatIsTitle,
} from "./repository-page";

describe("repository page titles", () => {
  it("leads with the repository name and how it is structured", () => {
    expect(architectureTitle("denoland", "deno")).toBe(
      "deno architecture diagram: how denoland/deno is structured",
    );
  });

  it("shortens to fit about 60 characters", () => {
    expect(architectureTitle("microsoft", "vscode")).toBe(
      "vscode architecture diagram: how microsoft/vscode works",
    );
    expect(architectureTitle("huggingface", "transformers")).toBe(
      "transformers architecture diagram (huggingface/transformers)",
    );
    expect(architectureTitle("langchain-ai", "langchain-community")).toBe(
      "langchain-ai/langchain-community architecture diagram",
    );
    for (const [owner, repo] of [
      ["denoland", "deno"],
      ["microsoft", "vscode"],
      ["huggingface", "transformers"],
    ] as const) {
      expect(architectureTitle(owner, repo).length).toBeLessThanOrEqual(60);
    }
  });

  it("asks what the project is in the test variant, within 60 characters", () => {
    expect(whatIsTitle("spu7nix", "obamify")).toBe(
      "What is obamify? How spu7nix/obamify works (diagram)",
    );
    expect(whatIsTitle("huggingface", "transformers")).toBe(
      "What is transformers? How it works, in one diagram",
    );
    expect(
      whatIsTitle("shadowysphinx", "opencode-unlimited-limit-bypass-"),
    ).toBe("opencode-unlimited-limit-bypass-: how it works (diagram)");
    expect(
      whatIsTitle(
        "a-very-long-owner-name",
        "an-extremely-long-repository-name-x",
      ).length,
    ).toBeLessThanOrEqual(60);
  });

  it("splits pages between the two titles by a stable hash of the path", () => {
    const id = "t1-what-is";
    expect(titleTestArm("spu7nix", "obamify", id)).toBe(0);
    expect(titleTestArm("guillaumesd", "chesskit", id)).toBe(1);
    expect(titleTestArm("GuillaumeSD", "ChessKit", id)).toBe(1);
    const arms = Array.from({ length: 2000 }, (_, i) =>
      titleTestArm("owner", `repo-${i}`, id),
    );
    const share = arms.filter((arm) => arm === 1).length / arms.length;
    expect(share).toBeGreaterThan(0.45);
    expect(share).toBeLessThan(0.55);
    if (TITLE_TEST) {
      expect(repositoryPageTitle("guillaumesd", "chesskit")).toBe(
        whatIsTitle("guillaumesd", "chesskit"),
      );
      expect(repositoryPageTitle("spu7nix", "obamify")).toBe(
        architectureTitle("spu7nix", "obamify"),
      );
    }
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
