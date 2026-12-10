import { describe, expect, it } from "vitest";

import { storedLayoutKey, storedLayoutPrefix } from "./keys";

describe("stored layout keys", () => {
  it("keeps every version of one repository under one folder", () => {
    const prefix = storedLayoutPrefix("Acme", "Demo");
    expect(prefix).toBe("diagram-layout/v2/acme/demo/");
    for (const version of ["0123456789abcdef", "fedcba9876543210"])
      expect(storedLayoutKey(version, "acme", "DEMO")).toBe(
        `${prefix}${version}.json`,
      );
  });

  it("never lets one repository's folder hold another's layouts", () => {
    const key = storedLayoutKey("v", "acme", "demo-two");
    expect(key.startsWith(storedLayoutPrefix("acme", "demo"))).toBe(false);
    expect(storedLayoutPrefix("a/b", "c")).toBe("diagram-layout/v2/a%2Fb/c/");
  });
});
