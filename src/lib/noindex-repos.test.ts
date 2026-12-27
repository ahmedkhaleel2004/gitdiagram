// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isNoindexRepository, isNoindexRepositoryPath } from "./noindex-repos";

describe("noindex repositories", () => {
  it("matches an opted-out repository in any case", () => {
    expect(isNoindexRepository("romhackman", "minimsys")).toBe(true);
    expect(isNoindexRepository("RomHackMan", "MiniMSys")).toBe(true);
    expect(isNoindexRepository("romhackman", "other")).toBe(false);
    expect(isNoindexRepository("fastapi", "fastapi")).toBe(false);
  });

  it("covers the page, its Markdown twin and the pages under it", () => {
    for (const path of [
      "/romhackman/minimsys",
      "/romhackman/minimsys/",
      "/romhackman/minimsys.md",
      "/romhackman/minimsys/video",
      "/RomHackMan/minimsys",
      "/romhackman/%6Dinimsys",
    ])
      expect(isNoindexRepositoryPath(path), path).toBe(true);
    for (const path of [
      "/",
      "/romhackman",
      "/romhackman/minimsys2",
      "/fastapi/fastapi",
      "/browse",
      "/romhackman/%E0%A4%A",
    ])
      expect(isNoindexRepositoryPath(path), path).toBe(false);
  });
});
