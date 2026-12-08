import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ANALYTICS_EVENT } from "~/lib/analytics-event";

const toast = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));

import { useStarReminder } from "./useStarReminder";

describe("useStarReminder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    toast.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("never asks on page load", () => {
    renderHook(() => useStarReminder());
    act(() => vi.advanceTimersByTime(10_000));
    expect(toast).not.toHaveBeenCalled();
  });

  it("asks once, shortly after an export or a copy", () => {
    renderHook(() => useStarReminder());
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ANALYTICS_EVENT, {
          detail: { name: "diagram_shared" },
        }),
      );
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).toHaveBeenCalledOnce();
    expect(localStorage.getItem("hasShownStarReminder")).toBe("true");
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ANALYTICS_EVENT, {
          detail: { name: "diagram_shared" },
        }),
      );
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).toHaveBeenCalledOnce();
  });

  it("waits until the full-screen diagram is closed", async () => {
    const viewer = document.createElement("div");
    viewer.setAttribute("data-expanded", "true");
    viewer.setAttribute("aria-modal", "true");
    document.body.appendChild(viewer);
    renderHook(() => useStarReminder());
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ANALYTICS_EVENT, {
          detail: { name: "diagram_shared" },
        }),
      );
      vi.advanceTimersByTime(5_000);
    });
    expect(toast).not.toHaveBeenCalled();
    viewer.remove();
    // The observer reports on the next microtask.
    await act(async () => {
      await Promise.resolve();
    });
    act(() => vi.advanceTimersByTime(2_000));
    expect(toast).toHaveBeenCalledOnce();
  });

  it("asks after a file is opened from the diagram", () => {
    renderHook(() => useStarReminder());
    const link = document.createElement("a");
    link.href = "https://github.com/acme/demo/blob/main/api.ts";
    link.addEventListener("click", (event) => event.preventDefault());
    document.body.appendChild(link);
    act(() => {
      link.click();
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).toHaveBeenCalledOnce();
    link.remove();
  });

  it("asks after a minute of reading", () => {
    renderHook(() => useStarReminder());
    act(() => vi.advanceTimersByTime(59_000));
    expect(toast).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(3_000));
    expect(toast).toHaveBeenCalledOnce();
  });

  it("stays quiet for someone it already asked", () => {
    localStorage.setItem("hasShownStarReminder", "true");
    renderHook(() => useStarReminder());
    act(() => vi.advanceTimersByTime(120_000));
    expect(toast).not.toHaveBeenCalled();
  });
});
