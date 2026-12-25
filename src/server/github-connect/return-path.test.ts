import { describe, expect, it, vi } from "vitest";
import { returnUrl, sanitizeReturnPath } from "./flow";

vi.mock("server-only", () => ({}));

describe("where a sign-in returns to", () => {
  it.each([
    "/..//evil.example/x",
    "/a/..//evil.example",
    "/.//evil.example",
    "/%2e%2e//evil.example",
  ])("is never another site: %s", (path) =>
    expect(sanitizeReturnPath(path)).toBeNull(),
  );

  it("stays on the site whatever was remembered", () => {
    const back = (returnTo: string) =>
      returnUrl(
        "https://gitdiagram.com",
        { returnTo, source: "repo" },
        "connected",
      ).href;
    expect(back("//evil.example/x")).toBe(
      "https://gitdiagram.com/?github=connected",
    );
    expect(back("/acme/demo")).toBe(
      "https://gitdiagram.com/acme/demo?github=connected",
    );
  });
});
