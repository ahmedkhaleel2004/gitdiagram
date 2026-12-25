// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { BrowseIndexEntry } from "./catalog";
import { foldBrowseEntries, foldRenames } from "./renames";

const entry = (
  username: string,
  repo: string,
  stars: number,
  renamed = false,
): BrowseIndexEntry => ({
  username,
  repo,
  lastSuccessfulAt: "2026-12-01T00:00:00.000Z",
  stargazerCount: stars,
  language: "Python",
  ...(renamed ? { renamed: true as const } : {}),
});

const names = (folded: ReturnType<typeof foldBrowseEntries>) =>
  folded.map(({ item, formerly, oldName }) => ({
    name: `${item.username}/${item.repo}`,
    formerly: formerly ? `${formerly.username}/${formerly.repo}` : undefined,
    oldName,
  }));

describe("foldBrowseEntries", () => {
  it("lists a renamed repository once, under its current name, never the old one first", () => {
    const folded = foldBrowseEntries(
      [
        entry("tiangolo", "fastapi", 105_341, true),
        entry("fastapi", "fastapi", 102_536),
        entry("fastapi", "typer", 19_093),
      ],
      { searching: true },
    );
    expect(names(folded)).toEqual([
      { name: "fastapi/fastapi", formerly: "tiangolo/fastapi" },
      { name: "fastapi/typer" },
    ]);
  });

  it("keeps the current name's own place when it comes first", () => {
    const folded = foldBrowseEntries(
      [
        entry("nilbuild", "developer-roadmap", 369_116),
        entry("other", "thing", 368_000),
        entry("kamranahmedse", "developer-roadmap", 367_646, true),
      ],
      { searching: false },
    );
    expect(names(folded)).toEqual([
      {
        name: "nilbuild/developer-roadmap",
        formerly: "kamranahmedse/developer-roadmap",
      },
      { name: "other/thing" },
    ]);
  });

  it("never folds two current repositories that share a name", () => {
    const folded = foldBrowseEntries(
      [entry("a", "awesome", 100), entry("b", "awesome", 100)],
      { searching: false },
    );
    expect(folded).toHaveLength(2);
  });

  it("never folds an old name into a project of a very different size", () => {
    const folded = foldBrowseEntries(
      [entry("old", "tool", 50_000, true), entry("new", "tool", 120)],
      { searching: false },
    );
    expect(folded).toHaveLength(2);
  });

  it("marks an old name with no current name beside it, and sinks it in a search", () => {
    const listing = [
      entry("tiangolo", "fastapi", 105_341, true),
      entry("x", "fastapi-tools", 10),
    ];
    expect(names(foldBrowseEntries(listing, { searching: false }))).toEqual([
      { name: "tiangolo/fastapi", oldName: true },
      { name: "x/fastapi-tools" },
    ]);
    expect(names(foldBrowseEntries(listing, { searching: true }))).toEqual([
      { name: "x/fastapi-tools" },
      { name: "tiangolo/fastapi", oldName: true },
    ]);
  });
});

describe("foldRenames", () => {
  const same = (a: string, b: string) => a.split("/")[1] === b.split("/")[1];
  const nameOf = (value: string) => {
    const [username = "", repo = ""] = value.split("/");
    return { username, repo };
  };

  it("keeps the first of a pair when neither name is known to be old", () => {
    expect(
      foldRenames(["react/react", "facebook/react"], {
        nameOf,
        sameRepository: same,
        isOldName: () => undefined,
      }).map(({ item, formerly }) => [item, formerly]),
    ).toEqual([["react/react", undefined]]);
  });

  it("names the old one once it is known", () => {
    expect(
      foldRenames(["facebook/react", "react/react"], {
        nameOf,
        sameRepository: same,
        isOldName: (value) => value === "facebook/react",
      }).map(({ item, formerly }) => [item, formerly?.username]),
    ).toEqual([["react/react", "facebook"]]);
  });
});
