import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readRecentDiagrams } from "~/features/recent/recent-diagrams";
import { usePublicDiagram } from "./use-public-diagram";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("usePublicDiagram", () => {
  it("trusts a stored public diagram the server rendered, without a request", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() =>
      usePublicDiagram({
        owner: "acme",
        repo: "demo",
        ready: true,
        knownPublicAt: "2026-09-01T00:00:00.000Z",
      }),
    );

    expect(result.current).toEqual({
      owner: "acme",
      repo: "demo",
      lastSuccessfulAt: "2026-09-01T00:00:00.000Z",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readRecentDiagrams()[0]).toMatchObject({
      owner: "acme",
      repo: "demo",
    });
  });
});

describe("usePublicDiagram without a stored public copy", () => {
  it("offers, remembers and asks nothing", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() =>
      usePublicDiagram({ owner: "acme", repo: "private", ready: true }),
    );

    expect(result.current).toBeNull();
    expect(readRecentDiagrams()).toEqual([]);
    // The name of a repository that may be private never leaves the page.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
