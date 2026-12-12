import projectTitles from "./project-titles.json";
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
      "Deno architecture diagram: how denoland/deno is structured",
    );
  });

  it("shortens to fit about 60 characters", () => {
    expect(architectureTitle("microsoft", "vscode")).toBe(
      "Vscode architecture diagram: how microsoft/vscode works",
    );
    expect(architectureTitle("huggingface", "transformers")).toBe(
      "Transformers architecture diagram (huggingface/transformers)",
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

  it("spells a mixed-case name as given and never lowercases it", () => {
    expect(architectureTitle("microsoft", "TypeScript")).toBe(
      "TypeScript architecture diagram (microsoft/TypeScript)",
    );
    expect(architectureTitle("fastapi", "fastapi")).toBe(
      "Fastapi architecture diagram: how fastapi/fastapi works",
    );
    expect(whatIsTitle("microsoft", "TypeScript")).toBe(
      "What is TypeScript? How microsoft/TypeScript works (diagram)",
    );
    expect(architectureTitle("GuillaumeSD", "Chesskit")).toBe(
      "Chesskit architecture diagram (GuillaumeSD/Chesskit)",
    );
  });

  it("keeps a name's own capitals, even when it starts in lowercase", () => {
    expect(architectureTitle("libbpf", "eBPF")).toBe(
      "eBPF architecture diagram: how libbpf/eBPF is structured",
    );
    expect(architectureTitle("apple", "iOS-Samples")).toBe(
      "iOS-Samples architecture diagram (apple/iOS-Samples)",
    );
    expect(whatIsTitle("someone", "eBPF-tracing-and-profiling-tools-x")).toBe(
      "eBPF-tracing-and-profiling-tools-x: how it works (diagram)",
    );
  });

  it("keeps a long owner/repo path that opens the title as written", () => {
    expect(
      architectureTitle("a-very-long-owner-name", "an-extremely-long-name"),
    ).toBe(
      "a-very-long-owner-name/an-extremely-long-name architecture diagram",
    );
    expect(
      whatIsTitle(
        "a-very-long-owner-name",
        "an-extremely-long-repository-name-x",
      ).length,
    ).toBeLessThanOrEqual(60);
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
    ).toBe("Opencode-unlimited-limit-bypass-: how it works (diagram)");
    expect(
      whatIsTitle(
        "a-very-long-owner-name",
        "an-extremely-long-repository-name-x",
      ).length,
    ).toBeLessThanOrEqual(60);
  });

  it("changes only the casing: same arm and same wording either way", () => {
    for (const [owner, repo] of [
      ["microsoft", "TypeScript"],
      ["GuillaumeSD", "ChessKit"],
      ["gleam-lang", "gleam"],
      ["huggingface", "transformers"],
      ["langchain-ai", "langchain-community"],
      ["libbpf", "eBPF"],
      ["a-very-long-owner-name", "An-Extremely-Long-Repository-Name-X"],
    ] as const) {
      const lower = [owner.toLowerCase(), repo.toLowerCase()] as const;
      if (TITLE_TEST) {
        expect(titleTestArm(owner, repo, TITLE_TEST.id)).toBe(
          titleTestArm(...lower, TITLE_TEST.id),
        );
      }
      for (const title of [
        repositoryPageTitle,
        architectureTitle,
        whatIsTitle,
      ]) {
        expect(title(owner, repo).toLowerCase()).toBe(
          title(...lower).toLowerCase(),
        );
      }
    }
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
      expect(repositoryPageTitle("spu7nix", "obamify", false)).toBe(
        architectureTitle("spu7nix", "obamify"),
      );
    }
  });

  it("changes exactly one title per matched pair and preserves every control", () => {
    expect(projectTitles).toHaveLength(250);
    expect(
      new Set(
        projectTitles.flatMap(({ control, variant }) => [control, variant]),
      ).size,
    ).toBe(500);
    expect(new Set(projectTitles.map(({ title }) => title)).size).toBe(250);
    for (const { control, variant, title: expected } of projectTitles) {
      const [owner, repo] = control.split("/") as [string, string];
      const [other, project] = variant.split("/") as [string, string];
      const arm = titleTestArm(owner, repo, "t1-what-is");
      expect(titleTestArm(other, project, "t1-what-is")).toBe(arm);
      const prior = arm ? whatIsTitle : architectureTitle;
      expect(repositoryPageTitle(owner, repo)).toBe(prior(owner, repo));
      const title = repositoryPageTitle(other, project);
      expect(title).toBe(expected);
      expect(title).not.toBe(prior(other, project));
      expect(title.length).toBeLessThanOrEqual(65);
      expect(title).not.toMatch(/[<>\n]/);
      expect(repositoryPageTitle(other.toUpperCase(), project)).toBe(title);
    }
  });

  it("reshuffles pages across rounds without moving the live title test", () => {
    const repos = Array.from({ length: 100 }, (_, i) => `repo-${i}`);
    const split = (id: string) =>
      repos.map((repo) => titleTestArm("owner", repo, id)).join("");
    const draws = Array.from({ length: 400 }, (_, i) => split(`aa-${i}`));
    expect(new Set(draws).size).toBe(400);
    // Repeated owner and repo names all share the original low bit.
    expect(titleTestArm("foo", "foo", "t1-what-is")).toBe(1);
    expect(titleTestArm("bar", "bar", "t1-what-is")).toBe(1);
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
