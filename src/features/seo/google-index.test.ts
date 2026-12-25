// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  GOOGLE_MIN_STARS,
  HIDDEN_FROM_GOOGLE,
  isGoogleRepository,
} from "./google-index";

describe("which repositories Google may show", () => {
  it("shows well-known projects only", () => {
    expect(isGoogleRepository("fastapi", 90_000)).toBe(true);
    expect(isGoogleRepository("fastapi", GOOGLE_MIN_STARS)).toBe(true);
    expect(isGoogleRepository("fastapi", GOOGLE_MIN_STARS - 1)).toBe(false);
    expect(isGoogleRepository("fastapi", null)).toBe(false);
    expect(isGoogleRepository("fastapi", undefined)).toBe(false);
  });

  it("leaves out link lists, piracy and cheats, but not tools with such words", () => {
    for (const repo of [
      "awesome-python",
      "hentai-park",
      "ai-aimbot",
      "prismlauncher-cracked",
    ])
      expect(isGoogleRepository(repo, 5_000), repo).toBe(false);
    for (const repo of ["cheat-engine", "keygen-api", "nsfw-filter", "hashcat"])
      expect(isGoogleRepository(repo, 5_000), repo).toBe(true);
  });

  it("hides a page from Googlebot alone", () => {
    expect(HIDDEN_FROM_GOOGLE).toEqual({
      index: true,
      follow: true,
      googleBot: { index: false, follow: true },
    });
  });
});
