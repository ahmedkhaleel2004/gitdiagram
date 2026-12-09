import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_LOGO,
  LOGO_ATTRIBUTE,
  LOGO_LOCKUPS,
  LOGO_OPT_IN_KEY,
  LOGO_SCRIPT,
  LOGO_STORAGE_KEY,
} from "./logo-lockups";
import { drawMark, MARKS } from "./logo-marks";
import { WORDMARKS } from "./logo-wordmarks";

function memoryStorage(seed: Record<string, string> = {}) {
  const items = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    items,
  };
}

/** Runs the inline script as a page at `href` would, and returns the
 *  lockup it marked <html> with (null: today's). */
function runAt(
  href: string,
  stored: Record<string, string> = {},
  session: Record<string, string> = {},
) {
  const url = new URL(href);
  const attributes = new Map<string, string>();
  const document = {
    documentElement: {
      setAttribute: (name: string, value: string) =>
        void attributes.set(name, value),
    },
  };
  const localStorage = memoryStorage(stored);
  const sessionStorage = memoryStorage(session);
  new Function(
    "location",
    "localStorage",
    "sessionStorage",
    "document",
    LOGO_SCRIPT,
  )(url, localStorage, sessionStorage, document);
  return {
    logo: attributes.get(LOGO_ATTRIBUTE) ?? null,
    stored: localStorage.items.get(LOGO_STORAGE_KEY) ?? null,
  };
}

describe("logo lockups on trial", () => {
  it("draws every lockup from a real mark and wordmark", () => {
    for (const { mark, word } of LOGO_LOCKUPS) {
      expect(MARKS.some(({ id }) => id === mark)).toBe(true);
      expect(WORDMARKS.some(({ id }) => id === word)).toBe(true);
    }
    expect(LOGO_LOCKUPS[0]!.id).toBe(DEFAULT_LOGO);
  });

  it("ships a font file for every face that is not the site's own", () => {
    for (const { font } of WORDMARKS) {
      if (font === "archivo" || font === "martian") continue;
      const file = path.join(
        process.cwd(),
        "public/fonts/logo",
        `${font}.woff2`,
      );
      expect(existsSync(file), file).toBe(true);
    }
  });

  it("draws every mark inside its box", () => {
    for (const { spec } of MARKS) {
      const drawing = drawMark(spec);
      const numbers = drawing.shapes
        .flatMap(({ geometry }) => geometry.match(/-?\d+(\.\d+)?/g) ?? [])
        .map(Number);
      expect(Math.min(...numbers)).toBeGreaterThanOrEqual(2);
      expect(Math.max(...numbers)).toBeLessThanOrEqual(62);
    }
  });

  it("shows a lockup asked for on a preview host, and keeps it", () => {
    expect(runAt("https://preview.example/?logo=heavy")).toEqual({
      logo: "heavy",
      stored: "heavy",
    });
    expect(
      runAt("https://preview.example/browse", {
        [LOGO_STORAGE_KEY]: "heavy",
      }).logo,
    ).toBe("heavy");
  });

  it("leaves today's logo alone for an unknown or default lockup", () => {
    expect(runAt("https://preview.example/?logo=nope").logo).toBeNull();
    expect(runAt(`https://preview.example/?logo=${DEFAULT_LOGO}`).logo).toBe(
      null,
    );
  });

  it("never changes the live site's logo without ?logo= this visit", () => {
    expect(
      runAt("https://gitdiagram.com/", { [LOGO_STORAGE_KEY]: "heavy" }).logo,
    ).toBeNull();
    expect(runAt("https://gitdiagram.com/?logo=heavy").logo).toBe("heavy");
    expect(
      runAt(
        "https://gitdiagram.com/browse",
        { [LOGO_STORAGE_KEY]: "heavy" },
        { [LOGO_OPT_IN_KEY]: "1" },
      ).logo,
    ).toBe("heavy");
  });
});
