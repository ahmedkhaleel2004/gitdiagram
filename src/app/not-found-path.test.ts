// @vitest-environment node
import { describe, expect, it } from "vitest";

import { likelyRepository } from "./not-found-path";

describe("likelyRepository", () => {
  it("reads owner/repo out of a GitHub file or branch link", () => {
    expect(likelyRepository("/fastapi/fastapi/blob/master/README.md")).toBe(
      "fastapi/fastapi",
    );
    expect(likelyRepository("/vercel/next.js/tree/canary")).toBe(
      "vercel/next.js",
    );
    expect(likelyRepository("/acme/demo.git/tree/main")).toBe("acme/demo");
    expect(likelyRepository("/acme/demo/issues/12")).toBe("acme/demo");
  });

  it("offers nothing for a profile, a site page or a bad name", () => {
    expect(likelyRepository("/torvalds")).toBeNull();
    expect(likelyRepository("/acme/demo")).toBeNull();
    expect(likelyRepository("/guides/what/ever")).toBeNull();
    expect(likelyRepository("/acme/.hidden/tree/main")).toBeNull();
    // Only a GitHub link's own sections say which repository was meant.
    expect(likelyRepository("/this/is/not/a/page")).toBeNull();
    expect(likelyRepository("/acme/demo/x")).toBeNull();
    expect(likelyRepository("/a%E0%A4%A/b/c")).toBeNull();
  });
});
