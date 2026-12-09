import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_HERO,
  HERO_ATTRIBUTE,
  HERO_VARIANTS,
  HERO_VARIANT_SCRIPT,
  isHeroVariant,
} from "./hero-variants";

/** Runs the inline script as the page would, at an address. */
function runAt(search: string) {
  window.history.replaceState(null, "", `/${search}`);
  new Function(HERO_VARIANT_SCRIPT)();
  return document.documentElement.getAttribute(HERO_ATTRIBUTE);
}

describe("hero layouts on trial", () => {
  afterEach(() => {
    document.documentElement.removeAttribute(HERO_ATTRIBUTE);
    window.history.replaceState(null, "", "/");
  });

  it("styles a layout asked for in the address from the first paint", () => {
    for (const { id } of HERO_VARIANTS) {
      document.documentElement.removeAttribute(HERO_ATTRIBUTE);
      expect(runAt(`?hero=${id}`)).toBe(id === DEFAULT_HERO ? null : id);
    }
  });

  it("leaves the page as every visitor sees it otherwise", () => {
    expect(runAt("")).toBeNull();
    expect(runAt("?hero=nope")).toBeNull();
    expect(runAt('?hero="><script>')).toBeNull();
  });

  it("knows its own layouts", () => {
    expect(isHeroVariant("open")).toBe(true);
    expect(isHeroVariant("Open")).toBe(false);
    expect(isHeroVariant(null)).toBe(false);
  });
});
