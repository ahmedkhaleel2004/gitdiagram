import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GITHUB_SECTIONS,
  OWN_FIRST_SEGMENTS,
  OWN_PAGE_SECTIONS,
} from "./site-sections";

describe("the site's own sections", () => {
  it("name every section of the app with pages under it", () => {
    // "guides/[slug]/page.tsx" is a page under the section "guides".
    const sections = new Set(
      globSync("*/**/page.tsx", { cwd: "src/app" })
        .map((file) => file.split("/").filter((part) => !/^[(@].*/.test(part)))
        .filter((parts) => parts.length > 2 && !parts[0]!.startsWith("["))
        .map((parts) => parts[0]!),
    );
    // A new one also changes what the figures on /advertise count: their
    // labels name these sections (sponsor-content.ts).
    expect([...sections].sort()).toEqual([...OWN_PAGE_SECTIONS].sort());
  });

  it("are lowercase words, safe to put in a query", () => {
    for (const name of [...OWN_FIRST_SEGMENTS, ...GITHUB_SECTIONS])
      expect(name).toMatch(/^[a-z0-9._-]+$/);
  });
});
