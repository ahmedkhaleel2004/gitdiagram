import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GITHUB_SECTIONS, OWN_FIRST_SEGMENTS } from "./site-sections";

describe("the site's own sections", () => {
  it("name every section of the app with pages under it", () => {
    // "guides/[slug]/page.tsx" is a page under the section "guides".
    const sections = new Set(
      globSync("*/**/page.tsx", { cwd: "src/app" })
        .map((file) => file.split("/").filter((part) => !/^[(@].*/.test(part)))
        .filter((parts) => parts.length > 2 && !parts[0]!.startsWith("["))
        .map((parts) => parts[0]!),
    );
    expect([...sections]).toEqual(
      expect.arrayContaining(["architecture-examples", "compare", "guides"]),
    );
    expect(
      [...sections].filter((section) => !OWN_FIRST_SEGMENTS.has(section)),
    ).toEqual([]);
  });

  it("are lowercase words, safe to put in a query", () => {
    for (const name of [...OWN_FIRST_SEGMENTS, ...GITHUB_SECTIONS])
      expect(name).toMatch(/^[a-z0-9._-]+$/);
  });
});
