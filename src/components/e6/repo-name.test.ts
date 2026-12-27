// @vitest-environment node
import { describe, expect, it } from "vitest";

import { fitRepoName } from "./repo-name";

// A monospaced face: every letter (and the slash) 10px wide.
const letter = { owner: 10, slash: 10, repo: 10 };
const fit = (owner: string, repo: string, letters: number) =>
  fitRepoName(owner, repo, letters * 10, letter);

describe("fitRepoName", () => {
  it("keeps a name that fits whole", () => {
    expect(fit("vercel", "next.js", 14)).toEqual({
      owner: "vercel",
      repo: "next.js",
    });
  });

  it("cuts the owner first, to whole letters ending in …", () => {
    // 15 owner letters + "/" + 22 = 38; 33 fit: the owner keeps 10.
    expect(fit("ebookfoundation", "free-programming-books", 33)).toEqual({
      owner: "ebookfoun…",
      repo: "free-programming-books",
    });
  });

  it("never cuts the owner below eight letters before the name gives way", () => {
    expect(fit("ebookfoundation", "free-programming-books", 25)).toEqual({
      owner: "ebookfo…",
      repo: "free-programmin…",
    });
  });

  it("leaves a short owner whole and cuts the name's tail", () => {
    expect(fit("jwasham", "coding-interview-university", 24)).toEqual({
      owner: "jwasham",
      repo: "coding-intervie…",
    });
  });

  it("gives up more of the owner only when the name would be a stub", () => {
    const { owner, repo } = fit("averyveryverylongowner", "repository", 13);
    expect(owner.length + 1 + repo.length).toBeLessThanOrEqual(13);
    expect(repo.length).toBeGreaterThanOrEqual(6);
    expect(owner.endsWith("…")).toBe(true);
  });
});
