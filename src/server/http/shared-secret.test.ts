import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cronRefusal,
  hasBearer,
  hasCronSecret,
  sameText,
} from "~/server/http/shared-secret";

const asking = (authorization?: string) =>
  new Request("https://gitdiagram.com/api/internal/warm", {
    headers: authorization === undefined ? {} : { authorization },
  });

afterEach(() => vi.unstubAllEnvs());

describe("sameText", () => {
  it("is true only for the same text, whatever the lengths", () => {
    expect(sameText("abc", "abc")).toBe(true);
    expect(sameText("abc", "abd")).toBe(false);
    expect(sameText("abc", "abcd")).toBe(false);
    expect(sameText("", "a")).toBe(false);
  });
});

describe("hasBearer", () => {
  it("accepts only the whole header", () => {
    expect(hasBearer(asking("Bearer s3cret"), "s3cret")).toBe(true);
    for (const header of [
      undefined,
      "",
      "s3cret",
      "bearer s3cret",
      "Bearer s3cre",
      "Bearer s3cret2",
      "Bearer  s3cret",
    ])
      expect(hasBearer(asking(header), "s3cret")).toBe(false);
  });

  it("refuses everything without a secret", () => {
    for (const secret of [undefined, null, ""])
      for (const header of ["Bearer ", "Bearer undefined", "Bearer null", ""])
        expect(hasBearer(asking(header), secret)).toBe(false);
  });
});

describe("the CRON_SECRET check", () => {
  // One mistake here would open every internal route.
  it.each([undefined, "", "   "])(
    "refuses everything when the secret is %j",
    async (secret) => {
      vi.stubEnv("CRON_SECRET", secret);
      for (const header of [
        undefined,
        "",
        "Bearer",
        "Bearer ",
        "Bearer    ",
        "Bearer undefined",
        "Bearer null",
      ]) {
        expect(hasCronSecret(asking(header))).toBe(false);
        expect(cronRefusal(asking(header))?.status).toBe(401);
      }
    },
  );

  it("lets the right one through, trimmed as it is stored", () => {
    vi.stubEnv("CRON_SECRET", " cron-secret\n");
    expect(cronRefusal(asking("Bearer cron-secret"))).toBeNull();
  });

  it("answers a wrong one with an uncached 401", async () => {
    vi.stubEnv("CRON_SECRET", "cron-secret");
    const refused = cronRefusal(asking("Bearer other"))!;
    expect(refused.status).toBe(401);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.json()).toEqual({ ok: false, error: "Unauthorized." });
  });
});
